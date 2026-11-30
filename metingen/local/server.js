const http = require('http');
const fs = require('fs');
const path = require('path');
const motor = require('../../gemeen/motor');   // in Cockpit: alleen via een socket, inloggen doet het dashboard

const PORT = process.env.PORT || 8088;
const DATA = process.env.DATA_DIR || '/data';
const SOCK = process.env.DOCKER_SOCKET || '/var/run/docker.sock';
const CFG = path.join(DATA, 'config.json');
const MY_NAME = process.env.SELF_NAME || 'local';

function load() {
  try { return Object.assign({ ip: '', manual: [], hidden: [], overrides: {}, logoMap: {}, order: [], links: [] }, JSON.parse(fs.readFileSync(CFG, 'utf8'))); }
  catch { return { ip: '', manual: [], hidden: [], overrides: {}, logoMap: {}, order: [], links: [] }; }
}
function save(c) {
  fs.mkdirSync(DATA, { recursive: true });
  fs.writeFileSync(CFG, JSON.stringify(c, null, 2));
}

function dockerGet(p) {
  return new Promise((resolve) => {
    const req = http.request({ socketPath: SOCK, path: p, method: 'GET' }, (r) => {
      let b = '';
      r.on('data', (d) => (b += d));
      r.on('end', () => {
        try { resolve({ ok: r.statusCode < 300, data: JSON.parse(b) }); } catch { resolve({ ok: false, data: null }); }
      });
    });
    req.on('error', () => resolve({ ok: false, data: null }));
    req.setTimeout(3000, () => req.destroy());
    req.end();
  });
}

async function services() {
  const cfg = load();
  const d = await dockerGet('/containers/json');
  const out = [];
  if (d.ok) {
    await Promise.all(d.data.map(async (c) => {
      const name = (c.Names && c.Names[0] ? c.Names[0] : c.Id.slice(0, 12)).replace(/^\//, '');
      let ports = [...new Set((c.Ports || []).filter((p) => p.PublicPort && p.Type === 'tcp').map((p) => p.PublicPort))].sort((a, b) => a - b);
      let note = '';
      if (!ports.length) {
        const i = await dockerGet('/containers/' + c.Id + '/json');
        if (i.ok) {
          const exposed = Object.keys((i.data.Config && i.data.Config.ExposedPorts) || {})
            .filter((k) => k.endsWith('/tcp')).map((k) => parseInt(k, 10)).sort((a, b) => a - b);
          const mode = (i.data.HostConfig && i.data.HostConfig.NetworkMode) || '';
          if (mode === 'host') {
            if (exposed.length) { ports = exposed; note = 'host-netwerk, poort uit image'; }
            else note = 'host-netwerk, poort onbekend';
          } else if (exposed.length) note = 'niet gepubliceerd (intern ' + exposed.join(', ') + ')';
          else note = 'geen poort gepubliceerd';
        } else note = 'geen poort gepubliceerd';
      }
      const stack = (c.Labels && c.Labels['com.docker.compose.project']) || '';
      out.push({ name, ports, note, stack, source: 'docker', hidden: cfg.hidden.includes(name) });
    }));
  }
  for (const m of cfg.manual) {
    out.push({ name: m.name, ports: m.port ? [Number(m.port)] : [], note: '', source: 'manual', hidden: false });
  }
  const pos = new Map((cfg.order || []).map((n, i) => [n, i]));
  out.sort((a, b) => (pos.has(a.name) && pos.has(b.name) ? pos.get(a.name) - pos.get(b.name) : pos.has(a.name) ? -1 : pos.has(b.name) ? 1 : a.name.localeCompare(b.name, 'nl', { sensitivity: 'base' })));
  return { ip: cfg.ip, order: cfg.order || [], links: cfg.links || [], dockerOk: d.ok, manual: cfg.manual, hidden: cfg.hidden, overrides: cfg.overrides, logoMap: cfg.logoMap, logos: logoList(), services: out };
}


// ---- logo's: eerst ingebakken (public/logo), dan gecachet (DATA/logos), anders van LOGO_BASE (optioneel, eigen webadres)
const LOGO_BASE = process.env.LOGO_BASE || '';
const LOGOS = ['adguard.png', 'cloudflare.webp', 'cockpit.png', 'disks.png', 'dock.png', 'dockhand1.png', 'duif.png', 'faster.png', 'fileduo.png', 'files.png', 'homebridge.png', 'jellyfin.webp', 'local.png', 'medit.png', 'mypad.png', 'npm.png', 'peek.png', 'postduif.png', 'rcloneweb.png', 'sabnzbd.png', 'scrypted.png', 'Snatch.png', 'transmission.png', 'watch.png'];
const BAKED = path.join(__dirname, 'public', 'logo');
const CACHED = path.join(DATA, 'logos');
const IMG = /^[\w.\-]+\.(png|webp|jpe?g|svg|gif)$/i;
function listDir(d) { try { return fs.readdirSync(d).filter((f) => IMG.test(f)); } catch { return []; } }
function logoList() { return [...new Set([...LOGOS, ...listDir(BAKED), ...listDir(CACHED)])].sort((a, b) => a.localeCompare(b, 'en', { sensitivity: 'base' })); }
async function fetchLogos() {
  if (!LOGO_BASE) return;
  let got = 0;
  for (const f of LOGOS) {
    if (fs.existsSync(path.join(BAKED, f)) || fs.existsSync(path.join(CACHED, f))) continue;
    try {
      const r = await fetch(LOGO_BASE + encodeURIComponent(f), { signal: AbortSignal.timeout(8000) });
      if (!r.ok) continue;
      const buf = Buffer.from(await r.arrayBuffer());
      if (!buf.length || buf.length > 2e6) continue;
      fs.mkdirSync(CACHED, { recursive: true });
      fs.writeFileSync(path.join(CACHED, f), buf);
      got++;
    } catch { /* offline of niet bereikbaar: geen probleem, we verwijzen dan door */ }
  }
  if (got) console.log(`${got} logo's opgehaald naar ${CACHED}`);
}

const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon', '.webmanifest': 'application/manifest+json', '.webp': 'image/webp', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif' };

// ---- pincode: scrypt-hash in config, stateloze sessiecookie (HMAC), rem op foute pogingen
const crypto = require('crypto');
const hashPin = (pin, salt) => crypto.scryptSync(pin, salt, 32).toString('hex');
// PIN uit de compose (env PIN) gaat voor op een in de UI ingestelde pincode
const ENV_PIN = /^\d{4,8}$/.test(process.env.PIN || '') ? process.env.PIN : '';
if (process.env.PIN && !ENV_PIN) console.log('PIN genegeerd: gebruik 4 tot 8 cijfers');
const ENV_PIN_REC = ENV_PIN ? (() => { const salt = crypto.randomBytes(16).toString('hex'); return { salt, hash: hashPin(ENV_PIN, salt), len: ENV_PIN.length }; })() : null;
const getPin = () => motor.SOCKET ? null : ENV_PIN_REC || load().pin;
function secret() {
  const c = load();
  if (!c.secret) { c.secret = crypto.randomBytes(32).toString('hex'); save(c); }
  return c.secret;
}
function makeToken() {
  const exp = Date.now() + 30 * 864e5;
  return exp + '.' + crypto.createHmac('sha256', secret()).update(String(exp)).digest('hex');
}
function authed(req) {
  if (!getPin()) return true;
  const m = /(?:^|;\s*)local_s=([^;]+)/.exec(req.headers.cookie || '');
  if (!m) return false;
  const [exp, sig] = m[1].split('.');
  if (!exp || !sig || Number(exp) < Date.now()) return false;
  const good = crypto.createHmac('sha256', secret()).update(exp).digest('hex');
  return sig.length === good.length && crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(good));
}
function pinOk(pin) {
  const p = getPin();
  if (!p) return true;
  const h = Buffer.from(hashPin(String(pin || ''), p.salt), 'hex');
  return crypto.timingSafeEqual(h, Buffer.from(p.hash, 'hex'));
}
let fails = 0, lockUntil = 0;
function readJson(req, cb) {
  let b = '';
  req.on('data', (d) => { b += d; if (b.length > 1e5) req.destroy(); });
  req.on('end', () => { try { cb(JSON.parse(b || '{}')); } catch { cb(null); } });
}
function sendJson(res, code, obj) { res.statusCode = code; res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify(obj)); }
const cookie = (v, age) => `local_s=${v}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${age}`;

const server = http.createServer(async (req, res) => {
  const url = req.url.split('?')[0];
  if (url === '/api/auth' && req.method === 'GET') {
    const p = getPin();
    return sendJson(res, 200, { pin: !!p, len: p ? p.len : 0, fixed: !!ENV_PIN, authed: authed(req) });
  }
  if (url === '/api/login' && req.method === 'POST') {
    return readJson(req, (j) => {
      const wait = Math.ceil((lockUntil - Date.now()) / 1000);
      if (wait > 0) return sendJson(res, 429, { ok: false, wait });
      if (j && pinOk(j.pin)) {
        fails = 0;
        res.setHeader('Set-Cookie', cookie(makeToken(), 30 * 86400));
        return sendJson(res, 200, { ok: true });
      }
      fails++;
      if (fails >= 5) { lockUntil = Date.now() + 30000; fails = 0; }
      sendJson(res, 401, { ok: false });
    });
  }
  if (url === '/api/logout' && req.method === 'POST') {
    res.setHeader('Set-Cookie', cookie('', 0));
    return sendJson(res, 200, { ok: true });
  }
  if (url === '/api/pin' && req.method === 'POST') {
    if (!authed(req)) return sendJson(res, 401, { ok: false });
    if (ENV_PIN) return sendJson(res, 403, { ok: false, error: 'pincode staat vast in de compose (PIN)' });
    return readJson(req, (j) => {
      if (!j) return sendJson(res, 400, { ok: false });
      const c = load();
      if (c.pin && !pinOk(j.current)) return sendJson(res, 403, { ok: false, error: 'huidige pincode klopt niet' });
      const np = String(j.pin || '');
      if (np === '') { delete c.pin; save(c); res.setHeader('Set-Cookie', cookie('', 0)); return sendJson(res, 200, { ok: true, pin: false }); }
      if (!/^\d{4,8}$/.test(np)) return sendJson(res, 400, { ok: false, error: '4 tot 8 cijfers' });
      const salt = crypto.randomBytes(16).toString('hex');
      c.pin = { salt, hash: hashPin(np, salt), len: np.length };
      save(c);
      res.setHeader('Set-Cookie', cookie(makeToken(), 30 * 86400));
      sendJson(res, 200, { ok: true, pin: true, len: np.length });
    });
  }
  if (url.startsWith('/api/') && !authed(req)) return sendJson(res, 401, { ok: false, locked: true });
  if (url === '/api/logo' && req.method === 'POST') {
    return readJson(req, (j) => {
      const m = j && /^data:image\/png;base64,([A-Za-z0-9+/=]+)$/.exec(String(j.data || ''));
      const slug = String((j && j.name) || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40);
      if (!m || !slug) return sendJson(res, 400, { ok: false, error: 'ongeldig logo' });
      const buf = Buffer.from(m[1], 'base64');
      if (buf.length > 400000 || buf.slice(0, 4).toString('hex') !== '89504e47') return sendJson(res, 400, { ok: false, error: 'alleen png tot 400 KB' });
      fs.mkdirSync(CACHED, { recursive: true });
      const file = 'up-' + slug + '.png';
      fs.writeFileSync(path.join(CACHED, file), buf);
      sendJson(res, 200, { ok: true, file });
    });
  }
  if (url === '/api/services' && req.method === 'GET') {
    res.setHeader('Content-Type', 'application/json');
    return res.end(JSON.stringify(await services()));
  }
  if (url === '/api/config' && req.method === 'POST') {
    let b = '';
    req.on('data', (d) => { b += d; if (b.length > 1e6) req.destroy(); });
    req.on('end', () => {
      try {
        const j = JSON.parse(b);
        const old = load();
        const cfg = {
          pin: old.pin, secret: old.secret,
          links: Array.isArray(j.links)
            ? j.links.map((l) => ({ name: String(l.name || '').trim().slice(0, 80), url: String(l.url || '').trim().slice(0, 500), logo: /^(none|[\w.\-]+\.(png|webp|jpe?g|svg|gif))$/i.test(String(l.logo || '')) ? String(l.logo) : '' }))
              .filter((l) => l.name && /^https?:\/\/[^\s]+$/i.test(l.url)).slice(0, 200)
            : old.links || [],
          order: Array.isArray(j.order) ? [...new Set(j.order.map(String))].slice(0, 500) : old.order || [],
          ip: String(j.ip || '').trim(),
          manual: (Array.isArray(j.manual) ? j.manual : [])
            .map((m) => ({ name: String(m.name || '').trim(), port: m.port ? Number(m.port) : '' }))
            .filter((m) => m.name),
          hidden: Array.isArray(j.hidden) ? j.hidden.map(String) : [],
          logoMap: Object.fromEntries(Object.entries(j.logoMap || {}).filter(([k, v]) => v === 'none' || /^[\w.\-]+\.(png|webp|jpe?g|svg|gif)$/i.test(String(v))).map(([k, v]) => [String(k), String(v)])),
          overrides: Object.fromEntries(Object.entries(j.overrides || {}).filter(([k, v]) => Number(v) > 0 && Number(v) < 65536).map(([k, v]) => [String(k), Number(v)])),
        };
        save(cfg);
        res.setHeader('Content-Type', 'application/json');
        res.end('{"ok":true}');
      } catch {
        res.statusCode = 400;
        res.end('{"ok":false}');
      }
    });
    return;
  }
  if (url.startsWith('/logo/')) {
    const name = decodeURIComponent(url.slice(6));
    if (!IMG.test(name) || !logoList().includes(name)) { res.statusCode = 404; return res.end(); }
    for (const d of [BAKED, CACHED]) {
      const fp = path.join(d, name);
      if (fs.existsSync(fp)) {
        res.setHeader('Content-Type', MIME[path.extname(name).toLowerCase()] || 'application/octet-stream');
        res.setHeader('Cache-Control', 'public, max-age=86400');
        return res.end(fs.readFileSync(fp));
      }
    }
    if (!LOGO_BASE) { res.statusCode = 404; return res.end('Niet gevonden'); }
    res.statusCode = 302; res.setHeader('Location', LOGO_BASE + encodeURIComponent(name)); return res.end();
  }
  const file = url === '/' ? '/index.html' : url;
  const full = path.join(__dirname, 'public', path.normalize(file).replace(/^(\.\.[/\\])+/, ''));
  if (!full.startsWith(path.join(__dirname, 'public'))) { res.statusCode = 403; return res.end(); }
  fs.readFile(full, (e, data) => {
    if (e) { res.statusCode = 404; return res.end('Niet gevonden'); }
    res.setHeader('Content-Type', MIME[path.extname(full)] || 'application/octet-stream');
    res.end(data);
  });
});
motor.luister(server, PORT, () => { console.log(`${MY_NAME} gestart`); fetchLogos(); });
for (const s of ['SIGTERM', 'SIGINT']) process.on(s, () => process.exit(0));
