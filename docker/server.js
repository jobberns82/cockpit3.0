'use strict';
// Dock: lichte Docker-beheer-UI. Geen externe dependencies.
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const os = require('os');

const SOCK = process.env.DOCKER_SOCKET || '/var/run/docker.sock';
const PORT = Number(process.env.PORT) || 5700;
const USER = process.env.DOCK_USER || '';
const PASSWORD = process.env.DOCK_PASSWORD || '';
const SELF_NAME = process.env.DOCK_SELF || 'dock';
const PUBLIC = path.join(__dirname, 'public');
const SESSION_MS = 7 * 24 * 3600 * 1000;
let VERSIE = '';
try { VERSIE = require('./package.json').version || ''; } catch (_) { /* geen versie bekend */ }

const motor = require('../gemeen/motor');
// De eigen onderdelen van Cockpit: niet te stoppen of te verwijderen vanuit het scherm
const PROTECT = (process.env.DOCK_PROTECT || '').split(',').map((s) => s.trim()).filter(Boolean);
if (!motor.SOCKET && (!USER || !PASSWORD)) {
  console.error('DOCK_USER en DOCK_PASSWORD zijn verplicht. Stel beide in.');
  process.exit(1);
}
const KEY = crypto.createHash('sha256').update('dock:' + USER + ':' + PASSWORD).digest();

/* ---------- Docker API ---------- */
const docker = require('./docker').make(SOCK);

/* ---------- Statistieken (CPU / RAM) op de achtergrond ---------- */
const stats = new Map();
let lastView = 0; // laatste keer dat een scherm de lijst opvroeg
async function pollStats() {
  try {
    if (Date.now() - lastView > 30000) { stats.clear(); return; } // niemand kijkt: niets meten
    const list = await docker('GET', '/containers/json');
    await Promise.all(list.map(async (c) => {
      try {
        const s = await docker('GET', `/containers/${c.Id}/stats?stream=false`);
        const cpuDelta = s.cpu_stats.cpu_usage.total_usage - ((s.precpu_stats.cpu_usage || {}).total_usage || 0);
        const sysDelta = (s.cpu_stats.system_cpu_usage || 0) - (s.precpu_stats.system_cpu_usage || 0);
        const cpus = s.cpu_stats.online_cpus || 1;
        const cpu = sysDelta > 0 && cpuDelta >= 0 ? (cpuDelta / sysDelta) * cpus * 100 : 0;
        const m = s.memory_stats || {};
        const cache = (m.stats && (m.stats.inactive_file !== undefined ? m.stats.inactive_file : m.stats.cache)) || 0;
        stats.set(c.Id, { cpu, mem: Math.max(0, (m.usage || 0) - cache), memLimit: m.limit || 0 });
      } catch (_) { /* container verdween tijdens meten */ }
    }));
    const ids = new Set(list.map((c) => c.Id));
    for (const id of stats.keys()) if (!ids.has(id)) stats.delete(id);
  } catch (_) { /* Docker tijdelijk niet bereikbaar */ } finally { setTimeout(pollStats, 5000); }
}

const hostname = os.hostname();
const isSelf = (c) => c.Id.startsWith(hostname) || (c.Names || []).includes('/' + SELF_NAME);
const U = require('./updates');
const N = require('./notify');
N.init();
if (motor.SOCKET) N.send = (title, text, tag) => motor.meld({ titel: title, tekst: text, tag: tag || 'containers', url: '/containers/', urgent: true }).then(() => 0);
U.setNotify((title, text, tag) => { N.send(title, text, tag).catch(() => {}); });
U.init({ docker, isSelf });

/* ---------- Onverwacht gestopt: Docker-gebeurtenissen volgen ---------- */
const expected = new Map(); // containernaam -> tijdstip waarop Dock zelf stopte of herstartte
const lastAlert = new Map();
function expectStop(name) { expected.set(name, Date.now()); }
const QUIET_CODES = new Set(['0', '137', '143']); // netjes gestopt of door iemand gestopt
function onDie(ev) {
  const a = (ev.Actor && ev.Actor.Attributes) || {};
  const name = a.name || '';
  if (!name || name === 'cockpit3-updater' || name.endsWith('-dock-oud')) return;
  const code = String(a.exitCode);
  if (QUIET_CODES.has(code)) return;
  const t = expected.get(name);
  if (t && Date.now() - t < 120000) return;
  if (Date.now() - (lastAlert.get(name) || 0) < 600000) return; // niet steeds opnieuw bij een crashlus
  lastAlert.set(name, Date.now());
  N.send('Container gestopt', `${name} is onverwacht gestopt (code ${code}).`, 'die-' + name).catch(() => {});
}
function onHealth(ev) {
  const name = ev.Actor && ev.Actor.Attributes && ev.Actor.Attributes.name;
  if (!name || ev.Action !== 'health_status: unhealthy') return;
  if (Date.now() - (lastAlert.get('hl-' + name) || 0) < 3600000) return; // hooguit één melding per uur per container
  lastAlert.set('hl-' + name, Date.now());
  N.send('Container ongezond', `${name} meldt zich ongezond: de gezondheidscontrole mislukt.`, 'health-' + name).catch(() => {});
}
function onOom(ev) {
  const n = ev.Actor && ev.Actor.Attributes && ev.Actor.Attributes.name;
  if (n) N.send('Geheugentekort', `${n} is beëindigd wegens onvoldoende geheugen.`, 'oom-' + n).catch(() => {});
}
function onEvent(line) {
  let ev;
  try { ev = JSON.parse(line); } catch (_) { return; } // geen JSON
  if (ev.Action === 'die') onDie(ev); else if (ev.Action === 'oom') onOom(ev); else if (String(ev.Action).startsWith('health_status')) onHealth(ev);
}
function watchEvents() {
  const f = encodeURIComponent(JSON.stringify({ type: ['container'], event: ['die', 'oom', 'health_status'] }));
  let again = false;
  const retry = (ms) => { if (!again) { again = true; setTimeout(watchEvents, ms); } }; // 'error' en 'end' kunnen allebei komen
  docker('GET', `/events?filters=${f}`, { raw: true }).then((resp) => {
    let buf = '';
    resp.on('data', (c) => {
      buf += c.toString('utf8');
      let i;
      while ((i = buf.indexOf('\n')) >= 0) { onEvent(buf.slice(0, i)); buf = buf.slice(i + 1); }
    });
    resp.on('end', () => retry(5000));
    resp.on('error', () => retry(5000));
    resp.on('close', () => retry(5000));
  }).catch(() => retry(10000));
}

/* ---------- Herstellen bij ongezond ---------- */
const HEAL_AFTER_MS = Number(process.env.DOCK_HEAL_AFTER_MS) || 90000;
const unhealthySince = new Map(); // containernaam -> sinds wanneer ongezond
const healLog = new Map();        // containernaam -> tijdstippen van herstarts (laatste uur)
async function healTick() {
  let list;
  try { list = await docker('GET', '/containers/json?all=1'); } catch (_) { return; }
  const now = Date.now();
  const sick = new Set();
  for (const c of list) {
    const name = (c.Names[0] || '').replace(/^\//, '');
    if (c.State !== 'running' || !/\(unhealthy\)/.test(c.Status || '')) continue;
    sick.add(name);
    if (!unhealthySince.has(name)) unhealthySince.set(name, now);
    if (!U.isHeal(name) || isSelf(c) || now - unhealthySince.get(name) < HEAL_AFTER_MS) continue;
    const recent = (healLog.get(name) || []).filter((t) => now - t < 3600000);
    healLog.set(name, recent);
    const mins = Math.max(1, Math.round((now - unhealthySince.get(name)) / 60000));
    unhealthySince.set(name, now); // opnieuw afwachten voordat nogmaals wordt ingegrepen
    if (recent.length >= 3) {
      if (now - (lastAlert.get('heal-' + name) || 0) > 3600000) {
        lastAlert.set('heal-' + name, now);
        N.send('Herstellen gestopt', `${name} blijft ongezond na 3 herstarts in een uur. Cockpit herstart hem niet nogmaals.`, 'heal-' + name).catch(() => {});
      }
      continue;
    }
    try {
      expectStop(name);
      await docker('POST', `/containers/${c.Id}/restart?t=10`);
      recent.push(now);
      N.send('Container hersteld', `${name} was ${mins === 1 ? 'ongeveer 1 minuut' : mins + ' minuten'} ongezond en is herstart.`, 'heal-' + name).catch(() => {});
    } catch (e) { console.error('Herstellen mislukt:', name, e.message); }
  }
  for (const n of [...unhealthySince.keys()]) if (!sick.has(n)) unhealthySince.delete(n);
}

// Link naar de wijzigingen van een app, afgeleid uit het image-label "source". Alleen https-adressen; bij GitHub de pagina met releases.
function notesUrl(labels) {
  const src = String(labels['org.opencontainers.image.source'] || labels['org.opencontainers.image.url'] || '').trim();
  let u;
  try { u = new URL(src); } catch (_) { return null; }
  if (u.protocol !== 'https:' || u.username || u.password) return null;
  const gh = u.hostname === 'github.com' && u.pathname.match(/^\/([\w.-]+)\/([\w.-]+?)(?:\.git)?\/?$/);
  if (gh) return `https://github.com/${gh[1]}/${gh[2]}/releases`;
  return u.hostname === 'github.com' ? null : u.origin + u.pathname;
}

async function listContainers() {
  const list = await docker('GET', '/containers/json?all=1');
  return list.map((c) => {
    const labels = c.Labels || {};
    const name = (c.Names[0] || '').replace(/^\//, '');
    return {
      id: c.Id,
      name,
      image: c.Image,
      state: c.State,
      status: c.Status,
      created: (c.Created || 0) * 1000,
      stack: labels['com.docker.compose.project'] || null,
      service: labels['com.docker.compose.service'] || null,
      self: isSelf(c),
      protected: PROTECT.includes(name),
      stats: stats.get(c.Id) || null,
      update: U.resultFor(name),
      auto: U.isAuto(name),
      heal: U.isHeal(name),
      job: U.jobFor(name),
      rollback: U.hasRollback(name),
      notes: notesUrl(labels),
    };
  }).sort((a, b) => a.name.localeCompare(b.name));
}

const ACTIONS = { start: 'start', stop: 'stop', restart: 'restart' };

async function doAction(id, action) {
  if (action !== 'start') {
    try { expectStop((await docker('GET', `/containers/${encodeURIComponent(id)}/json`)).Name.replace(/^\//, '')); } catch (_) { /* container bestaat niet meer */ }
  }
  const suffix = action === 'start' ? '' : '?t=10';
  await docker('POST', `/containers/${encodeURIComponent(id)}/${ACTIONS[action]}${suffix}`);
}

/* ---------- Logs (live, SSE) ---------- */
async function streamLogs(req, res, id, tail) {
  let gone = false;
  res.on('close', () => { gone = true; });
  const info = await docker('GET', `/containers/${encodeURIComponent(id)}/json`);
  const tty = !!(info.Config && info.Config.Tty);
  const resp = await docker('GET',
    `/containers/${encodeURIComponent(id)}/logs?stdout=1&stderr=1&follow=1&timestamps=1&tail=${tail}`, { raw: true });
  if (resp.statusCode >= 400) throw Object.assign(new Error('Logs niet beschikbaar'), { status: resp.statusCode });
  if (gone) { resp.destroy(); return; } // de pagina was al weg: geen stroom open laten staan

  res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', 'X-Accel-Buffering': 'no' });
  const send = (s, text) => {
    for (const line of text.split('\n')) {
      if (line) res.write('data: ' + JSON.stringify({ s, l: line.replace(/\r$/, '') }) + '\n\n');
    }
  };
  let buf = Buffer.alloc(0);
  let rest = '';
  resp.on('data', (chunk) => {
    if (tty) {
      rest += chunk.toString('utf8');
      const parts = rest.split('\n');
      rest = parts.pop();
      send('out', parts.join('\n'));
      return;
    }
    buf = Buffer.concat([buf, chunk]);
    while (buf.length >= 8) {
      const size = buf.readUInt32BE(4);
      if (buf.length < 8 + size) break;
      send(buf[0] === 2 ? 'err' : 'out', buf.subarray(8, 8 + size).toString('utf8'));
      buf = buf.subarray(8 + size);
    }
  });
  resp.on('end', () => res.end());
  resp.on('error', () => res.end());
  const beat = setInterval(() => res.write(': hb\n\n'), 20000);
  req.on('close', () => { clearInterval(beat); resp.destroy(); });
}

/* ---------- Login en sessies ---------- */
const sign = (v) => crypto.createHmac('sha256', KEY).update(v).digest('hex');
function makeToken() {
  const exp = String(Date.now() + SESSION_MS);
  return exp + '.' + sign(exp);
}
function validToken(t) {
  if (!t) return false;
  const [exp, sig] = t.split('.');
  if (!exp || !sig || Number(exp) < Date.now()) return false;
  const a = Buffer.from(sig), b = Buffer.from(sign(exp));
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}
function cookies(req) {
  const out = {};
  for (const part of (req.headers.cookie || '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}
const fails = new Map();
function locked(ip) {
  const f = fails.get(ip);
  return f && f.count >= 5 && Date.now() - f.last < 10 * 60 * 1000;
}
function sameCreds(user, password) {
  const h = (v) => crypto.createHash('sha256').update(String(v)).digest();
  // Beide altijd vergelijken, zodat de uitkomst niet verraadt welk deel klopt
  const okUser = crypto.timingSafeEqual(h(user), h(USER));
  const okPass = crypto.timingSafeEqual(h(password), h(PASSWORD));
  return okUser && okPass;
}

/* ---------- HTTP ---------- */
const TYPES = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.webmanifest': 'application/manifest+json', '.ico': 'image/x-icon',
};
function json(res, code, obj) {
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(obj));
}
function readBody(req) {
  return new Promise((resolve) => {
    let d = '';
    let done = false;
    const finish = (v) => { if (!done) { done = true; resolve(v); } };
    req.on('data', (c) => { d += c; if (d.length > 10000) { finish({}); req.destroy(); } });
    req.on('end', () => { try { finish(JSON.parse(d || '{}')); } catch (_) { finish({}); } });
    req.on('close', () => finish({}));
    req.on('error', () => finish({}));
  });
}

// Achter een proxy (Nginx Proxy Manager) is het directe adres dat van de proxy: dan telt de doorgegeven header
const PRIVATE = /^(::1|127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|fc|fd|::ffff:(127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.))/i;
function viaProxy(req) { return PRIVATE.test(req.socket.remoteAddress || ''); }
function clientIp(req) {
  const fwd = String(req.headers['x-forwarded-for'] || '').split(',')[0].trim();
  return viaProxy(req) && fwd ? fwd : (req.socket.remoteAddress || '');
}
function cookieFlags(req) {
  const https = viaProxy(req) && String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim() === 'https';
  return `HttpOnly; SameSite=Strict; Path=/${https ? '; Secure' : ''}`;
}
function serveStatic(req, res, pathname) {
  const rel = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '');
  const file = path.normalize(path.join(PUBLIC, rel));
  if (!file.startsWith(PUBLIC + path.sep) || !fs.existsSync(file) || !fs.statSync(file).isFile()) {
    res.writeHead(404); return res.end('Niet gevonden');
  }
  res.writeHead(200, { 'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream' });
  fs.createReadStream(file).on('error', () => res.destroy()).pipe(res);
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  const p = url.pathname;
  try {
    if (!p.startsWith('/api/')) return serveStatic(req, res, p);

    if (p === '/api/login-versie' && req.method === 'GET') return json(res, 200, { versie: VERSIE });   // openbaar: alleen het versienummer, voor onder het loginvenster

    if (p === '/api/login' && req.method === 'POST') {
      if (req.headers['x-dock'] !== '1') return json(res, 403, { error: 'Verzoek geweigerd' });
      const ip = clientIp(req);
      if (locked(ip)) return json(res, 429, { error: 'Te veel mislukte pogingen. Probeer het over 10 minuten opnieuw.' });
      const body = await readBody(req);
      if (!sameCreds(body.username || '', body.password || '')) {
        const f = fails.get(ip) || { count: 0 };
        fails.set(ip, { count: f.count + 1, last: Date.now() });
        return json(res, 401, { error: 'Onjuiste gebruikersnaam of wachtwoord' });
      }
      fails.delete(ip);
      res.setHeader('Set-Cookie', `dock_session=${makeToken()}; ${cookieFlags(req)}; Max-Age=${SESSION_MS / 1000}`);
      return json(res, 200, { ok: true });
    }
    if (p === '/api/logout' && req.method === 'POST') {
      res.setHeader('Set-Cookie', `dock_session=; ${cookieFlags(req)}; Max-Age=0`);
      return json(res, 200, { ok: true });
    }

    if (!motor.SOCKET && !validToken(cookies(req).dock_session)) return json(res, 401, { error: 'Niet ingelogd' });

    if (req.method === 'GET' && p === '/api/containers') {
      if (!/[?&]stil=1/.test(req.url)) lastView = Date.now(); // het menubolletje start geen metingen
      return json(res, 200, { containers: await listContainers(), meta: U.meta() });
    }

    if (req.method === 'GET' && p === '/api/push') {
      const ep = url.searchParams.get('endpoint') || '';
      return json(res, 200, { publicKey: N.publicKey(), count: N.count(), mine: ep ? N.has(ep) : false, persistent: N.persistent() });
    }
    if (req.method === 'GET' && p === '/api/history') return json(res, 200, { history: U.history().slice(0, 30) });
    if (req.method === 'GET' && p === '/api/disk') return json(res, 200, await U.diskUsage());
    if (req.method === 'GET' && p === '/api/images') {
      const list = await U.unusedImages();
      return json(res, 200, { images: list, total: list.reduce((n, i) => n + i.size, 0) });
    }

    let m;
    m = p.match(/^\/api\/containers\/([0-9a-f]{12,64})\/info$/);
    if (req.method === 'GET' && m) {
      const c = await docker('GET', `/containers/${m[1]}/json`);
      const im = await docker('GET', `/images/${encodeURIComponent(c.Image)}/json`).catch(() => null);
      const lab = { ...((im && im.Config && im.Config.Labels) || {}), ...((c.Config && c.Config.Labels) || {}) };
      const ref = (c.Config && c.Config.Image) || '';
      const tag = /^[^@]*:([^:/@]+)(@|$)/.exec(ref);
      const labelVer = lab['org.opencontainers.image.version'] || lab['io.hass.version'] || lab.version || lab.VERSION || '';
      const tagVer = tag && !/^(latest|stable|main|master|release|nightly|develop|dev)$/i.test(tag[1]) ? tag[1] : '';
      const ports = [];
      const pb = (c.NetworkSettings && c.NetworkSettings.Ports) || {};
      for (const k of Object.keys(pb)) {
        const hosts = (pb[k] || []).map((h) => h.HostPort).filter(Boolean);
        ports.push(hosts.length ? `${[...new Set(hosts)].join(', ')} → ${k}` : k);
      }
      const rp = (c.HostConfig && c.HostConfig.RestartPolicy && c.HostConfig.RestartPolicy.Name) || '';
      return json(res, 200, {
        name: String(c.Name || '').replace(/^\//, ''),
        image: ref,
        version: labelVer || tagVer || '',
        versionBron: labelVer ? 'label' : (tagVer ? 'tag' : ''),
        built: (im && im.Created) || '',
        digest: ((im && im.RepoDigests && im.RepoDigests[0]) || '').replace(/^.*@sha256:/, '').slice(0, 12),
        created: c.Created || '',
        started: (c.State && c.State.StartedAt && !c.State.StartedAt.startsWith('0001')) ? c.State.StartedAt : '',
        state: (c.State && c.State.Status) || '',
        restarts: c.RestartCount || 0,
        restartPolicy: rp === 'no' ? '' : rp,
        ports,
        networks: Object.keys((c.NetworkSettings && c.NetworkSettings.Networks) || {}),
        mounts: (c.Mounts || []).length,
        source: lab['org.opencontainers.image.source'] || '',
      });
    }

    m = p.match(/^\/api\/containers\/([0-9a-f]{12,64})\/logs$/);
    if (req.method === 'GET' && m) {
      const tail = Math.min(Math.max(parseInt(url.searchParams.get('tail'), 10) || 300, 0), 5000);
      return await streamLogs(req, res, m[1], tail);
    }

    if (req.method === 'POST') {
      if (req.headers['x-dock'] !== '1') return json(res, 403, { error: 'Verzoek geweigerd' });
      m = p.match(/^\/api\/containers\/([0-9a-f]{12,64})\/(start|stop|restart|remove)$/);
      if (m) {
        const c = (await listContainers()).find((x) => x.id.startsWith(m[1]));
        if (!c) return json(res, 404, { error: 'Container niet gevonden' });
        if (c.self && m[2] !== 'start') return json(res, 400, { error: 'De containermotor kan zichzelf niet stoppen of herstarten' });
        if (c.protected && (m[2] === 'stop' || m[2] === 'remove')) return json(res, 400, { error: 'Dit onderdeel van Cockpit kan niet worden gestopt of verwijderd' });
        if (m[2] === 'remove') {
          if (c.self) return json(res, 400, { error: 'De containermotor kan zichzelf niet verwijderen' });
          if (c.state === 'running' || c.state === 'restarting') return json(res, 400, { error: 'De container moet eerst worden gestopt' });
          expectStop(c.name);
          await docker('DELETE', `/containers/${c.id}`);
          return json(res, 200, { ok: true });
        }
        await doAction(m[1], m[2]);
        return json(res, 200, { ok: true });
      }
      // Updates: zoeken, bijwerken, terugzetten. Lange acties draaien op de achtergrond; de lijst toont de voortgang.
      const background = (fn) => { fn().catch((e) => console.error('Achtergrondactie mislukt:', e.message)); };
      if (p === '/api/push/subscribe') { const b = await readBody(req); N.subscribe(b.subscription); return json(res, 200, { ok: true }); }
      if (p === '/api/push/unsubscribe') { const b = await readBody(req); N.unsubscribe(String(b.endpoint || '')); return json(res, 200, { ok: true }); }
      if (p === '/api/push/test') {
        const n = await N.send('Containers', 'Testmelding: meldingen zijn actief.', 'test');
        return json(res, 200, { ok: true, count: n });
      }
      if (p === '/api/images/prune') {
        const b = await readBody(req);
        return json(res, 200, { ok: true, ...(await U.prune(!!b.includeReserve)) });
      }
      if (p === '/api/self-update') {
        const me = (await listContainers()).find((x) => x.self);
        if (!me) return json(res, 400, { error: 'De containermotor kan de eigen container niet vinden' });
        U.startSelfUpdate(me.id);
        return json(res, 202, { ok: true });
      }
      if (p === '/api/check') {
        if (!U.meta().checking) background(() => U.check());
        return json(res, 202, { ok: true });
      }
      if (p === '/api/update-all') {
        const targets = (await listContainers()).filter((x) => !x.self && x.update && x.update.status === 'update');
        if (!targets.length) return json(res, 200, { ok: true, count: 0 });
        U.queue(targets.map((x) => x.name));
        background(() => U.updateMany(targets.map((x) => ({ id: x.id, name: x.name }))));
        return json(res, 202, { ok: true, count: targets.length });
      }
      if (p === '/api/settings') {
        const body = await readBody(req);
        if (body.intervalMin !== undefined) U.setInterval(Number(body.intervalMin));
        if (body.autoWindow !== undefined) U.setWindow(body.autoWindow);
        if (body.notifyUpdates !== undefined) U.setNotifyUpdates(String(body.notifyUpdates));
        return json(res, 200, { ok: true });
      }
      if (p === '/api/heal') {
        const body = await readBody(req);
        const c = (await listContainers()).find((x) => x.name === body.name);
        if (!c) return json(res, 404, { error: 'Container niet gevonden' });
        if (c.self) return json(res, 400, { error: 'De containermotor kan zichzelf niet herstarten' });
        U.setHeal(c.name, !!body.enabled);
        return json(res, 200, { ok: true });
      }
      if (p === '/api/skip' || p === '/api/unskip') {
        const body = await readBody(req);
        const c = (await listContainers()).find((x) => x.name === body.name);
        if (!c) return json(res, 404, { error: 'Container niet gevonden' });
        if (p === '/api/skip') U.skipUpdate(c.name); else U.unskipUpdate(c.name);
        return json(res, 200, { ok: true });
      }
      if (p === '/api/volumes/prune') return json(res, 200, { ok: true, ...(await U.pruneVolumes()) });
      if (p === '/api/buildcache/prune') return json(res, 200, { ok: true, ...(await U.pruneBuildCache()) });
      if (p === '/api/auto') {
        const body = await readBody(req);
        const c = (await listContainers()).find((x) => x.name === body.name);
        if (!c) return json(res, 404, { error: 'Container niet gevonden' });
        if (c.self) return json(res, 400, { error: 'De containermotor kan niet automatisch worden bijgewerkt' });
        U.setAuto(c.name, !!body.enabled);
        return json(res, 200, { ok: true });
      }
      m = p.match(/^\/api\/containers\/([0-9a-f]{12,64})\/(update|rollback)$/);
      if (m) {
        const c = (await listContainers()).find((x) => x.id.startsWith(m[1]));
        if (!c) return json(res, 404, { error: 'Container niet gevonden' });
        if (c.self) return json(res, 400, { error: 'De containermotor wordt bijgewerkt via de knop Motor bijwerken' });
        if (c.job && (c.job.state === 'bezig' || c.job.state === 'wacht')) return json(res, 409, { error: 'Er loopt al een actie voor deze container' });
        U.queue([c.name]);
        background(() => (m[2] === 'update' ? U.updateOne(c.id) : U.rollbackOne(c.id)).catch((e) => { U.release(c.name, e.message); throw e; }));
        return json(res, 202, { ok: true });
      }
    }
    return json(res, 404, { error: 'Onbekend adres' });
  } catch (e) {
    if (!res.headersSent) json(res, e.status || 500, { error: e.message || 'Er ging iets mis' });
    else res.end();
  }
});

process.on('unhandledRejection', (e) => console.error('Onverwachte fout:', (e && e.message) || e));
for (const sig of ['SIGTERM', 'SIGINT']) process.on(sig, () => process.exit(0)); // direct afsluiten bij stoppen

motor.luister(server, PORT, () => {
  console.log(`Containers ${VERSIE} gestart`);
  pollStats();
  watchEvents();
  setInterval(() => { healTick().catch(() => {}); }, Number(process.env.DOCK_HEAL_TICK_MS) || 30000).unref();
});
