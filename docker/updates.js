'use strict';
// Updates: nieuwere images zoeken (digestvergelijking met de registry), bijwerken en terugzetten.
const fs = require('fs');
const path = require('path');
const http = require('http');
const https = require('https');

const DATA_DIR = process.env.DOCK_DATA || '/data';
const STATE_FILE = path.join(DATA_DIR, 'state.json');
const START_WAIT_MS = Number(process.env.DOCK_START_WAIT_MS) || 8000;

const ARCH = { x64: 'amd64', arm64: 'arm64', arm: 'arm' }[process.arch] || process.arch;
const nameOf = (c) => (c.Names && c.Names[0] ? c.Names[0] : c.Name || '').replace(/^\//, '');

let docker = null;
let isSelf = () => false;
let notify = () => {};

const state = {
  settings: { intervalMin: 60, autoWindow: { on: false, from: '03:00', to: '05:00', tz: '' }, notifyUpdates: 'uit' },
  auto: {},      // containernaam -> true: automatisch bijwerken
  results: {},   // containernaam -> { status, note, checkedAt }
  rollback: {},  // containernaam -> { imageId, ref, at }
  skip: {},      // containernaam -> digest van de overgeslagen versie
  heal: {},      // containernaam -> true: herstarten als de container ongezond blijft
  history: [],   // laatste bijwerkacties, nieuwste eerst
  notified: {},  // containernaam -> digest waarvoor al een melding is verstuurd
  lastSummary: 0,
  lastCheck: null,
};
let persistent = false;
const jobs = new Map(); // containernaam -> { state: bezig|klaar|fout, msg, at }
let checking = false;
let selfJob = null; // voortgang van Dock zichzelf bijwerken: { state: bezig|klaar|fout, changed, msg }
const GESTART = Date.now(); // verandert als de motor opnieuw is gestart
let timer = null;
let nextCheck = null;

/* ---------- opslag ---------- */
function canWrite() {
  try { fs.mkdirSync(DATA_DIR, { recursive: true }); fs.accessSync(DATA_DIR, fs.constants.W_OK); return true; } catch (_) { return false; }
}
function load() {
  try {
    const s = JSON.parse(fs.readFileSync(STATE_FILE, 'utf8'));
    state.settings = { ...state.settings, ...(s.settings || {}) };
    state.auto = s.auto || {};
    state.results = s.results || {};
    state.rollback = s.rollback || {};
    state.skip = s.skip || {};
    state.heal = s.heal || {};
    state.history = Array.isArray(s.history) ? s.history : [];
    state.notified = s.notified || {};
    state.lastSummary = s.lastSummary || 0;
    state.lastCheck = s.lastCheck || null;
    persistent = true;
  } catch (_) { persistent = canWrite(); }
}
function save() {
  if (!persistent) return;
  try {
    const tmp = STATE_FILE + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(state));
    fs.renameSync(tmp, STATE_FILE);
  } catch (e) { persistent = false; console.error('Opslaan mislukt:', e.message); }
}

/* ---------- image-verwijzingen ---------- */
function parseRef(image) {
  if (!image || /^sha256:/.test(image) || image.includes('@')) return { pinned: true };
  let rest = image;
  let tag = 'latest';
  const slash = rest.lastIndexOf('/');
  const colon = rest.lastIndexOf(':');
  if (colon > slash) { tag = rest.slice(colon + 1); rest = rest.slice(0, colon); }
  const parts = rest.split('/');
  let host = 'docker.io';
  if (parts.length > 1 && (parts[0].includes('.') || parts[0].includes(':') || parts[0] === 'localhost')) host = parts.shift();
  let repo = parts.join('/');
  if (host === 'docker.io' && !repo.includes('/')) repo = 'library/' + repo;
  return { host, repo, tag, pullFrom: rest, display: image };
}

/* ---------- registry ---------- */
function httpReq(urlStr, { method = 'GET', headers = {} } = {}) {
  return new Promise((resolve, reject) => {
    const u = new URL(urlStr);
    const lib = u.protocol === 'http:' ? http : https;
    const r = lib.request({
      hostname: u.hostname, port: u.port || (u.protocol === 'http:' ? 80 : 443),
      path: u.pathname + u.search, method, timeout: 15000,
      headers: { 'User-Agent': 'dock', ...headers },
    }, (resp) => {
      const chunks = [];
      resp.on('data', (c) => chunks.push(c));
      resp.on('end', () => resolve({ status: resp.statusCode, headers: resp.headers, body: Buffer.concat(chunks).toString('utf8') }));
    });
    r.on('timeout', () => r.destroy(new Error('Registry reageert niet')));
    r.on('error', reject);
    r.end();
  });
}

const ACCEPT = [
  'application/vnd.oci.image.index.v1+json',
  'application/vnd.docker.distribution.manifest.list.v2+json',
  'application/vnd.oci.image.manifest.v1+json',
  'application/vnd.docker.distribution.manifest.v2+json',
].join(', ');

async function registryManifest(ref, what, method, kind = 'manifests') {
  const local = ref.host === 'localhost' || ref.host.startsWith('localhost:') || ref.host.startsWith('127.');
  const host = ref.host === 'docker.io' ? 'registry-1.docker.io' : ref.host;
  let url = `${local ? 'http' : 'https'}://${host}/v2/${ref.repo}/${kind}/${what}`;
  let token = null;
  for (let i = 0; i < 6; i++) {
    const headers = { Accept: ACCEPT };
    if (token) headers.Authorization = 'Bearer ' + token;
    const r = await httpReq(url, { method, headers });
    if ([301, 302, 303, 307, 308].includes(r.status) && r.headers.location) {
      url = new URL(r.headers.location, url).toString();
      token = null;
      continue;
    }
    if (r.status === 401 && !token) {
      const m = /Bearer\s+(.*)/i.exec(r.headers['www-authenticate'] || '');
      if (!m) throw new Error('De registry vereist authenticatie');
      const p = Object.fromEntries([...m[1].matchAll(/(\w+)="([^"]*)"/g)].map((x) => [x[1], x[2]]));
      const tu = new URL(p.realm);
      if (p.service) tu.searchParams.set('service', p.service);
      tu.searchParams.set('scope', p.scope || `repository:${ref.repo}:pull`);
      const tr = await httpReq(tu.toString());
      if (tr.status !== 200) throw new Error('Geen toegang tot de registry (mogelijk een privé-image)');
      const j = JSON.parse(tr.body);
      token = j.token || j.access_token;
      continue;
    }
    if (r.status === 401 || r.status === 403) throw new Error('Geen toegang tot het image (mogelijk privé)');
    if (r.status === 404) throw new Error('Image niet gevonden in de registry');
    if (r.status === 200) return r;
    throw new Error('Registry antwoordde met status ' + r.status);
  }
  throw new Error('Te veel omleidingen bij de registry');
}

async function remoteDigest(ref) {
  const r = await registryManifest(ref, ref.tag, 'HEAD');
  const d = r.headers['docker-content-digest'];
  if (!d) throw new Error('De registry leverde geen digest');
  return d;
}

// Voor images zonder versiecode op de server: de image-id is de versiecode van de configuratie
// (klassieke opslag) of van de hele index (containerd-opslag). Beide zijn op te zoeken in de registry.
async function remoteIds(ref, indexDigest) {
  const ids = new Set([indexDigest]);
  try {
    const m = await platformManifest(ref, indexDigest, ids);
    if (m && m.config && m.config.digest) ids.add(m.config.digest);
  } catch (_) { /* dan blijft alleen de index over */ }
  return ids;
}

// Haalt het manifest op; bij een index daarvan dat van dit platform (linux/<arch>). Verzamelt de digests in `seen`.
async function platformManifest(ref, digest, seen) {
  const m = JSON.parse((await registryManifest(ref, digest, 'GET')).body);
  if (!Array.isArray(m.manifests)) return m;
  const pick = m.manifests.find((x) => x.platform && x.platform.os === 'linux' && x.platform.architecture === ARCH);
  if (!pick) return null;
  if (seen) seen.add(pick.digest);
  return JSON.parse((await registryManifest(ref, pick.digest, 'GET')).body);
}

// Versienummer uit de labels van een image (OCI-label, of het label van linuxserver.io)
function versionFrom(labels, tag) {
  const l = labels || {};
  let v = l['org.opencontainers.image.version'] || '';
  if (!v && l.build_version) { const m = /version:-\s*(\S+)/i.exec(l.build_version); v = m ? m[1] : ''; }
  if (/^(latest|beta|main|master|dev|nightly|stable|edge|develop)$/i.test(v)) v = '';
  if (!v && /^v?\d/.test(tag || '')) v = tag;
  return v ? v.replace(/^v(?=\d)/, '') : null;
}

async function remoteVersion(ref, indexDigest) {
  try {
    const m = await platformManifest(ref, indexDigest);
    if (!m || !m.config || !m.config.digest) return null;
    const cfg = JSON.parse((await registryManifest(ref, m.config.digest, 'GET', 'blobs')).body);
    return versionFrom((cfg.config || {}).Labels, ref.tag);
  } catch (_) { return null; }
}

/* ---------- controleren ---------- */
async function checkOne(info, remoteCache) {
  const ctx = { cur: null, rd: null };
  const res = await checkCore(info, remoteCache, ctx);
  const out = { ...res };
  if (ctx.cur) out.cur = ctx.cur;
  if (res.status === 'update' && ctx.rd) out.rd = ctx.rd;
  if (res.status === 'update' && ctx.rd) {
    const next = await remoteVersion(parseRef(info.Config.Image), ctx.rd);
    if (next && next !== ctx.cur) out.next = next;
  }
  return out;
}

async function checkCore(info, remoteCache, ctx) {
  const ref = parseRef(info.Config.Image);
  if (ref.pinned) return { status: 'vast', note: 'Vastgezet op een vaste versie' };
  let locals = [];
  ctx.cur = versionFrom({}, ref.tag);
  try {
    const img = await docker('GET', `/images/${encodeURIComponent(info.Image)}/json`);
    locals = (img.RepoDigests || []).map((d) => d.split('@')[1]).filter(Boolean);
    ctx.cur = versionFrom((img.Config || {}).Labels, ref.tag);
  } catch (_) { /* image niet meer aanwezig */ }
  const key = `${ref.host}/${ref.repo}:${ref.tag}`;
  if (!remoteCache.has(key)) remoteCache.set(key, remoteDigest(ref).then((d) => ({ d }), (e) => ({ e })));
  const r = await remoteCache.get(key);
  if (r.e) return { status: 'fout', note: r.e.message };
  ctx.rd = r.d;
  if (locals.length) return locals.includes(r.d) ? { status: 'actueel' } : { status: 'update' };
  // Geen versiecode lokaal: vergelijk de image-id met wat de registry nu onder de tag heeft
  if ((await remoteIds(ref, r.d)).has(info.Image)) return { status: 'actueel' };
  const tagged = await docker('GET', `/images/${encodeURIComponent(ref.display)}/json`).catch(() => null);
  if (tagged) return tagged.Id === info.Image ? { status: 'update' } : { status: 'update', note: 'Nieuwere versie reeds beschikbaar op de server' };
  return { status: 'lokaal', note: 'Lokaal gebouwd, vergelijking niet mogelijk' };
}

async function check() {
  if (checking) return;
  checking = true;
  try {
    const list = await docker('GET', '/containers/json?all=1');
    const cache = new Map();
    const queue = [...list];
    const seen = new Set();
    const worker = async () => {
      while (queue.length) {
        const c = queue.shift();
        const name = nameOf(c);
        seen.add(name);
        try {
          const info = await docker('GET', `/containers/${c.Id}/json`);
          const r = { ...(await checkOne(info, cache)), checkedAt: Date.now() };
          if (r.status === 'update' && r.rd && state.skip[name] === r.rd) { r.status = 'overgeslagen'; r.note = 'Deze versie is overgeslagen'; }
          else if (state.skip[name]) delete state.skip[name]; // er is een nieuwere versie, of het is niet meer van toepassing
          state.results[name] = r;
        } catch (e) {
          state.results[name] = { status: 'fout', note: e.message, checkedAt: Date.now() };
        }
      }
    };
    await Promise.all([worker(), worker(), worker(), worker()]);
    for (const n of Object.keys(state.results)) if (!seen.has(n)) delete state.results[n];
    for (const n of Object.keys(state.skip)) if (!seen.has(n)) delete state.skip[n];
    state.lastCheck = Date.now();
    save();
  } finally { checking = false; }
  await notifyNew().catch(() => {});
  await runAutoUpdates();
}

/* ---------- melding bij nieuwe updates ---------- */
const listNames = (a) => (a.length <= 5 ? a : [...a.slice(0, 5), `${a.length - 5} andere`]).join(', ').replace(/, ([^,]*)$/, ' en $1');
async function notifyNew() {
  const mode = state.settings.notifyUpdates;
  if (mode !== 'direct' && mode !== 'dagelijks') return;
  // Containers met automatisch bijwerken regelen dit zelf en melden het daarna
  const open = Object.keys(state.results).filter((n) => state.results[n].status === 'update' && !state.auto[n]);
  const fresh = open.filter((n) => state.notified[n] !== state.results[n].rd);
  let list = null;
  if (mode === 'direct') list = fresh;
  else if (Date.now() - state.lastSummary >= 24 * 3600000) list = open;
  if (!list || !list.length) return;
  const text = list.length === 1 ? `${list[0]} heeft een nieuwe versie.` : `${list.length} updates beschikbaar: ${listNames(list)}.`;
  notify(list.length === 1 ? 'Update beschikbaar' : 'Updates beschikbaar', text, 'update-beschikbaar');
  for (const n of open) state.notified[n] = state.results[n].rd;
  for (const n of Object.keys(state.notified)) if (!state.results[n] || state.results[n].status !== 'update') delete state.notified[n];
  if (mode === 'dagelijks') state.lastSummary = Date.now();
  save();
}

/* ---------- geschiedenis ---------- */
function addHistory(e) {
  state.history.unshift({ at: Date.now(), ...e });
  if (state.history.length > 100) state.history.length = 100;
  save();
}

/* ---------- update overslaan ---------- */
function skipUpdate(name) {
  const r = state.results[name];
  if (!r || r.status !== 'update') throw Object.assign(new Error('Er is geen update om over te slaan'), { status: 400 });
  if (!r.rd) throw Object.assign(new Error('Controleer eerst opnieuw op updates'), { status: 400 });
  state.skip[name] = r.rd;
  state.results[name] = { ...r, status: 'overgeslagen', note: 'Deze versie is overgeslagen' };
  save();
}
function unskipUpdate(name) {
  const r = state.results[name];
  if (!r || r.status !== 'overgeslagen') throw Object.assign(new Error('Deze update is niet overgeslagen'), { status: 400 });
  const { note, ...rest } = r;
  state.results[name] = { ...rest, status: 'update' };
  delete state.skip[name];
  save();
}

// Is het nu binnen het ingestelde tijdvenster voor automatisch bijwerken? Zonder venster is het altijd toegestaan.
function minutesNow(tz) {
  const opt = { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' };
  let parts;
  try { parts = new Intl.DateTimeFormat('en-GB', tz ? { ...opt, timeZone: tz } : opt).formatToParts(new Date()); }
  catch (_) { parts = new Intl.DateTimeFormat('en-GB', opt).formatToParts(new Date()); }
  const get = (t) => Number(parts.find((x) => x.type === t).value);
  return get('hour') * 60 + get('minute');
}
const toMin = (hhmm) => { const [h, m] = hhmm.split(':').map(Number); return h * 60 + m; };
function inWindow() {
  const w = state.settings.autoWindow;
  if (!w || !w.on) return true;
  const now = minutesNow(w.tz), a = toMin(w.from), b = toMin(w.to);
  return a < b ? now >= a && now < b : now >= a || now < b; // een venster over middernacht kan ook
}
const pendingAuto = () => Object.keys(state.auto).some((n) => state.auto[n] && state.results[n] && state.results[n].status === 'update');

let autoRunning = false;
async function runAutoUpdates() {
  if (autoRunning || !inWindow()) return;
  autoRunning = true;
  try {
    let list;
    try { list = await docker('GET', '/containers/json?all=1'); } catch (_) { return; }
    for (const c of list) {
      const name = nameOf(c);
      if (state.auto[name] && state.results[name] && state.results[name].status === 'update' && !isSelf(c)) {
        await updateOne(c.Id, { auto: true }).catch(() => {});
      }
    }
  } finally { autoRunning = false; }
}

// Met een tijdvenster hoeft de controle niet in het venster te vallen: tijdens het venster worden de wachtende updates alsnog uitgevoerd.
function windowTick() {
  const w = state.settings.autoWindow;
  if (!w || !w.on || checking || autoRunning || !inWindow() || !pendingAuto()) return;
  if (!state.lastCheck || Date.now() - state.lastCheck > 3600000) check().catch(() => {}); else runAutoUpdates().catch(() => {});
}

/* ---------- bijwerken ---------- */
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
function setJob(name, st, msg) { jobs.set(name, { state: st, msg, at: Date.now() }); }

async function pull(ref) {
  const resp = await docker('POST', `/images/create?fromImage=${encodeURIComponent(ref.pullFrom)}&tag=${encodeURIComponent(ref.tag)}`, { raw: true });
  // Een pull mag lang duren, maar niet zonder enig teken van leven: dan zou de update eeuwig blijven hangen
  let idle;
  const arm = () => { clearTimeout(idle); idle = setTimeout(() => resp.destroy(new Error('Ophalen reageert niet meer')), 180000); };
  arm();
  let text;
  try {
    text = await new Promise((res, rej) => {
      const ch = [];
      resp.on('data', (c) => { ch.push(c); arm(); });
      resp.on('end', () => res(Buffer.concat(ch).toString('utf8')));
      resp.on('error', rej);
      resp.on('close', () => { if (!resp.complete) rej(new Error('Verbinding met Docker verbroken tijdens het ophalen')); });
    });
  } finally { clearTimeout(idle); }
  if (resp.statusCode >= 400) {
    let m = text;
    try { m = JSON.parse(text).message; } catch (_) { /* geen JSON */ }
    throw new Error(m || 'Ophalen mislukt');
  }
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    let j;
    try { j = JSON.parse(line); } catch (_) { continue; }
    if (j.error) throw new Error(j.error);
  }
}

const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

// Maakt de container opnieuw aan met dezelfde instellingen. Lukt de nieuwe niet, dan komt de oude terug.
// Een poort kan net na het stoppen van de oude container nog even bezet zijn. Probeer het dus een paar keer,
// en noem bij een blijvende fout de container die de poort echt vasthoudt.
const PORT_RETRIES = Number(process.env.DOCK_PORT_RETRIES || 4);
const PORT_RETRY_MS = Number(process.env.DOCK_PORT_RETRY_MS || 3000);
const portBusy = (e) => /port is already allocated|address already in use/i.test(String((e && e.message) || ''));

async function whoHoldsPort(message) {
  const m = /:(\d{2,5}) failed|:(\d{2,5}):.*already in use/i.exec(String(message || '')) || /(\d{2,5})\b[^\d]*$/.exec(String(message || ''));
  const port = m && Number(m[1] || m[2]);
  if (!port) return null;
  try {
    const list = await docker('GET', '/containers/json');
    for (const c of list) {
      if ((c.Ports || []).some((p) => p.PublicPort === port)) return { port, name: nameOf({ Names: c.Names, Name: (c.Names || [])[0] }) };
    }
  } catch (_) { /* niet erg */ }
  return { port, name: null };
}

async function startWithPortRetry(id) {
  let last;
  for (let i = 0; i <= PORT_RETRIES; i++) {
    try { await docker('POST', `/containers/${id}/start`); return; } catch (e) {
      last = e;
      if (!portBusy(e) || i === PORT_RETRIES) break;
      await sleep(PORT_RETRY_MS);
    }
  }
  if (portBusy(last)) {
    const h = await whoHoldsPort(last.message);
    if (h) {
      const err = new Error(h.name
        ? `Poort ${h.port} wordt al gebruikt door de container ${h.name}`
        : `Poort ${h.port} is bezet door iets anders op de server (geen Docker-container)`);
      throw err;
    }
  }
  throw last;
}

// Stopt een container en controleert daarna of hij echt uit is. Een herstartregel van Docker of ZimaOS
// mag hem niet meteen terugzetten: dan blijft de poort bezet en mislukt de update.
async function stopForSure(id, restartPolicy) {
  if (restartPolicy && restartPolicy.Name && restartPolicy.Name !== 'no') {
    await docker('POST', `/containers/${id}/update`, { body: { RestartPolicy: { Name: 'no', MaximumRetryCount: 0 } } }).catch(() => {});
  }
  for (let i = 0; i < 3; i++) {
    await docker('POST', `/containers/${id}/stop?t=10`).catch((e) => { if (e.status !== 304) throw e; });
    const st = (await docker('GET', `/containers/${id}/json`)).State || {};
    if (!st.Running && !st.Restarting) return;
    await sleep(1500);
  }
  await docker('POST', `/containers/${id}/kill`).catch(() => {});
  await sleep(1000);
  const st = (await docker('GET', `/containers/${id}/json`)).State || {};
  if (st.Running || st.Restarting) throw new Error('De oude versie liet zich niet stoppen');
}

async function recreate(oldId, imageRef) {
  const info = await docker('GET', `/containers/${oldId}/json`);
  oldId = info.Id; // vaste id gebruiken: een naam wijst na het hernoemen naar iets anders
  const name = nameOf(info);
  const wasRunning = !!(info.State && info.State.Running);
  const short = info.Id.slice(0, 12);

  // Alleen wat de gebruiker zelf instelde meenemen, niet wat het oude image als standaard meegaf
  let oldImgCfg = {};
  try { oldImgCfg = (await docker('GET', `/images/${encodeURIComponent(info.Image)}/json`)).Config || {}; } catch (_) { /* geen image-info */ }
  const cfg = { ...info.Config, Image: imageRef };
  if (cfg.Hostname === short) delete cfg.Hostname;
  for (const k of ['Cmd', 'Entrypoint', 'WorkingDir', 'User', 'Healthcheck', 'StopSignal']) {
    if (same(cfg[k], oldImgCfg[k])) delete cfg[k];
  }
  const imgEnv = new Set(oldImgCfg.Env || []);
  cfg.Env = (cfg.Env || []).filter((e) => !imgEnv.has(e));
  const imgLabels = oldImgCfg.Labels || {};
  cfg.Labels = Object.fromEntries(Object.entries(cfg.Labels || {}).filter(([k, v]) => imgLabels[k] !== v));

  const nets = info.NetworkSettings.Networks || {};
  const mode = info.HostConfig.NetworkMode;
  const names = Object.keys(nets);
  const primary = nets[mode] ? mode : (names[0] || null);
  // Aliassen mogen alleen op zelfgemaakte netwerken, niet op het standaardnetwerk bridge
  const endpoint = (n) => {
    const al = ['bridge', 'host', 'none'].includes(n) ? [] : (nets[n].Aliases || []).filter((a) => a !== short && a !== info.Id);
    return { ...(al.length ? { Aliases: al } : {}), ...(nets[n].IPAMConfig ? { IPAMConfig: nets[n].IPAMConfig } : {}) };
  };
  const body = { ...cfg, HostConfig: info.HostConfig };
  const special = ['host', 'none'].includes(mode) || String(mode).startsWith('container:');
  if (primary && !special) body.NetworkingConfig = { EndpointsConfig: { [primary]: endpoint(primary) } };

  const oldName = `${name}-dock-oud`;
  // Een restant van een eerdere mislukte update houdt de tijdelijke naam bezet. Is dat restant gestopt of nooit gestart, dan ruimen we het eerst op.
  try {
    const stale = await docker('GET', `/containers/${encodeURIComponent(oldName)}/json`);
    if (stale.Id !== oldId) {
      if (stale.State && stale.State.Running) throw new Error(`Er draait al een container met de naam ${oldName}. Verwijder die eerst.`);
      await docker('DELETE', `/containers/${stale.Id}`);
    }
  } catch (e) { if (e.status !== 404) throw e; }
  const oldPolicy = info.HostConfig.RestartPolicy;
  if (wasRunning) await stopForSure(oldId, oldPolicy);
  try {
    await docker('POST', `/containers/${oldId}/rename?name=${encodeURIComponent(oldName)}`);
  } catch (e) {
    if (wasRunning) await docker('POST', `/containers/${oldId}/start`).catch(() => {}); // niet gestopt achterlaten
    throw e;
  }

  let newId = null;
  const restoreOld = async () => {
    if (newId) await docker('DELETE', `/containers/${newId}?force=1`).catch(() => {});
    await docker('POST', `/containers/${oldId}/rename?name=${encodeURIComponent(name)}`);
    if (oldPolicy && oldPolicy.Name && oldPolicy.Name !== 'no') await docker('POST', `/containers/${oldId}/update`, { body: { RestartPolicy: oldPolicy } }).catch(() => {});
    if (wasRunning) await docker('POST', `/containers/${oldId}/start`).catch(() => {});
  };
  try {
    const created = await docker('POST', `/containers/create?name=${encodeURIComponent(name)}`, { body });
    newId = created.Id;
    if (!special) {
      for (const n of names.filter((x) => x !== primary)) {
        await docker('POST', `/networks/${encodeURIComponent(n)}/connect`, { body: { Container: newId, EndpointConfig: endpoint(n) } });
      }
    }
    if (wasRunning) {
      await stopForSure(oldId, null); // nog een keer controleren dat de oude echt uit is
      await startWithPortRetry(newId);
      await sleep(START_WAIT_MS);
      const st = (await docker('GET', `/containers/${newId}/json`)).State || {};
      if (!st.Running || st.Restarting) throw new Error('De nieuwe versie bleef niet actief');
    }
  } catch (e) {
    await restoreOld();
    const err = new Error(`Update mislukt. De vorige versie is hersteld. Oorzaak: ${e.message}`);
    err.restored = true;
    throw err;
  }
  for (let i = 0; i < 3; i++) {
    try { await docker('DELETE', `/containers/${oldId}?force=1`); return; } catch (e) {
      if (e.status === 404) return;
      if (i === 2) console.error('Oude container niet verwijderd:', e.message);
      await sleep(1500);
    }
  }
}

// Per container maar één actie tegelijk. De controle op de taakstatus alleen is niet genoeg: een container in de
// wachtrij telt dan niet als bezig, en twee gelijktijdige updates hernoemen dezelfde container dan twee keer.
const actief = new Set();
async function exclusief(name, fn) {
  if (actief.has(name)) throw new Error('Er loopt al een actie voor deze container');
  actief.add(name);
  try { return await fn(); } finally { actief.delete(name); }
}

async function updateOne(id, opts = {}) {
  const info = await docker('GET', `/containers/${id}/json`);
  const name = nameOf(info);
  if (isSelf({ Id: info.Id, Names: [info.Name] })) throw new Error('De containermotor wordt bijgewerkt via de knop Motor bijwerken.');
  if (actief.has(name)) throw new Error('Er loopt al een actie voor deze container');
  const ref = parseRef(info.Config.Image);
  if (ref.pinned) { setJob(name, 'fout', 'Vastgezet op een vaste versie'); throw new Error('Vastgezet'); }
  return exclusief(name, async () => {
  setJob(name, 'bezig', 'Nieuwe versie ophalen…');
  try {
    // Bewaar de huidige versie onder een eigen naam, zodat terugzetten mogelijk blijft
    await docker('POST', `/images/${encodeURIComponent(info.Image)}/tag?repo=dock-rollback&tag=${encodeURIComponent(name)}`).catch(() => {});
    await pull(ref);
    setJob(name, 'bezig', 'Container opnieuw aanmaken…');
    await recreate(info.Id, info.Config.Image);
    state.rollback[name] = { imageId: info.Image, ref: info.Config.Image, at: Date.now() };
    const prevRes = state.results[name] || {};
    delete state.skip[name];
    addHistory({ name, kind: 'update', ok: true, from: prevRes.cur || null, to: prevRes.next || null, auto: !!opts.auto });
    state.results[name] = { status: 'actueel', note: 'Zojuist bijgewerkt', checkedAt: Date.now(), ...(prevRes.next ? { cur: prevRes.next } : {}) };
    save();
    setJob(name, 'klaar', 'Bijgewerkt');
    if (opts.auto) notify('Automatisch bijgewerkt', `${name} is bijgewerkt naar de nieuwste versie.`, 'update-' + name);
  } catch (e) {
    setJob(name, 'fout', e.message);
    addHistory({ name, kind: 'update', ok: false, msg: e.message, auto: !!opts.auto });
    notify('Update mislukt', `${name}: ${e.message}`, 'update-' + name);
    throw e;
  }
  });
}

async function rollbackOne(id) {
  const info = await docker('GET', `/containers/${id}/json`);
  const name = nameOf(info);
  const rb = state.rollback[name];
  if (!rb) throw new Error('Er is geen vorige versie beschikbaar');
  if (actief.has(name)) throw new Error('Er loopt al een actie voor deze container');
  const ref = parseRef(rb.ref);
  return exclusief(name, async () => {
  setJob(name, 'bezig', 'Vorige versie terugzetten…');
  try {
    await docker('POST', `/images/${encodeURIComponent(rb.imageId)}/tag?repo=${encodeURIComponent(ref.pullFrom)}&tag=${encodeURIComponent(ref.tag)}`);
    await recreate(info.Id, rb.ref);
    delete state.rollback[name];
    state.auto[name] = false; // anders zou de update meteen weer terugkomen
    state.results[name] = { status: 'update', note: 'Teruggezet naar de vorige versie', checkedAt: Date.now() };
    save();
    setJob(name, 'klaar', 'Teruggezet naar de vorige versie. Automatisch bijwerken is uitgeschakeld.');
    addHistory({ name, kind: 'rollback', ok: true });
  } catch (e) {
    setJob(name, 'fout', e.message);
    addHistory({ name, kind: 'rollback', ok: false, msg: e.message });
    throw e;
  }
  });
}

// Zet containers vast in de wachtrij, zodat de pagina meteen kan tonen dat ze aan de beurt komen
function queue(names) { for (const n of names) if (!actief.has(n)) setJob(n, 'wacht', 'In wachtrij'); }
// Een taak die nooit begon (bijvoorbeeld omdat de container intussen weg is) mag niet eeuwig in de wachtrij blijven staan
function release(name, msg) { const j = jobs.get(name); if (j && j.state === 'wacht') setJob(name, 'fout', msg); }

async function updateMany(targets) {
  // De eigen onderdelen van Cockpit als laatste, het dashboard helemaal achteraan: het scherm blijft zo het langst bereikbaar
  const eigen = (process.env.DOCK_PROTECT || '').split(',').map((s) => s.trim());
  const rang = (t) => eigen.indexOf(t.name) < 0 ? -1 : eigen.length - eigen.indexOf(t.name);
  for (const t of [...targets].sort((a, b) => rang(a) - rang(b))) await updateOne(t.id).catch((e) => release(t.name, e.message));
}


/* ---------- opruimen van ongebruikte images ---------- */
async function unusedImages() {
  const [imgs, cons] = await Promise.all([docker('GET', '/images/json'), docker('GET', '/containers/json?all=1')]);
  const inUse = new Set(cons.map((c) => c.ImageID));
  const names = new Set(cons.map((c) => nameOf(c)));
  const out = [];
  for (const im of imgs) {
    if (inUse.has(im.Id)) continue;
    const tags = (im.RepoTags || []).filter((x) => x !== '<none>:<none>');
    const reserve = tags.some((x) => x.startsWith('dock-rollback:') && names.has(x.slice('dock-rollback:'.length)) && state.rollback[x.slice('dock-rollback:'.length)]);
    out.push({ id: im.Id, tags, size: im.Size || 0, created: im.Created || 0, reserve });
  }
  return out.sort((a, b) => b.size - a.size);
}

async function prune(includeReserve) {
  let removed = 0, freed = 0;
  const errors = [];
  for (const im of await unusedImages()) {
    if (im.reserve && !includeReserve) continue;
    try {
      if (im.tags.length) for (const tg of im.tags) await docker('DELETE', `/images/${encodeURIComponent(tg)}`);
      else await docker('DELETE', `/images/${encodeURIComponent(im.id)}`);
      removed++; freed += im.size;
      for (const tg of im.tags) if (tg.startsWith('dock-rollback:')) delete state.rollback[tg.slice('dock-rollback:'.length)];
    } catch (e) { errors.push(e.message); }
  }
  save();
  return { removed, freed, errors };
}

/* ---------- schijfruimte, volumes en build-cache ---------- */
async function diskUsage() {
  const d = await docker('GET', '/system/df');
  const sum = (a, f) => (a || []).reduce((n, x) => n + Math.max(0, f(x) || 0), 0);
  const vols = (d.Volumes || []).map((v) => ({ name: v.Name, size: Math.max(0, (v.UsageData && v.UsageData.Size) || 0), used: !((v.UsageData && v.UsageData.RefCount) === 0), anonymous: /^[0-9a-f]{64}$/.test(v.Name) }));
  const cache = d.BuildCache || [];
  return {
    images: d.LayersSize || sum(d.Images, (i) => i.Size),
    containers: sum(d.Containers, (c) => c.SizeRw),
    volumes: sum(vols, (v) => v.size),
    buildCache: sum(cache, (c) => c.Size),
    buildCacheFree: sum(cache.filter((c) => !c.InUse), (c) => c.Size),
    unusedVolumes: vols.filter((v) => !v.used).sort((a, b) => b.size - a.size),
  };
}
async function pruneVolumes() {
  let removed = 0, freed = 0;
  const errors = [];
  for (const v of (await diskUsage()).unusedVolumes) {
    try { await docker('DELETE', `/volumes/${encodeURIComponent(v.name)}`); removed++; freed += v.size; } catch (e) { errors.push(e.message); }
  }
  return { removed, freed, errors };
}
async function pruneBuildCache() {
  const r = await docker('POST', '/build/prune?all=true');
  return { freed: (r && r.SpaceReclaimed) || 0 };
}

/* ---------- De containermotor zichzelf bijwerken: een tijdelijk hulpje vervangt hem ---------- */
async function selfUpdate(id) {
  const info = await docker('GET', `/containers/${id}/json`);
  const ref = info.Config.Image;
  if (parseRef(ref).pinned) throw new Error('De containermotor staat vastgezet op een vaste versie');
  await pull(parseRef(ref));
  const fresh = await docker('GET', `/images/${encodeURIComponent(ref)}/json`);
  if (fresh.Id === info.Image) return { changed: false };
  await docker('DELETE', '/containers/cockpit3-updater?force=1').catch(() => {});
  const sock = process.env.DOCKER_SOCKET || '/var/run/docker.sock';
  const helper = await docker('POST', '/containers/create?name=cockpit3-updater', {
    body: {
      Image: ref, Cmd: ['node', '/app/docker/updater.js', info.Id, ref],
      Healthcheck: { Test: ['NONE'] },
      Env: [`DOCKER_SOCKET=${sock}`],
      HostConfig: { Binds: [`${sock}:${sock}`], AutoRemove: true },
    },
  });
  await docker('POST', `/containers/${helper.Id}/start`);
  // De nieuwe Dock leest dit bij het opstarten, zodat er niet nog even "update" staat
  const prev = state.results[nameOf(info)] || {};
  addHistory({ name: nameOf(info), kind: 'update', ok: true, from: prev.cur || null, to: prev.next || null, self: true });
  state.results[nameOf(info)] = { status: 'actueel', note: 'Zojuist bijgewerkt', checkedAt: Date.now() };
  delete state.skip[nameOf(info)];
  save();
  return { changed: true };
}

// Start de zelf-update op de achtergrond; de pagina volgt de voortgang via meta.selfUpdate
function startSelfUpdate(id) {
  if (selfJob && selfJob.state === 'bezig') return;
  selfJob = { state: 'bezig' };
  selfUpdate(id)
    .then((r) => { selfJob = { state: 'klaar', changed: r.changed }; })
    .catch((e) => { selfJob = { state: 'fout', msg: e.message }; addHistory({ name: process.env.DOCK_SELF || 'cockpit3-docker', kind: 'update', ok: false, msg: e.message, self: true }); });
}

/* ---------- planner ---------- */
function schedule() {
  clearTimeout(timer);
  nextCheck = null;
  const m = state.settings.intervalMin;
  if (!m) return;
  nextCheck = Date.now() + m * 60000;
  timer = setTimeout(async () => { await check().catch(() => {}); schedule(); }, m * 60000);
}

function init(deps) {
  docker = deps.docker;
  isSelf = deps.isSelf;
  load();
  schedule();
  setInterval(windowTick, Number(process.env.DOCK_WINDOW_TICK_MS) || 300000).unref();
  setTimeout(() => { check().catch(() => {}); }, Number(process.env.DOCK_FIRST_CHECK_MS) || 30000);
}

function setInterval_(min) {
  const allowed = [0, 15, 30, 60, 180, 360, 1440];
  if (!allowed.includes(min)) throw Object.assign(new Error('Ongeldig interval'), { status: 400 });
  state.settings.intervalMin = min;
  save();
  schedule();
}
function setWindow(w) {
  const ok = (v) => typeof v === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(v);
  if (!w || !ok(w.from) || !ok(w.to)) throw Object.assign(new Error('Ongeldige tijd'), { status: 400 });
  if (w.on && w.from === w.to) throw Object.assign(new Error('Begin- en eindtijd mogen niet gelijk zijn'), { status: 400 });
  let tz = typeof w.tz === 'string' ? w.tz.slice(0, 64) : '';
  try { if (tz) new Intl.DateTimeFormat('en-GB', { timeZone: tz }); } catch (_) { tz = ''; }
  state.settings.autoWindow = { on: !!w.on, from: w.from, to: w.to, tz };
  save();
}
function setAuto(name, on) { state.auto[name] = !!on; save(); }
function setHeal(name, on) { if (on) state.heal[name] = true; else delete state.heal[name]; save(); }
function setNotifyUpdates(m) {
  if (!['uit', 'direct', 'dagelijks'].includes(m)) throw Object.assign(new Error('Ongeldige keuze'), { status: 400 });
  state.settings.notifyUpdates = m;
  if (m === 'uit') { state.notified = {}; }
  save();
}

module.exports = {
  unusedImages, prune, queue, release, selfUpdate, startSelfUpdate, recreate, setNotify: (fn) => { notify = fn; }, useDocker: (fn) => { docker = fn; },
  init, check, updateOne, updateMany, rollbackOne, setInterval: setInterval_, setWindow, setAuto, setHeal, setNotifyUpdates, skipUpdate, unskipUpdate, diskUsage, pruneVolumes, pruneBuildCache, parseRef, remoteDigest,
  isHeal: (n) => !!state.heal[n],
  history: () => state.history,
  resultFor: (n) => state.results[n] || null,
  isAuto: (n) => !!state.auto[n],
  jobFor: (n) => jobs.get(n) || null,
  hasRollback: (n) => !!state.rollback[n],
  meta: () => ({ gestart: GESTART, selfUpdate: selfJob, checking, lastCheck: state.lastCheck, nextCheck, intervalMin: state.settings.intervalMin, autoWindow: state.settings.autoWindow, notifyUpdates: state.settings.notifyUpdates, persistent }),
};
