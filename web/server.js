// Cockpit 3.0, het dashboard: één login, één menu, meldingen op één plek. De motoren zijn alleen via unix-sockets bereikbaar.
// Geen extra pakketten. Deze container heeft zelf geen rechten op schijven of Docker.
'use strict';
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const net = require('net');
const push = require('./push');

const VERSIE = '3.1.20';
const CFG = {
  poort: +process.env.C3_PORT || 5598,
  data: process.env.C3_DATA || '/data',
  sockets: process.env.C3_SOCKET_DIR || '/run/c3',
  gebruiker: process.env.C3_USER || '',
  wachtwoord: process.env.C3_PASS || '',
  pushHttp: process.env.C3_PUSH_HTTP === '1',                    // alleen voor testen met een nep-pushdienst
  contact: process.env.C3_PUSH_CONTACT || 'mailto:cockpit@example.com',
};
const log = (...a) => console.log(new Date().toISOString().replace('T', ' ').slice(0, 19), ...a);
if (!CFG.gebruiker || !CFG.wachtwoord || /VERANDER|JOUW-/.test(CFG.gebruiker + CFG.wachtwoord)) {
  console.error('Zet in de compose een eigen C3_USER en C3_PASS. Gestopt.'); process.exit(1);
}
fs.mkdirSync(CFG.data, { recursive: true });
fs.mkdirSync(CFG.sockets, { recursive: true });
const PUBLIEK = path.join(__dirname, 'public');

function lees(naam, standaard) { try { return JSON.parse(fs.readFileSync(path.join(CFG.data, naam), 'utf8')); } catch { return standaard; } }
function schrijf(naam, data) {
  try { const doel = path.join(CFG.data, naam); fs.writeFileSync(doel + '.tmp', JSON.stringify(data), { mode: 0o600 }); fs.renameSync(doel + '.tmp', doel); }
  catch (e) { log('Opslaan mislukt:', naam, e.message); }
}

// de onderdelen: adres in de browser -> motor
const DELEN = { gebruik: 'cockpit', schijven: 'schijven', containers: 'docker', local: 'local', gate: 'gate' };
const socketVan = (motor) => path.join(CFG.sockets, motor + '.sock');

/* ---------- alleen thuis ---------- */
function prive(adres) {
  const a = String(adres || '').trim().toLowerCase().replace(/^::ffff:/, '');
  if (net.isIPv4(a)) { const [x, y] = a.split('.').map(Number); return x === 10 || x === 127 || (x === 192 && y === 168) || (x === 172 && y >= 16 && y <= 31) || (x === 169 && y === 254) || (x === 100 && y >= 64 && y <= 127); }
  return net.isIPv6(a) && (a === '::1' || /^f[cd]/.test(a) || /^fe[89ab]/.test(a));
}
function vanBuiten(req) {
  if (!prive(req.socket.remoteAddress)) return true;
  if (req.headers['cf-connecting-ip'] || req.headers['cf-ray']) return true;       // via een Cloudflare-tunnel
  const keten = [req.headers['x-forwarded-for'], req.headers['x-real-ip']].filter(Boolean).join(',').split(',').map((s) => s.trim()).filter(Boolean);
  return !keten.every(prive);
}
const viaHttps = (req) => String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim() === 'https';

/* ---------- inloggen ---------- */
const SESSIE_DUUR = 30 * 86400000;
// de sleutel hangt aan het wachtwoord: een nieuw wachtwoord maakt alle oude sessies ongeldig
const merk = crypto.createHash('sha256').update(CFG.gebruiker + '\n' + CFG.wachtwoord).digest('hex');
const bewaard = lees('sessies.json', {});
const sessies = new Map(Object.entries(bewaard.merk === merk ? bewaard.lijst || {} : {}));
function bewaarSessies() { for (const [k, tot] of sessies) if (tot < Date.now()) sessies.delete(k); schrijf('sessies.json', { merk, lijst: Object.fromEntries(sessies) }); }
function sessieVan(req) {
  const m = /(?:^|;\s*)c3_sessie=([a-f0-9]{64})/.exec(req.headers.cookie || '');
  return m && sessies.get(m[1]) >= Date.now() ? m[1] : null;
}
const gelijk = (a, b) => { const h = (v) => crypto.createHash('sha256').update(String(v)).digest(); return crypto.timingSafeEqual(h(a), h(b)); };
const pogingen = new Map();
// achter een proxy is het laatste adres in X-Forwarded-For het adres dat de proxy zelf zag
const wie = (req) => String(req.headers['x-forwarded-for'] || '').split(',').pop().trim() || req.socket.remoteAddress;
const cookie = (req, waarde, sec) => `c3_sessie=${waarde}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${sec}${viaHttps(req) ? '; Secure' : ''}`;
// wijzigingen alleen vanaf de eigen pagina
function eigenPagina(req) {
  const o = req.headers.origin;
  if (req.headers['sec-fetch-site'] && !['same-origin', 'none'].includes(req.headers['sec-fetch-site'])) return false;
  if (!o) return true;
  try { const h = new URL(o).host; return h === req.headers.host || h === req.headers['x-forwarded-host']; } catch { return false; }
}

/* ---------- http-hulpjes ---------- */
const VEILIG = { 'X-Content-Type-Options': 'nosniff', 'X-Frame-Options': 'DENY', 'Referrer-Policy': 'no-referrer', 'Content-Security-Policy': "frame-ancestors 'none'" };
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.webmanifest': 'application/manifest+json' };
function stuur(res, status, type, buf, extra = {}) { res.writeHead(status, { 'Content-Type': type, 'Content-Length': Buffer.byteLength(buf), ...VEILIG, ...extra }); res.end(buf); }
const json = (res, status, obj) => stuur(res, status, 'application/json; charset=utf-8', JSON.stringify(obj), { 'Cache-Control': 'no-store' });
const naar = (res, doel) => { res.writeHead(302, { Location: doel, 'Cache-Control': 'no-store', ...VEILIG }); res.end(); };
const fout = (status, bericht) => Object.assign(new Error(bericht), { status });
function body(req) {
  return new Promise((ok, mis) => {
    let d = ''; req.on('data', (c) => { d += c; if (d.length > 20000) { mis(fout(413, 'Te groot')); req.destroy(); } });
    req.on('end', () => { try { ok(d ? JSON.parse(d) : {}); } catch { mis(fout(400, 'Ongeldige gegevens')); } });
    req.on('error', mis);
  });
}
function bestand(res, naam) {
  const abs = path.join(PUBLIEK, naam);
  if (!abs.startsWith(PUBLIEK + path.sep)) throw fout(404, 'Niet gevonden');
  let data; try { data = fs.readFileSync(abs); } catch { throw fout(404, 'Niet gevonden'); }
  stuur(res, 200, TYPES[path.extname(abs)] || 'application/octet-stream', data, { 'Cache-Control': /\.(png|svg)$/.test(naam) ? 'public, max-age=3600' : 'no-cache' });
}

/* ---------- doorgeven aan een motor ---------- */
function doorgeven(req, res, motor, pad) {
  const kop = { ...req.headers, host: 'motor' };
  delete kop.cookie; delete kop.connection;                        // de motor heeft de sessie niet nodig
  const uit = http.request({ socketPath: socketVan(motor), method: req.method, path: pad, headers: kop }, (a) => {
    const k = { ...a.headers, ...Object.fromEntries(Object.entries(VEILIG).map(([n, v]) => [n.toLowerCase(), v])) };
    delete k['set-cookie'];
    res.writeHead(a.statusCode, k); res.flushHeaders();
    a.pipe(res); a.on('error', () => res.destroy());
  });
  uit.on('error', (e) => { log('Onderdeel niet bereikbaar:', motor, req.method, pad.split('?')[0], e.code || e.message);
    if (res.headersSent) return res.destroy();
    if (req.method === 'GET' && pad === '/') return bestand(res, 'onbereikbaar.html');
    json(res, 502, { fout: 'Dit onderdeel is even niet bereikbaar.', error: 'Dit onderdeel is even niet bereikbaar.' });
  });
  res.on('close', () => uit.destroy());                             // ook live-verbindingen netjes sluiten
  req.pipe(uit);
}
function vraag(motor, pad, headers = {}) {
  return new Promise((ok) => {
    const r = http.request({ socketPath: socketVan(motor), path: pad, headers }, (a) => {
      let d = ''; a.setEncoding('utf8'); a.on('data', (c) => { d += c; });
      a.on('end', () => { try { ok(a.statusCode === 200 ? JSON.parse(d) : null); } catch { ok(null); } });
      a.on('error', () => ok(null));
    });
    r.setTimeout(4000, () => r.destroy()); r.on('error', () => ok(null)); r.end();
  });
}

/* ---------- startscherm: samengevat uit de motoren ---------- */
// een app valt op bij langdurig veel processor (deel van de hele processor) of veel geheugen
const VEEL = { cpu: 50, cpuSeconden: 30, ram: 25 };
const druk = new Map(); // app -> { sinds, laatst }
function veelVerbruik(apps, ramTotaal) {
  const nu = Date.now(), uit = [];
  for (const a of apps) {
    if (a.cpu >= VEEL.cpu) {
      let x = druk.get(a.naam);
      if (!x || nu - x.laatst > 20000) x = { sinds: nu };
      x.laatst = nu; druk.set(a.naam, x);
      if (nu - x.sinds >= VEEL.cpuSeconden * 1000) uit.push(`${a.naam} gebruikt veel CPU (${Math.round(a.cpu)}%)`);
    } else druk.delete(a.naam);
    const deel = ramTotaal ? 100 * a.ram / ramTotaal : 0;
    if (deel >= VEEL.ram) uit.push(`${a.naam} gebruikt veel geheugen (${Math.round(deel)}%)`);
  }
  return uit;
}
// Lokaal kijkt per container in Docker; voor het startscherm hoeft dat niet elke paar seconden
let lokaalBewaard = { tijd: 0, data: null };
async function lokaal() {
  if (Date.now() - lokaalBewaard.tijd > 30000) lokaalBewaard = { tijd: Date.now(), data: await vraag('local', '/api/services') };
  const l = lokaalBewaard.data;
  if (!l) { lokaalBewaard.tijd = 0; return null; }
  const diensten = (l.services || []).filter((x) => !x.hidden).map((x) => ({ naam: x.name, poort: (l.overrides || {})[x.name] || (x.ports || [])[0] || null }));
  return { ip: l.ip || '', diensten: diensten.filter((x) => x.poort), links: (l.links || []).map((x) => ({ naam: x.name, url: x.url, logo: x.logo })), logos: l.logos || [], logoMap: l.logoMap || {} };
}
const top = (apps, waarde) => apps.map((a) => ({ naam: a.naam, waarde: waarde(a) })).filter((a) => a.waarde > 0).sort((a, b) => b.waarde - a.waarde).slice(0, 4);

async function overzicht() {
  const [m, s, d, poort, links] = await Promise.all([vraag('cockpit', '/api/nu'), vraag('schijven', '/api/status'), vraag('docker', '/api/containers?stil=1'), vraag('gate', '/api/overview'), lokaal()]);
  const aandacht = [];
  const let_ = (niveau, tekst, url) => aandacht.push({ niveau, tekst, url });
  if (!m) let_('fout', 'Metingen zijn niet bereikbaar', '/gebruik/');
  if (!s) let_('fout', 'Schijfcontrole is niet bereikbaar', '/schijven/');
  if (!d) let_('fout', 'Containerbeheer is niet bereikbaar', '/containers/');
  const uit = { versie: VERSIE, aandacht, systeem: null, gebruik: null, schijven: null, containers: null, apps: null, toegang: null, lokaal: links };
  if (m) {
    const c = m.cpu || {}, r = m.ram || {}, g = m.gpu || {}, n = m.net || {};
    uit.systeem = { host: (m.systeem || {}).host || null, uptime: (m.systeem || {}).uptime ?? null };
    const io = m.schijven || {};
    uit.gebruik = { cpu: c.totaal ?? null, temp: c.temp ?? null, load: (c.load || [])[0] ?? null, ram: r.pct ?? null, ramGebruikt: r.gebruikt ?? null, ramTotaal: r.totaal ?? null,
      gpu: g.pct ?? null, gpuTemp: g.temp ?? null, in: n.in ?? null, uit: n.uit ?? null, linksnelheid: (n.nic || {}).snelheid ?? null, lezen: io.lezen ?? null, schrijven: io.schrijven ?? null };
    const apps = (m.apps || []).filter((a) => a.staat === 'running');
    uit.apps = { cpu: top(apps, (a) => a.cpu || 0), ram: top(apps, (a) => a.ram || 0), net: top(apps, (a) => (a.in || 0) + (a.uit || 0)), schijf: top(apps, (a) => (a.lezen || 0) + (a.schrijven || 0)) };
    for (const t of veelVerbruik(apps, r.totaal)) let_('let', t, '/gebruik/');
    if (c.temp >= 90) let_('fout', `Processor te heet (${Math.round(c.temp)} °C)`, '/gebruik/');
    if (c.totaal >= 95) let_('let', `Processor zwaar belast (${Math.round(c.totaal)}%)`, '/gebruik/');
    if (r.pct >= 95) let_('let', `Geheugen bijna vol (${Math.round(r.pct)}%)`, '/gebruik/');
  }
  if (s) {
    uit.schijven = s.schijven.map((x) => {
      const maten = (x.partities || []).filter((p) => p.totaal);
      const totaal = maten.reduce((a, p) => a + p.totaal, 0), vrij = maten.reduce((a, p) => a + p.vrij, 0);
      return { id: x.id, naam: x.naam, totaal: totaal || null, vrij: totaal ? vrij : null, temp: x.temp ?? null, slaapt: !!x.slaapt, smart: (x.extra || {}).smart || null, bezet: totaal ? Math.round(100 * (totaal - vrij) / totaal) : null };
    });
    for (const x of uit.schijven) {
      if (x.smart === 'FAILED' && !(s.meldingen || []).some((m) => m.schijf === x.id && /gefaald/i.test(m.tekst))) let_('fout', `${x.naam}: S.M.A.R.T. gefaald`, '/schijven/#/schijf/' + x.id);
      if (x.bezet >= 95) let_('let', `${x.naam} is bijna vol (${x.bezet}%)`, '/schijven/#/schijf/' + x.id);
    }
    for (const x of (s.meldingen || []).slice(0, 5)) let_(x.niveau === 'fout' ? 'fout' : 'let', `${x.naam}: ${x.tekst}`, '/schijven/#/schijf/' + x.schijf);
  }
  if (d) {
    const l = d.containers;
    const ongezond = l.filter((c) => c.state === 'running' && /\(unhealthy\)/.test(c.status || ''));
    const herstart = l.filter((c) => c.state === 'restarting');
    const metFout = l.filter((c) => c.state !== 'running' && c.state !== 'restarting' && /^Exited \((?!0\)|137\)|143\))\d+\)/.test(c.status || ''));
    const updates = l.filter((c) => c.update && c.update.status === 'update');
    uit.containers = { totaal: l.length, actief: l.filter((c) => c.state === 'running').length, updates: updates.length, bijwerken: updates.map((c) => c.name).sort(), gecontroleerd: (d.meta || {}).lastCheck || null,
      problemen: ongezond.length + herstart.length + metFout.length };
    for (const c of ongezond) let_('fout', `${c.name} is niet gezond`, '/containers/');
    for (const c of herstart) let_('fout', `${c.name} herstart steeds`, '/containers/');
    for (const c of metFout) let_('let', `${c.name} is gestopt met een fout`, '/containers/');
    if (updates.length) let_('info', `${updates.length} ${updates.length === 1 ? 'update' : 'updates'} beschikbaar`, '/containers/');
  }
  // Gate telt alleen mee als het is ingesteld; zolang het nog uitleest zegt het dashboard niets
  if (poort && !poort.demo && !(poort.missing || []).length) {
    for (const a of (poort.attention || []).slice(0, 5)) let_(a.level === 'bad' ? 'fout' : 'let', `${a.title}: ${a.text}`, '/gate/');
  }
  if (poort && !(poort.missing || []).length) {
    const dienst = poort.services || [], cert = (poort.certificates || []).filter((c) => c.in_use && c.days != null).map((c) => c.days);
    uit.toegang = { demo: !!poort.demo, extern: dienst.filter((x) => x.where === 'outside').length, intern: dienst.filter((x) => x.where !== 'outside').length,
      tunnels: (poort.tunnels || []).map((t) => ({ naam: t.name, ok: t.state === 'ok', tekst: t.label })), certificaat: cert.length ? Math.min(...cert) : null,
      meldingen: (poort.attention || []).length, inlog: (poort.logins || []).slice(0, 6).map((x) => ({ tijd: x.time, wie: x.email, waar: x.app, ok: !!x.allowed })) };
  }
  const rang = { fout: 0, let: 1, info: 2 };
  aandacht.sort((a, b) => rang[a.niveau] - rang[b.niveau]);
  return uit;
}

/* ---------- geschiedenis van de meldingen: de laatste 200, ook als geen apparaat is aangemeld ---------- */
const MAX_MELDINGEN = 200;
const geschiedenis = { volgende: 1, gezien: 0, lijst: [], ...lees('meldingen.json', {}) };
function onthoud(m) {
  geschiedenis.lijst.unshift({ id: geschiedenis.volgende++, tijd: Date.now(), ...m });
  geschiedenis.lijst.length = Math.min(geschiedenis.lijst.length, MAX_MELDINGEN);
  schrijf('meldingen.json', geschiedenis);
}
const ongelezen = () => geschiedenis.lijst.filter((m) => m.id > geschiedenis.gezien).length;

/* ---------- meldingen (web push), voor alle onderdelen samen ---------- */
const vapid = push.laadSleutels(path.join(CFG.data, 'vapid.json'));
let abonnementen = lees('push-abonnementen.json', []);
async function stuurAllen(bericht, alleen, urgentie) {
  const dood = [], uit = { gelukt: 0, mislukt: 0 };
  await Promise.all(abonnementen.filter((a) => !alleen || a.endpoint === alleen).map(async (a) => {
    try {
      const r = await push.verstuur(a, bericht, vapid, CFG.contact, { toestaanHttp: CFG.pushHttp, urgentie });
      if (r.status === 404 || r.status === 410) dood.push(a.endpoint);
      if (r.status >= 400) { uit.mislukt++; log('Melding geweigerd door de pushdienst:', r.status); } else uit.gelukt++;
    } catch (e) { uit.mislukt++; log('Melding versturen mislukt:', e.message); }
  }));
  if (dood.length) { abonnementen = abonnementen.filter((a) => !dood.includes(a.endpoint)); schrijf('push-abonnementen.json', abonnementen); }
  return uit;
}
// binnenkomende meldingen van de motoren: alleen via de socket, niet via het netwerk
const meldServer = http.createServer(async (req, res) => {
  try {
    if (req.method !== 'POST' || req.url !== '/melding') throw fout(404, 'Onbekend');
    const b = await body(req);
    const kort = (v, n) => String(v || '').slice(0, n);
    const url = /^\/(gebruik|schijven|containers|local|gate)\//.test(b.url || '') ? kort(b.url, 200) : '/';
    log('Melding:', kort(b.titel, 100), '-', kort(b.tekst, 300));
    const bericht = { titel: kort(b.titel, 100) || 'Cockpit', tekst: kort(b.tekst, 500), url };
    onthoud(bericht);
    stuurAllen({ ...bericht, tag: kort(b.tag, 100) || 'cockpit' }, null, b.urgent ? 'high' : 'normal').catch((e) => log('Melding mislukt:', e.message));
    json(res, 200, { ok: true });
  } catch (e) { json(res, e.status || 500, { fout: e.message }); }
});
const meldPad = path.join(CFG.sockets, 'meldingen.sock');
try { fs.unlinkSync(meldPad); } catch { /* bestond nog niet */ }
meldServer.listen(meldPad, () => { try { fs.chmodSync(meldPad, 0o600); } catch { /* niet erg */ } });

/* ---------- server ---------- */
const OPEN = new Set(['/login.html', '/schil.css', '/schil.js', '/sw.js', '/icon.svg', '/icon-192.png', '/icon-512.png', '/apple-touch-icon.png', '/manifest.webmanifest']);
let laatsteTest = 0;
const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, 'http://x'), p = url.pathname;
    if (p === '/gezond') return stuur(res, 200, 'text/plain', 'ok');
    if (vanBuiten(req)) return stuur(res, 403, 'text/plain; charset=utf-8', 'Cockpit is alleen thuis bereikbaar.');
    if (req.method !== 'GET' && req.method !== 'HEAD' && !eigenPagina(req)) throw fout(403, 'Verzoek geweigerd');

    if (p === '/api/login' && req.method === 'POST') {
      const ip = wie(req);
      let pg = pogingen.get(ip) || { n: 0, tot: 0 };
      if (pg.tot > Date.now()) throw fout(429, 'Te veel pogingen. Probeer het over 10 minuten opnieuw.');
      const b = await body(req);
      const g = gelijk(b.gebruiker || '', CFG.gebruiker), w = gelijk(b.wachtwoord || '', CFG.wachtwoord);
      if (!(g && w)) {
        pg = pogingen.get(ip) || pg; pg.n++; if (pg.n >= 8) { pg.tot = Date.now() + 600000; pg.n = 0; }
        if (pogingen.size > 500) pogingen.clear();
        pogingen.set(ip, pg); log('Mislukte inlogpoging vanaf', ip);
        await new Promise((ok) => setTimeout(ok, 500));
        throw fout(401, 'Gebruikersnaam of wachtwoord klopt niet');
      }
      pogingen.delete(ip);
      const t = crypto.randomBytes(32).toString('hex');
      sessies.set(t, Date.now() + SESSIE_DUUR); bewaarSessies();
      res.setHeader('Set-Cookie', cookie(req, t, SESSIE_DUUR / 1000));
      return json(res, 200, { ok: true });
    }
    if (p === '/api/versie') return json(res, 200, { versie: VERSIE });
    if (req.method === 'GET' && OPEN.has(p)) return bestand(res, p.slice(1));

    const sessie = sessieVan(req);
    if (!sessie) {
      if (req.method === 'GET' && !p.includes('/api/') && String(req.headers.accept || '').includes('text/html')) return naar(res, '/login.html?naar=' + encodeURIComponent(p));
      throw fout(401, 'Niet ingelogd');
    }
    if (p === '/api/uitloggen' && req.method === 'POST') { sessies.delete(sessie); bewaarSessies(); res.setHeader('Set-Cookie', cookie(req, '', 0)); return json(res, 200, { ok: true }); }
    if (p === '/api/overzicht') return json(res, 200, await overzicht());
    if (p === '/api/meldingen' && req.method === 'GET') return json(res, 200, { meldingen: geschiedenis.lijst, gezien: geschiedenis.gezien, maximum: MAX_MELDINGEN });
    if (p === '/api/meldingen/nieuw' && req.method === 'GET') return json(res, 200, { aantal: ongelezen() });
    if (p === '/api/meldingen/gezien' && req.method === 'POST') {
      const tot = Number((await body(req)).tot);
      if (!Number.isInteger(tot) || tot < 0) throw fout(400, 'Ongeldige gegevens');
      geschiedenis.gezien = Math.max(geschiedenis.gezien, Math.min(tot, geschiedenis.volgende - 1)); schrijf('meldingen.json', geschiedenis);
      return json(res, 200, { ok: true });
    }
    if (p === '/api/meldingen/wissen' && req.method === 'POST') {
      geschiedenis.lijst = []; geschiedenis.gezien = geschiedenis.volgende - 1; schrijf('meldingen.json', geschiedenis);
      return json(res, 200, { ok: true });
    }
    if (p === '/api/push' && req.method === 'GET') return json(res, 200, { publiek: vapid.publiek, abonnees: abonnementen.length });
    if (p === '/api/push/aan' && req.method === 'POST') {
      const a = (await body(req)).abonnement || {}, k = a.keys || {};
      const geldig = typeof a.endpoint === 'string' && a.endpoint.length < 1000 && (a.endpoint.startsWith('https://') || (CFG.pushHttp && a.endpoint.startsWith('http://')))
        && typeof k.p256dh === 'string' && k.p256dh.length < 200 && typeof k.auth === 'string' && k.auth.length < 100;
      if (!geldig) throw fout(400, 'Ongeldig abonnement');
      abonnementen = abonnementen.filter((x) => x.endpoint !== a.endpoint).concat({ endpoint: a.endpoint, keys: { p256dh: k.p256dh, auth: k.auth }, sinds: Date.now() }).slice(-20);
      schrijf('push-abonnementen.json', abonnementen);
      return json(res, 200, { ok: true, abonnees: abonnementen.length });
    }
    if (p === '/api/push/uit' && req.method === 'POST') {
      const e = (await body(req)).endpoint;
      abonnementen = abonnementen.filter((x) => x.endpoint !== e); schrijf('push-abonnementen.json', abonnementen);
      return json(res, 200, { ok: true, abonnees: abonnementen.length });
    }
    if (p === '/api/push/test' && req.method === 'POST') {
      if (Date.now() - laatsteTest < 5000) throw fout(429, 'Even wachten voor een volgende testmelding');
      const e = (await body(req)).endpoint;
      if (!abonnementen.some((x) => x.endpoint === e)) throw fout(404, 'Dit apparaat is niet aangemeld');
      laatsteTest = Date.now();
      const r = await stuurAllen({ titel: 'Cockpit', tekst: 'Testmelding: meldingen werken op dit apparaat.', tag: 'test', url: '/' }, e);
      if (!r.gelukt) throw fout(502, 'Versturen is niet gelukt');
      return json(res, 200, { ok: true });
    }

    const m = /^\/(gebruik|schijven|containers|local|gate)(\/.*)?$/.exec(p);
    if (m) {
      if (!m[2]) return naar(res, `/${m[1]}/`);
      return doorgeven(req, res, DELEN[m[1]], m[2] + url.search);
    }
    if (req.method !== 'GET') throw fout(404, 'Onbekend verzoek');
    if (p === '/') return bestand(res, 'index.html');
    if (p === '/instellingen') return bestand(res, 'instellingen.html');
    if (p === '/meldingen') return bestand(res, 'meldingen.html');
    return bestand(res, p.slice(1));
  } catch (e) {
    if (!res.headersSent) json(res, e.status || 500, { fout: e.status ? e.message : 'Er ging iets mis op de server.', error: e.status ? e.message : 'Er ging iets mis op de server.' });
    if (!e.status) log('Onverwachte fout:', e.stack || e.message);
  }
});
server.listen(CFG.poort, () => log(`Cockpit ${VERSIE} draait op poort ${CFG.poort}`));
for (const s of ['SIGTERM', 'SIGINT']) process.on(s, () => process.exit(0));
