// Cockpit: live statistieken van de thuisserver (CPU, RAM, GPU, netwerk, schijven en apps) met een korte geschiedenis.
// Geen extra Node-pakketten: alleen Node zelf. De gegevens komen uit /proc en /sys van de host.
'use strict';
const http = require('http');
const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const crypto = require('crypto');
const zlib = require('zlib');
const push = require('./push');
const { execFile } = require('child_process');

const VERSIE = '3.6.0';
const motor = require('../../gemeen/motor');
const CFG = {
  poort: +process.env.COCKPIT_PORT || 5597,
  data: process.env.COCKPIT_DATA || '/data',
  gebruiker: process.env.COCKPIT_USER || '',
  wachtwoord: process.env.COCKPIT_PASS || '',
  proc: process.env.COCKPIT_PROC || '/proc',
  sys: process.env.COCKPIT_SYS || '/sys',
  docker: process.env.COCKPIT_DOCKER || '/var/run/docker.sock',
  smartctl: process.env.COCKPIT_SMARTCTL || 'smartctl',
  mappen: (process.env.COCKPIT_MAPPEN || '/media,/DATA').split(',').map(s => s.trim()).filter(Boolean),   // mappen waarin naar schijven wordt gezocht
  mountinfo: process.env.COCKPIT_MOUNTINFO || '/proc/self/mountinfo',
  demo: process.env.COCKPIT_DEMO === '1',          // alleen voor testen en screenshots: verzonnen waarden
};
if (!motor.SOCKET && (!CFG.gebruiker || !CFG.wachtwoord)) { console.error('COCKPIT_USER en COCKPIT_PASS moeten in de compose staan. Gestopt.'); process.exit(1); }
const PUBLIEK = path.join(__dirname, 'public');
const log = (...a) => console.log(new Date().toISOString().replace('T', ' ').slice(0, 19), ...a);
fs.mkdirSync(CFG.data, { recursive: true });

const METING_MS = 2000;           // hoe vaak er gemeten wordt
const GESCH_MS = 10000;           // één punt in de geschiedenis per 10 seconden
const GESCH_MAX = 360;            // 360 punten = 1 uur
const KORT_MAX = 150;             // 150 metingen van 2 seconden = 5 minuten (voor de live grafieken)
const DAG_MS = 60000;             // één punt in de 24-uursgeschiedenis per minuut (gemiddelde en hoogste waarde)
const DAG_MAX = 1440;             // 1440 minuten = 24 uur
const DAG_UIT_MS = 180000;        // naar de browser: de 24 uur in stappen van 3 minuten (480 punten)
const rond = (x, n = 1) => x == null || !Number.isFinite(+x) ? null : Math.round(x * 10 ** n) / 10 ** n;

/* ---------- opslag ---------- */
function lees(naam, standaard) { try { return JSON.parse(fs.readFileSync(path.join(CFG.data, naam), 'utf8')); } catch { return standaard; } }
function schrijfSync(naam, data) {
  try { const doel = path.join(CFG.data, naam); fs.writeFileSync(doel + '.tmp', JSON.stringify(data)); fs.renameSync(doel + '.tmp', doel); }
  catch (e) { log('Opslaan mislukt:', naam, e.message); }
}

/* ---------- inloggen ---------- */
let sessies = new Map(Object.entries(lees('sessies.json', {})));
const SESSIE_DUUR = 30 * 86400000;
const pogingen = new Map();
const gelijk = (a, b) => { const x = Buffer.from(String(a)), y = Buffer.from(String(b)); return x.length === y.length && crypto.timingSafeEqual(x, y); };
function sessieVan(req) {
  const m = /(?:^|;\s*)cockpit_sessie=([a-f0-9]{64})/.exec(req.headers.cookie || '');
  if (!m) return null;
  const s = sessies.get(m[1]);
  return s && s.tot >= Date.now() ? m[1] : null;
}
function bewaarSessies() { for (const [k, s] of sessies) if (s.tot < Date.now()) sessies.delete(k); schrijfSync('sessies.json', Object.fromEntries(sessies)); }

/* ---------- hulpjes om bestanden te lezen ---------- */
const leesTekst = p => { try { return fs.readFileSync(p, 'utf8'); } catch { return null; } };
const leesGetal = p => { const t = leesTekst(p); const n = t == null ? NaN : parseFloat(t); return Number.isFinite(n) ? n : null; };
const lijst = p => { try { return fs.readdirSync(p); } catch { return []; } };

/* ---------- CPU: totaal, verdeling (gebruiker, systeem, wachten op schijf) en per kern ---------- */
let vorigeCpu = null;
function leesCpuTellers() {
  const t = leesTekst(path.join(CFG.proc, 'stat')); if (!t) return null;
  const regels = {};
  for (const regel of t.split('\n')) {
    const m = /^(cpu\d*)\s+(.*)$/.exec(regel); if (!m) continue;
    const v = m[2].trim().split(/\s+/).map(Number);
    regels[m[1]] = { idle: (v[3] || 0) + (v[4] || 0), totaal: v.slice(0, 8).reduce((a, b) => a + b, 0),   // idle + iowait
      gebruiker: (v[0] || 0) + (v[1] || 0), systeem: (v[2] || 0) + (v[5] || 0) + (v[6] || 0), iowait: v[4] || 0 };
  }
  return regels.cpu ? regels : null;
}
// welke threads horen bij welke kern (één keer uitzoeken; zonder die informatie telt elke thread als kern)
let kernKaart = null;
function kernenVan(namen) {
  if (kernKaart && kernKaart.aantal === namen.length) return kernKaart.groepen;
  const per = new Map();
  for (const n of [...namen].sort((a, b) => a.slice(3) - b.slice(3))) {
    const top = path.join(CFG.sys, 'devices/system/cpu', n, 'topology');
    const kern = leesGetal(path.join(top, 'core_id')), pak = leesGetal(path.join(top, 'physical_package_id'));
    const sl = kern == null ? n : (pak || 0) + ':' + kern;
    if (!per.has(sl)) per.set(sl, []);
    per.get(sl).push(n);
  }
  kernKaart = { aantal: namen.length, groepen: [...per.values()] };
  return kernKaart.groepen;
}
function meetCpu() {
  const nu = leesCpuTellers(); if (!nu) return null;
  const vorige = vorigeCpu; vorigeCpu = nu;
  const namen = Object.keys(nu).filter(n => n !== 'cpu');
  systeem.draden = namen.length;
  if (!vorige) return null;
  const dt = nu.cpu.totaal - vorige.cpu.totaal;
  const deel = k => dt > 0 ? Math.max(0, rond(100 * (nu.cpu[k] - vorige.cpu[k]) / dt)) : 0;
  const kernen = kernenVan(namen).map(groep => {
    let tot = 0, idle = 0; const mhz = [];
    for (const n of groep) {
      if (vorige[n]) { tot += nu[n].totaal - vorige[n].totaal; idle += nu[n].idle - vorige[n].idle; }
      const f = leesGetal(path.join(CFG.sys, 'devices/system/cpu', n, 'cpufreq/scaling_cur_freq')); if (f != null) mhz.push(f / 1000);
    }
    return { pct: tot > 0 ? Math.min(100, Math.max(0, rond(100 * (1 - idle / tot)))) : 0, ghz: mhz.length ? rond(Math.max(...mhz) / 1000, 2) : null };
  });
  const lv = (leesTekst(path.join(CFG.proc, 'loadavg')) || '').trim().split(/\s+/);
  const load = lv.slice(0, 3).map(Number).filter(Number.isFinite);
  const proc = lv[3] ? +lv[3].split('/')[1] : null;
  return { totaal: dt > 0 ? rond(100 * (1 - (nu.cpu.idle - vorige.cpu.idle) / dt)) : 0, load: load.length === 3 ? load : null,
    gebruiker: deel('gebruiker'), systeem: deel('systeem'), iowait: deel('iowait'), kernen, processen: Number.isFinite(proc) ? proc : null };
}
// temperatuur van de processor: AMD (k10temp) of Intel (coretemp), anders de eerste sensor die er is
function meetCpuTemp() {
  const base = path.join(CFG.sys, 'class/hwmon');
  const sensoren = lijst(base).map(h => ({ dir: path.join(base, h), naam: (leesTekst(path.join(base, h, 'name')) || '').trim() }));
  const kies = ['k10temp', 'coretemp', 'zenpower', 'cpu_thermal', 'acpitz'].map(n => sensoren.find(s => s.naam === n)).find(Boolean);
  if (!kies) return null;
  const mill = leesGetal(path.join(kies.dir, 'temp1_input'));
  return mill == null ? null : rond(mill / 1000);
}

/* ---------- druk (PSI): hoeveel van de tijd taken moesten wachten op processor, geheugen of schijf ---------- */
function meetDruk() {
  const een = n => { const m = /^some avg10=([\d.]+)/m.exec(leesTekst(path.join(CFG.proc, 'pressure', n)) || ''); return m ? +m[1] : null; };
  const d = { cpu: een('cpu'), geheugen: een('memory'), schijf: een('io') };
  return d.cpu == null && d.geheugen == null && d.schijf == null ? null : d;
}
/* ---------- alle temperatuursensoren en ventilatoren die de kernel meldt ---------- */
function meetSensoren() {
  const base = path.join(CFG.sys, 'class/hwmon'), temp = [], fan = [], namen = new Set();
  const uniek = n => { let u = n, i = 2; while (namen.has(u)) u = n + ' ' + i++; namen.add(u); return u; };
  for (const h of lijst(base).sort((a, b) => a.replace(/\D/g, '') - b.replace(/\D/g, ''))) {
    const dir = path.join(base, h), chip = (leesTekst(path.join(dir, 'name')) || h).trim();
    for (const f of lijst(dir).sort()) {
      const m = /^(temp|fan)(\d+)_input$/.exec(f); if (!m) continue;
      const v = leesGetal(path.join(dir, f)); if (v == null) continue;
      const label = (leesTekst(path.join(dir, `${m[1]}${m[2]}_label`)) || '').trim() || (m[1] === 'temp' ? 'temp ' : 'ventilator ') + m[2];
      if (m[1] === 'temp') { const c = v / 1000; if (c > 0 && c < 110 && temp.length < 16) temp.push({ naam: uniek(chip + ' · ' + label), waarde: rond(c) }); }   // niet-aangesloten sensoren geven onzinwaarden
      else if (v > 0 && fan.length < 8) fan.push({ naam: uniek(chip + ' · ' + label), waarde: Math.round(v) });
    }
  }
  return { temp, fan };
}

/* ---------- RAM ---------- */
function meetRam() {
  const t = leesTekst(path.join(CFG.proc, 'meminfo')); if (!t) return null;
  const kb = n => { const m = new RegExp('^' + n + ':\\s+(\\d+)', 'm').exec(t); return m ? +m[1] * 1024 : null; };
  const totaal = kb('MemTotal'), beschikbaar = kb('MemAvailable');
  if (!totaal || beschikbaar == null) return null;
  const gebruikt = totaal - beschikbaar, swapTotaal = kb('SwapTotal') || 0, swapVrij = kb('SwapFree') || 0;
  return { totaal, gebruikt, pct: rond(100 * gebruikt / totaal), cache: (kb('Cached') || 0) + (kb('Buffers') || 0), swapTotaal, swapGebruikt: swapTotaal - swapVrij };
}

/* ---------- GPU (AMD, ook de ingebouwde Radeon van een Ryzen met G) ---------- */
function meetGpu() {
  const base = path.join(CFG.sys, 'class/drm');
  for (const kaart of lijst(base).filter(n => /^card\d+$/.test(n))) {
    const dev = path.join(base, kaart, 'device');
    const vendor = (leesTekst(path.join(dev, 'vendor')) || '').trim();
    const busy = leesGetal(path.join(dev, 'gpu_busy_percent'));
    if (vendor !== '0x1002' && busy == null) continue;
    let temp = null, watt = null, mhz = null;
    const hw = path.join(dev, 'hwmon');
    for (const h of lijst(hw)) {
      const t = leesGetal(path.join(hw, h, 'temp1_input')); if (t != null && temp == null) temp = rond(t / 1000);
      const w = leesGetal(path.join(hw, h, 'power1_average')) ?? leesGetal(path.join(hw, h, 'power1_input'));
      if (w != null && watt == null) watt = rond(w / 1e6);
      const f = leesGetal(path.join(hw, h, 'freq1_input')); if (f != null && mhz == null) mhz = Math.round(f / 1e6);
    }
    const vu = leesGetal(path.join(dev, 'mem_info_vram_used')), vt = leesGetal(path.join(dev, 'mem_info_vram_total'));
    return { pct: busy, temp, watt, mhz, gttGebruikt: leesGetal(path.join(dev, 'mem_info_gtt_used')), gttTotaal: leesGetal(path.join(dev, 'mem_info_gtt_total')), vramGebruikt: vu, vramTotaal: vt, naam: vendor === '0x1002' ? 'AMD Radeon' : 'GPU' };
  }
  return null;
}

/* ---------- netwerk (alle echte interfaces samen, in Mbps) en de actieve netwerkkaart ---------- */
let vorigeNet = null;
const NEGEER = /^(lo|veth|docker|br-|virbr|tun|tap|dummy|ifb|sit|ip6tnl|zt|tailscale|wg)/;
function leesNetTellers() {
  const t = leesTekst(path.join(CFG.proc, 'net/dev')); if (!t) return null;
  let rx = 0, tx = 0, fouten = 0, gedropt = 0;
  for (const regel of t.split('\n').slice(2)) {
    const [naam, rest] = regel.split(':'); if (!rest) continue;
    if (NEGEER.test(naam.trim())) continue;
    const v = rest.trim().split(/\s+/).map(Number);
    rx += v[0] || 0; tx += v[8] || 0; fouten += (v[2] || 0) + (v[10] || 0); gedropt += (v[3] || 0) + (v[11] || 0);
  }
  return { rx, tx, fouten, gedropt, t: Date.now() };
}
// actieve netwerkkaart: die van de standaardroute; anders de eerste echte kaart die "up" is
function actieveNic() {
  const base = path.join(CFG.sys, 'class/net');
  let naam = null;
  for (const regel of (leesTekst(path.join(CFG.proc, 'net/route')) || '').split('\n').slice(1)) {
    const v = regel.trim().split(/\s+/);
    if (v[1] === '00000000' && v[0] && !NEGEER.test(v[0])) { naam = v[0]; break; }
  }
  if (!naam) naam = lijst(base).find(n => !NEGEER.test(n) && (leesTekst(path.join(base, n, 'operstate')) || '').trim() === 'up') || null;
  if (!naam) return null;
  const snelheid = leesGetal(path.join(base, naam, 'speed'));        // in Mbps; -1 of leeg als de kaart het niet meldt (bijv. wifi)
  const duplex = (leesTekst(path.join(base, naam, 'duplex')) || '').trim();
  return { naam, snelheid: snelheid > 0 ? snelheid : null, duplex: duplex || null, status: (leesTekst(path.join(base, naam, 'operstate')) || '').trim() || null,
    mac: null, draadloos: fs.existsSync(path.join(base, naam, 'wireless')) };
}
function meetNet() {
  const nu = leesNetTellers(); if (!nu) return null;
  const vorige = vorigeNet; vorigeNet = nu;
  if (!vorige) return null;
  const dt = (nu.t - vorige.t) / 1000; if (dt <= 0) return null;
  const mbps = (a, b) => Math.max(0, rond((a - b) * 8 / 1e6 / dt, 2));
  const tcp = /^TCP: inuse (\d+)/m.exec(leesTekst(path.join(CFG.proc, 'net/sockstat')) || '');
  return { in: mbps(nu.rx, vorige.rx), uit: mbps(nu.tx, vorige.tx), fouten: nu.fouten, gedropt: nu.gedropt, tcp: tcp ? +tcp[1] : null, nic: actieveNic(), totaal: { rx: nu.rx, tx: nu.tx } };   // totaal: bytes sinds het opstarten van de server
}

/* ---------- schijven: lees- en schrijfsnelheid uit /proc/diskstats (wekt geen slapende schijf) ---------- */
let vorigeSchijf = null;
const SCHIJF = /^(sd[a-z]+|nvme\d+n\d+|mmcblk\d+|vd[a-z]+|xvd[a-z]+)$/;
const schijfInfo = new Map();
function infoVanSchijf(naam) {
  if (schijfInfo.has(naam)) return schijfInfo.get(naam);
  const b = path.join(CFG.sys, 'block', naam);
  const model = (leesTekst(path.join(b, 'device/model')) || '').trim().replace(/\s+/g, ' ') || null;
  const sectoren = leesGetal(path.join(b, 'size'));
  const soort = naam.startsWith('nvme') ? 'NVMe' : leesGetal(path.join(b, 'queue/rotational')) === 1 ? 'HDD' : 'SSD';
  const info = { model, grootte: sectoren ? sectoren * 512 : null, soort };
  schijfInfo.set(naam, info); return info;
}
function meetSchijven() {
  const t = leesTekst(path.join(CFG.proc, 'diskstats')); if (!t) return null;
  const nu = { t: Date.now(), d: {} };
  for (const regel of t.split('\n')) {
    const v = regel.trim().split(/\s+/); if (v.length < 14 || !SCHIJF.test(v[2])) continue;
    nu.d[v[2]] = { r: +v[5] * 512, w: +v[9] * 512, ms: +v[12], n: +v[3] + +v[7], wacht: +v[6] + +v[10] };
  }
  const vorige = vorigeSchijf; vorigeSchijf = nu;
  if (!vorige) return null;
  const dt = (nu.t - vorige.t) / 1000; if (dt <= 0) return null;
  const lijstje = Object.keys(nu.d).sort().map(naam => {
    const a = nu.d[naam], b = vorige.d[naam] || a;
    return { naam, ...infoVanSchijf(naam), lezen: Math.max(0, rond((a.r - b.r) / 1e6 / dt, 2)), schrijven: Math.max(0, rond((a.w - b.w) / 1e6 / dt, 2)),
      bezet: Math.min(100, Math.max(0, rond((a.ms - b.ms) / (dt * 10)))),
      iops: Math.max(0, rond((a.n - b.n) / dt, 1)), ms: a.n > b.n ? Math.max(0, rond((a.wacht - b.wacht) / (a.n - b.n), 2)) : 0 };   // gemiddelde wachttijd per opdracht
  });
  return { lezen: rond(lijstje.reduce((s, x) => s + x.lezen, 0), 2), schrijven: rond(lijstje.reduce((s, x) => s + x.schrijven, 0), 2), lijst: lijstje };
}

/* ---------- apps (containers) via de Docker-socket, alleen-lezen ---------- */
function docker(pad) {
  return new Promise((ok, mis) => {
    const r = http.get({ socketPath: CFG.docker, path: pad, timeout: 5000 }, res => {
      let d = ''; res.setEncoding('utf8'); res.on('data', c => d += c);
      res.on('end', () => { if (res.statusCode >= 400) return mis(new Error('Docker gaf ' + res.statusCode)); try { ok(JSON.parse(d)); } catch (e) { mis(e); } });
    });
    r.on('error', mis); r.on('timeout', () => r.destroy(new Error('Docker reageert niet')));
  });
}
let apps = null, appsFout = null, appsBezig = false, vorigeApps = new Map();
const inspectCache = new Map();             // per container: start, herstarts, gezondheid en afsluitcode; hooguit 1x per minuut opgevraagd
async function inspectVan(c) {
  const oud = inspectCache.get(c.Id);
  if (oud && Date.now() - oud.t < 60000 && oud.status === c.Status) return oud.d;
  let d = null;
  try {
    const j = await docker(`/containers/${c.Id}/json`), st = j.State || {};
    const start = st.StartedAt && !String(st.StartedAt).startsWith('0001') ? Date.parse(st.StartedAt) : null;
    d = { startte: Number.isFinite(start) ? start : null, herstarts: j.RestartCount ?? null, gezondheid: st.Health && st.Health.Status || null, exit: st.ExitCode ?? null, oom: !!st.OOMKilled };
  } catch { d = oud ? oud.d : null; }
  inspectCache.set(c.Id, { t: Date.now(), status: c.Status, d });
  if (inspectCache.size > 200) for (const k of inspectCache.keys()) { inspectCache.delete(k); break; }
  return d;
}
async function meetApps() {
  if (CFG.demo || appsBezig) return;
  if (!fs.existsSync(CFG.docker)) { apps = null; appsFout = 'geen-socket'; return; }
  appsBezig = true;
  try {
    const containers = await docker('/containers/json?all=1');
    const loopt = c => c.State === 'running';
    const [metingen, infos] = await Promise.all([
      Promise.all(containers.map(c => loopt(c) ? docker(`/containers/${c.Id}/stats?stream=false&one-shot=true`).catch(() => null) : null)),
      Promise.all(containers.map(c => inspectVan(c))),
    ]);
    const nuT = Date.now(), nieuw = new Map(), draden = systeem.draden || 1;
    apps = containers.map((c, i) => {
      const s = metingen[i], info = infos[i] || {};
      const extra = { startte: info.startte || null, herstarts: info.herstarts ?? null, gezondheid: info.gezondheid || (/\(unhealthy\)/.test(c.Status || '') ? 'unhealthy' : /\(healthy\)/.test(c.Status || '') ? 'healthy' : /health: starting/.test(c.Status || '') ? 'starting' : null), exit: info.exit ?? null, oom: !!info.oom };
      if (!loopt(c)) return { id: c.Id.slice(0, 12), naam: (c.Names && c.Names[0] || c.Id.slice(0, 12)).replace(/^\//, ''), image: c.Image, status: c.Status, staat: c.State,
        project: (c.Labels && c.Labels['com.docker.compose.project']) || null, hostnet: false, cpu: null, ram: null, ramLimiet: null, in: null, uit: null, lezen: null, schrijven: null, ...extra };
      if (!s) return null;
      const cpuNs = s.cpu_stats && s.cpu_stats.cpu_usage ? s.cpu_stats.cpu_usage.total_usage : null;
      const ms = (s.memory_stats && s.memory_stats.stats) || {};
      const ram = s.memory_stats && s.memory_stats.usage != null ? Math.max(0, s.memory_stats.usage - (ms.inactive_file ?? ms.total_inactive_file ?? 0)) : null;
      let rx = null, tx = null;
      if (s.networks) { rx = 0; tx = 0; for (const n of Object.values(s.networks)) { rx += n.rx_bytes || 0; tx += n.tx_bytes || 0; } }
      let lees = null, schrijf = null;
      const io = s.blkio_stats && s.blkio_stats.io_service_bytes_recursive;
      if (Array.isArray(io)) { lees = 0; schrijf = 0; for (const x of io) { const op = String(x.op).toLowerCase(); if (op === 'read') lees += x.value; else if (op === 'write') schrijf += x.value; } }
      const nuW = { t: nuT, cpuNs, rx, tx, lees, schrijf }, v = vorigeApps.get(c.Id);
      nieuw.set(c.Id, nuW);
      const dt = v ? (nuT - v.t) / 1000 : 0;
      const per = (a, b, deler) => v && dt > 0 && a != null && b != null ? Math.max(0, rond((a - b) / deler / dt, 2)) : null;
      const limiet = s.memory_stats && s.memory_stats.limit;
      return {
        id: c.Id.slice(0, 12), naam: (c.Names && c.Names[0] || c.Id.slice(0, 12)).replace(/^\//, ''), image: c.Image, status: c.Status, staat: c.State,
        project: (c.Labels && c.Labels['com.docker.compose.project']) || null, hostnet: !s.networks,
        cpu: v && dt > 0 && cpuNs != null && v.cpuNs != null ? Math.max(0, rond((cpuNs - v.cpuNs) / 1e9 / dt * 100 / draden)) : null,   // deel van de hele processor (0-100%)
        ram, ramLimiet: limiet && limiet < 1e15 ? limiet : null,
        in: per(rx, v && v.rx, 1e6 / 8), uit: per(tx, v && v.tx, 1e6 / 8),         // Mbps
        lezen: per(lees, v && v.lees, 1e6), schrijven: per(schrijf, v && v.schrijf, 1e6),   // MB/s
        ...extra,
      };
    }).filter(Boolean);
    vorigeApps = nieuw; appsFout = null;
  } catch (e) {
    if (appsFout !== 'fout') log('Apps uitlezen via Docker mislukt:', e.message);
    apps = null; appsFout = 'fout';
  } finally { appsBezig = false; }
}


/* ---------- schijfgezondheid (SMART): gelezen met smartctl, alleen-lezen; slapende schijven worden niet gewekt ---------- */
// De beoordeling is gelijk aan die van de Disks-app: alleen wat de schijf zelf meldt (SMART, drempels van de fabrikant, ruwe foutentellers).
const TEMP = { hdd: [50, 60], ssd: [65, 75] }, RUIMTE = [90, 97];          // let op / te warm of vol (°C of % gebruikt)
let gezond = { bron: CFG.demo ? 'ok' : 'wacht', tijd: null, lijst: [] };
let smartHist = lees('smart-geschiedenis.json', {});                      // per schijf per dag de ruwe foutentellers, voor de groei over een week
const bekend = {};                                                         // laatste uitkomst per schijf, voor slapende schijven
const draai = (cmd, args, timeout = 60000) => new Promise(ok => execFile(cmd, args, { timeout, maxBuffer: 20 * 1024 * 1024 },
  (e, so, se) => ok({ code: e ? (typeof e.code === 'number' ? e.code : -1) : 0, uit: so || '', fout: (se || (e && e.message) || '').trim() })));
// belangrijkste ATA-attributen: [naam]; GRENZEN: let op / fout vanaf deze ruwe waarde; groeiFout = stijging binnen een week die direct fout is;
// alleenGroei = de stand zegt weinig (verschilt per merk), alleen een stijging telt. Elke stijging binnen een week is minstens "let op".
const ATA = { 5: 'Herplaatste sectoren', 10: 'Opstartpogingen', 183: 'Slechte blokken tijdens gebruik', 184: 'End-to-end-fouten', 187: 'Onherstelbare fouten', 188: 'Time-outs van opdrachten',
  196: 'Herplaatsingen', 197: 'Wachtende sectoren', 198: 'Offline onherstelbaar', 199: 'CRC-fouten (kabel)' };
const GRENZEN = { 5: { letop: 1, fout: 100, groeiFout: 10 }, 196: { letop: 1, fout: 100, groeiFout: 10 }, 197: { letop: 1, fout: 10, groeiFout: 1 }, 198: { letop: 1, fout: 10, groeiFout: 1 },
  187: { letop: 1, fout: 10, groeiFout: 1 }, 188: { alleenGroei: true }, 10: { letop: 1, fout: 10 }, 184: { letop: 1, fout: 1 }, 183: { alleenGroei: true }, 199: { alleenGroei: true } };
const UITLEG = {
  5: 'Beschadigde sectoren die de schijf heeft vervangen door reservesectoren. Een stijgend aantal is een vroeg teken van slijtage.',
  10: 'Keren dat de schijf meer dan één poging nodig had om op toeren te komen. Wijst op een mechanisch probleem of te weinig stroom.',
  183: 'Blokken die tijdens gebruik als slecht zijn gemarkeerd en vervangen door reserveruimte. Wat dit precies telt, verschilt per merk; alleen een stijging is een signaal.',
  184: 'Fouten in de gegevensoverdracht binnen de schijf zelf.', 187: 'Fouten die de schijf niet met foutcorrectie kon herstellen. Sterke voorspeller van uitval.',
  188: 'Opdrachten die niet op tijd werden afgerond. Vaak een kabel- of stroomprobleem. De stand verschilt per merk; alleen een stijging is een signaal.', 196: 'Pogingen om sectoren te herplaatsen.',
  197: 'Sectoren die niet goed leesbaar zijn en wachten op herplaatsing. Sterke voorspeller van uitval.', 198: 'Sectoren die bij een offline-scan niet leesbaar bleken.',
  199: 'Fouten in de overdracht via de SATA-kabel. Meestal een losse of slechte kabel, niet de schijf zelf. Alleen een stijging is een signaal.' };
const soortVan = j => j.device && /nvme/i.test(j.device.type || j.device.protocol || '') ? 'NVMe' : j.rotation_rate === 0 || /ssd|solid/i.test(j.model_name || '') ? 'SSD' : j.rotation_rate > 0 ? 'HDD' : 'Schijf';
// Teller van een attribuut. Sommige schijven (o.a. Seagate bij 188) stellen één getal samen uit meerdere delen ("23 23 23"); smartctl leest dat in de ruwe waarde als één groot getal. Dan telt het eerste deel.
const telling = a => { const r = a.raw; if (!r) return 0; const m = /^(\d+) \d+( \d+)?$/.exec(String(r.string || '').trim()); return m ? Number(m[1]) : r.value; };
function groeiVan(id, attr, raw) {
  const g = smartHist[id]; if (!g) return 0;
  const grens = new Date(Date.now() - 7 * 86400000).toISOString().slice(0, 10), oud = Object.keys(g).sort().find(d => d >= grens);
  return oud && g[oud][attr] != null ? raw - g[oud][attr] : 0;
}
function laatsteZelftest(j) {
  const t = j.ata_smart_self_test_log && j.ata_smart_self_test_log.standard && j.ata_smart_self_test_log.standard.table;
  if (t && t.length) { const x = t[0]; return { ok: !!(x.status && x.status.passed), tekst: (x.type && x.type.string ? x.type.string.replace('Short offline', 'Kort').replace('Extended offline', 'Lang') + ': ' : '') + (x.status && x.status.passed ? 'geslaagd' : (x.status && x.status.string) || 'mislukt') + (x.lifetime_hours != null ? ` (bij ${x.lifetime_hours} uur)` : '') }; }
  const n = j.nvme_self_test_log && j.nvme_self_test_log.table;
  if (n && n.length) { const x = n[0], ok = x.self_test_result && x.self_test_result.value === 0; return { ok, tekst: ((x.self_test_code && x.self_test_code.string) || 'Zelftest').replace('Short', 'Kort').replace('Extended', 'Lang') + ': ' + (ok ? 'geslaagd' : (x.self_test_result && x.self_test_result.string) || 'mislukt') }; }
  return null;
}
function beoordeel(d) {
  const c = [], j = d.smart;
  if (!j) return { status: d.slaapt ? 'slaapt' : 'onbekend', controles: c };
  const isSsd = d.soort !== 'HDD';
  if (j.smart_status) c.push({ naam: 'SMART-zelfbeoordeling', waarde: j.smart_status.passed ? 'Geslaagd' : 'Gefaald', status: j.smart_status.passed ? 'goed' : 'fout', uitleg: 'Het eindoordeel van de schijf zelf over zijn gezondheid.' });
  const temp = j.temperature && j.temperature.current;
  if (temp != null) { const [w, b] = isSsd ? TEMP.ssd : TEMP.hdd; c.push({ naam: 'Temperatuur', waarde: temp + ' °C', status: temp >= b ? 'fout' : temp >= w ? 'letop' : 'goed', uitleg: `Let op vanaf ${w} °C, te warm vanaf ${b} °C.` }); }
  for (const a of (j.ata_smart_attributes && j.ata_smart_attributes.table) || []) {
    const g = GRENZEN[a.id]; if (!g) continue;
    const raw = telling(a), groei = groeiVan(d.id, a.id, raw);
    let s = g.alleenGroei ? 'goed' : raw >= g.fout ? 'fout' : raw >= g.letop ? 'letop' : 'goed';
    if (groei > 0 && s === 'goed') s = 'letop';
    if (g.groeiFout && groei >= g.groeiFout) s = 'fout';
    if (a.when_failed && a.when_failed !== '') s = 'fout';
    c.push({ naam: ATA[a.id], id: a.id, waarde: String(raw) + (groei > 0 ? ` (+${groei} deze week)` : ''), status: s, uitleg: UITLEG[a.id] || '' });
  }
  const nv = j.nvme_smart_health_information_log;
  if (nv) {
    c.push({ naam: 'Kritieke waarschuwing', waarde: nv.critical_warning ? 'Ja (' + nv.critical_warning + ')' : 'Geen', status: nv.critical_warning ? 'fout' : 'goed', uitleg: 'De SSD meldt zelf een ernstig probleem (reserve, temperatuur, betrouwbaarheid of alleen-lezen).' });
    c.push({ naam: 'Slijtage', waarde: nv.percentage_used + '%', status: nv.percentage_used >= 100 ? 'fout' : nv.percentage_used >= 80 ? 'letop' : 'goed', uitleg: 'Hoeveel van de opgegeven levensduur is verbruikt. Boven 100% werkt de SSD vaak nog, maar zonder garantie.' });
    c.push({ naam: 'Reservecapaciteit', waarde: nv.available_spare + '%', status: nv.available_spare <= nv.available_spare_threshold ? 'fout' : nv.available_spare < 50 ? 'letop' : 'goed', uitleg: `Reserveblokken om versleten blokken te vervangen. Kritiek onder ${nv.available_spare_threshold}%.` });
    c.push({ naam: 'Mediafouten', waarde: String(nv.media_errors), status: nv.media_errors > 0 ? 'letop' : 'goed', uitleg: 'Fouten bij het lezen of schrijven van gegevens die niet konden worden hersteld.' });
    c.push({ naam: 'Onveilig uitgeschakeld', waarde: String(nv.unsafe_shutdowns), status: 'info', uitleg: 'Aantal keren dat de stroom wegviel zonder nette afsluiting.' });
  }
  const zt = laatsteZelftest(j);
  if (zt) c.push({ naam: 'Laatste zelftest', waarde: zt.tekst, status: zt.ok ? 'goed' : 'fout', uitleg: 'Resultaat van de meest recente SMART-zelftest.' });
  for (const p of d.partities || []) {                                      // ruimte telt mee in het oordeel
    if (!p.totaal) continue;
    const pct = Math.round((p.totaal - p.vrij) / p.totaal * 100);
    c.push({ naam: 'Ruimte ' + p.naam, waarde: pct + '% gebruikt', status: pct >= RUIMTE[1] ? 'fout' : pct >= RUIMTE[0] ? 'letop' : 'goed', uitleg: `Let op vanaf ${RUIMTE[0]}%, vol vanaf ${RUIMTE[1]}%.` });
  }
  return { status: c.some(x => x.status === 'fout') ? 'fout' : c.some(x => x.status === 'letop') ? 'letop' : 'goed', controles: c };
}
// welke partitie hoort bij welke map, via mountinfo (bind-mounts en subvolumes tellen niet dubbel)
function ouderSchijf(bron) {
  const n = path.basename(bron);
  if (/^nvme\d+n\d+p\d+$/.test(n) || /^mmcblk\d+p\d+$/.test(n)) return '/dev/' + n.replace(/p\d+$/, '');
  if (/^[shv]d[a-z]+\d+$/.test(n)) return '/dev/' + n.replace(/\d+$/, '');
  try { const s = fs.readdirSync(`/sys/class/block/${n}/slaves`); if (s.length) return ouderSchijf('/dev/' + s[0]); } catch {}
  return bron;
}
function koppelpunten() {
  const tekst = leesTekst(CFG.mountinfo); if (!tekst) return [];
  const uit = [];
  for (const regel of tekst.split('\n')) {
    const [links, rechts] = regel.split(' - '); if (!rechts) continue;
    const l = links.split(' '), r = rechts.split(' '), map = l[4].replace(/\\040/g, ' '), bron = r[1];
    if (!bron || !bron.startsWith('/dev/')) continue;
    if (!CFG.mappen.some(m => map === m || map.startsWith(m + '/'))) continue;
    if (CFG.mappen.includes(map) && map !== '/DATA') continue;           // /media zelf is geen schijf
    uit.push({ map, bron, schijf: ouderSchijf(bron) });
  }
  const zonderGenest = uit.filter(k => !uit.some(a => a !== k && a.bron === k.bron && k.map.startsWith(a.map + '/')));
  const perBron = new Map();
  for (const k of zonderGenest) { const e = perBron.get(k.bron); if (!e || (k.map === '/DATA' && e.map !== '/DATA') || (e.map !== '/DATA' && k.map.length < e.map.length)) perBron.set(k.bron, k); }
  return [...perBron.values()];
}
let schijvenBezig = false;
async function controleerSchijven() {
  if (CFG.demo || schijvenBezig) return;   // nooit twee rondes tegelijk
  schijvenBezig = true;
  try {
    const scan = await draai(CFG.smartctl, ['--scan-open', '-j']);
    if (scan.code === -1 && /ENOENT/.test(scan.fout)) { gezond = { bron: 'geen-smartctl', tijd: null, lijst: [] }; return; }
    let apparaten = []; try { apparaten = JSON.parse(scan.uit).devices || []; } catch {}
    if (!apparaten.length) { gezond = { bron: 'geen-toegang', tijd: null, lijst: [] }; return; }
    const kp = koppelpunten(), lijst = [], dag = new Date().toISOString().slice(0, 10);
    for (const dev of apparaten) {
      const args = ['-a', '-j']; if (dev.type && dev.type !== 'scsi') args.push('-d', dev.type); args.push('-n', 'standby', dev.name);   // -n standby: een slapende schijf niet wekken
      const r = await draai(CFG.smartctl, args); let j = null; try { j = JSON.parse(r.uit); } catch {}
      if (!j) continue;
      const slaapt = !!((j.smartctl && j.smartctl.messages) || []).find(m => /STANDBY|SLEEP/i.test(m.string || '')) || (r.code & 2 && !j.model_name && !j.model_family);
      const sleutel = path.basename(dev.name), oud = bekend[sleutel] || {};
      const id = (j.serial_number || oud.id || dev.name).replace(/[^A-Za-z0-9_-]/g, '');
      const partities = [];
      for (const k of kp.filter(k => k.schijf === dev.name || k.schijf.replace(/n\d+$/, '') === dev.name)) {
        try { const s = await fsp.statfs(k.map); partities.push({ naam: k.map === '/DATA' ? 'ZimaOS' : path.basename(k.map), totaal: s.blocks * s.bsize, vrij: s.bavail * s.bsize }); } catch {}
      }
      const d = { id, slaapt, partities: partities.length ? partities : (oud.partities || []), smart: slaapt ? oud.smart : j, gemeten: slaapt ? oud.gemeten : Date.now() };
      const s = d.smart || {};
      d.model = s.model_name || oud.model || dev.name; d.serie = s.serial_number || oud.serie || null; d.firmware = s.firmware_version || oud.firmware || null;
      d.soort = d.smart ? soortVan(s) : (oud.soort || 'Schijf'); d.uren = s.power_on_time ? s.power_on_time.hours : (oud.uren ?? null); d.temp = s.temperature ? s.temperature.current : null;
      if (!slaapt) {   // ruwe foutentellers van vandaag onthouden: dat is de basis voor "gestegen deze week"
        const at = (s.ata_smart_attributes && s.ata_smart_attributes.table) || [], h = smartHist[id] || (smartHist[id] = {});
        if (at.length && !h[dag]) h[dag] = Object.fromEntries(at.filter(a => GRENZEN[a.id]).map(a => [a.id, telling(a)]));
        for (const x of Object.keys(h)) if (x < new Date(Date.now() - 40 * 86400000).toISOString().slice(0, 10)) delete h[x];
      }
      const b = beoordeel(d);
      bekend[sleutel] = { id, partities: d.partities, smart: d.smart, gemeten: d.gemeten, model: d.model, serie: d.serie, firmware: d.firmware, soort: d.soort, uren: d.uren };
      lijst.push({ sleutel, id, status: b.status, slaapt, model: d.model, serie: d.serie, firmware: d.firmware, uren: d.uren, temp: slaapt ? null : d.temp, gemeten: d.gemeten,
        controles: b.controles.filter(c => !/^Ruimte /.test(c.naam)), partities: d.partities });
    }
    gezond = { bron: 'ok', tijd: Date.now(), lijst };
    schrijfSync('smart-geschiedenis.json', smartHist);
  } catch (e) { log('Schijven uitlezen mislukt:', e.message); gezond = { bron: 'fout', tijd: gezond.tijd, lijst: gezond.lijst || [] }; }
  finally { schijvenBezig = false; }
}
function demoGezond() {
  const nu = Date.now(), c = (naam, waarde, status = 'goed', uitleg) => ({ naam, waarde, status, uitleg });
  const ata = (temp, extra = []) => [c('SMART-zelfbeoordeling', 'Geslaagd', 'goed', 'Het eindoordeel van de schijf zelf over zijn gezondheid.'), c('Temperatuur', temp + ' °C', 'goed', 'Let op vanaf 45 °C, te warm vanaf 55 °C.'),
    c('Reallocated Sectors', '0', 'goed', 'Beschadigde sectoren die de schijf heeft vervangen door reservesectoren.'), c('Pending Sectors', '0', 'goed', 'Sectoren die de schijf nog moet beoordelen.'), ...extra,
    c('Laatste zelftest', 'Voltooid zonder fouten (3 dagen geleden)', 'goed', 'Resultaat van de meest recente SMART-zelftest.')];
  return { bron: 'ok', tijd: nu, laatsteControle: nu - 7 * 60000, lijst: [
    { sleutel: 'nvme0', id: 'S5GXNX0T', status: 'goed', slaapt: false, model: 'Samsung SSD 980 500GB', serie: 'S5GXNX0T123456', firmware: '2B4QFXO7', uren: 6120, temp: 39, gemeten: nu - 7 * 60000,
      controles: [c('SMART-zelfbeoordeling', 'Geslaagd', 'goed', 'Het eindoordeel van de schijf zelf.'), c('Temperatuur', '39 °C', 'goed', 'Let op vanaf 60 °C.'), c('Kritieke waarschuwing', 'Geen'), c('Slijtage', '3%', 'goed', 'Hoeveel van de opgegeven levensduur is verbruikt.'),
        c('Reservecapaciteit', '100%'), c('Mediafouten', '0'), c('Onveilig uitgeschakeld', '14', 'info', 'Aantal keren dat de stroom wegviel zonder nette afsluiting.')],
      partities: [{ naam: 'ZimaOS', totaal: 491e9, vrij: 402e9 }] },
    { sleutel: 'sda', id: 'WDCA1', status: 'goed', slaapt: false, model: 'WDC WD40EFAX-68JH4N1', serie: 'WD-WX12D1234567', firmware: '82.00A82', uren: 21480, temp: 37, gemeten: nu - 7 * 60000, controles: ata(37, [c('Power-On Hours', '21480', 'info')]), partities: [{ naam: 'Data', totaal: 4e12, vrij: 1.4e12 }] },
    { sleutel: 'sdb', id: 'WDCB1', status: 'letop', slaapt: false, model: 'WDC WD40EFAX-68JH4N1', serie: 'WD-WX12D7654321', firmware: '82.00A82', uren: 30210, temp: 41, gemeten: nu - 7 * 60000,
      controles: [c('SMART-zelfbeoordeling', 'Geslaagd'), c('Temperatuur', '41 °C'), c('Reallocated Sectors', '8 (+2 deze week)', 'letop', 'Beschadigde sectoren die de schijf heeft vervangen door reservesectoren. Een stijgend aantal is een vroeg teken van slijtage.'), c('Pending Sectors', '0'),
        c('Laatste zelftest', 'Voltooid zonder fouten (3 dagen geleden)')], partities: [{ naam: 'Backup', totaal: 4e12, vrij: 0.9e12 }] },
    { sleutel: 'sdc', id: 'STC1', status: 'goed', slaapt: true, model: 'ST8000VN004-3CP101', serie: 'WWZ12345', firmware: 'SC60', uren: 9800, temp: null, gemeten: nu - 5 * 3600000, controles: ata(34), partities: [{ naam: 'Archief', totaal: 8e12, vrij: 5.1e12 }] },
  ] };
}

/* ---------- systeem en hardware (verandert niet, dus één keer lezen; uptime elke meting) ---------- */
function leesSysteem() {
  const cpuinfo = leesTekst(path.join(CFG.proc, 'cpuinfo')) || '';
  const m = /model name\s*:\s*(.+)/.exec(cpuinfo), k = /cpu cores\s*:\s*(\d+)/.exec(cpuinfo);
  const dmi = n => (leesTekst(path.join(CFG.sys, 'class/dmi/id', n)) || '').trim() || null;
  const bord = [dmi('board_vendor'), dmi('board_name')].filter(Boolean).join(' ') || null;
  return {
    host: (leesTekst(path.join(CFG.proc, 'sys/kernel/hostname')) || '').trim() || null,
    kernel: (leesTekst(path.join(CFG.proc, 'sys/kernel/osrelease')) || '').trim() || null,
    cpuNaam: m ? m[1].trim().replace(/\s+/g, ' ') : null, kernen: k ? +k[1] : null, draden: 0,
    moederbord: bord, bios: dmi('bios_version'),
  };
}
const uptime = () => { const u = parseFloat(leesTekst(path.join(CFG.proc, 'uptime')) || ''); return Number.isFinite(u) ? Math.round(u) : null; };

/* ---------- verzonnen waarden voor tests en screenshots ---------- */
const demoStart = Date.now();
const DEMO_APPS = [['jellyfin', 'jellyfin/jellyfin:latest', 9, 1450, 38, 2.1, 46, 0.4], ['immich-server', 'ghcr.io/immich-app/immich-server:release', 6, 980, 4, 12, 8, 14],
  ['file-duo', 'ghcr.io/jobberns82/file-duo:latest', 3.2, 210, 61, 3.5, 22, 31], ['immich-ml', 'ghcr.io/immich-app/immich-machine-learning:release', 2.4, 1320, 0.1, 0.1, 0.4, 0],
  ['watch', 'ghcr.io/jobberns82/watch-app:latest', 1.9, 160, 18, 0.6, 0, 0.2], ['adguardhome', 'adguard/adguardhome:latest', 0.8, 140, null, null, 0, 0.3],
  ['nginx-proxy-manager', 'jc21/nginx-proxy-manager:latest', 0.7, 190, 41, 40, 0, 0.1], ['postgres', 'postgres:16-alpine', 0.6, 310, 0.3, 0.4, 1.2, 2.8],
  ['faster', 'ghcr.io/jobberns82/faster-app:latest', 0.2, 62, 0, 0, 0, 0], ['disks', 'ghcr.io/jobberns82/disks-app:latest', 0.1, 48, 0, 0, 0.1, 0],
  ['cockpit', 'ghcr.io/jobberns82/cockpit-app:latest', 0.3, 44, null, null, 0, 0], ['cloudflared', 'cloudflare/cloudflared:latest', 0.2, 38, 2.2, 2.4, 0, 0],
  ['dockhand', 'fnsys/dockhand:latest', 0.1, 120, 0, 0, 0, 0], ['redis', 'redis:7-alpine', 0.1, 22, 0.1, 0.1, 0, 0], ['novnc', 'theasp/novnc:latest', 0, 30, 0, 0, 0, 0]];
const DEMO_STAAT = {   // een paar containers met iets bijzonders, zodat de status in de demo te zien is
  novnc: () => ({ staat: 'exited', status: 'Exited (1) 3 hours ago', exit: 1 }),
  'immich-ml': () => ({ gezondheid: 'unhealthy', herstarts: 1 }),
  watch: () => ({ herstarts: 2, startte: Date.now() - 4 * 60000 }),
};
function demoMeting() {
  const s = (Date.now() - demoStart) / 1000, g = (a, p, b) => Math.max(0, Math.min(100, b + a * Math.sin(s / p)));
  const w = (x, i) => x == null ? null : rond(Math.max(0, x * (1 + 0.35 * Math.sin(s / (3 + i % 5) + i))), 2);
  const T = 32 * 1024 ** 3, totaal = rond(g(14, 7, 31));
  apps = DEMO_APPS.map(([naam, image, cpu, ram, i, u, l, sc], n) => ({ id: 'demo' + n, naam, image, status: 'Up 3 days', staat: 'running', project: naam.split('-')[0], hostnet: i == null,
    cpu: rond(w(cpu, n)), ram: ram * 1024 ** 2 * (1 + 0.03 * Math.sin(s / 9 + n)), ramLimiet: null, in: w(i, n), uit: w(u, n + 2), lezen: w(l, n + 1), schrijven: w(sc, n + 3),
    startte: demoStart - (2 + n) * 86400000, herstarts: 0, gezondheid: null, exit: 0, oom: false, ...(DEMO_STAAT[naam] ? DEMO_STAAT[naam]() : {}) }));
  for (const a of apps) if (a.staat !== 'running') Object.assign(a, { cpu: null, ram: null, in: null, uit: null, lezen: null, schrijven: null, hostnet: false });
  const sch = [['nvme0n1', 'Samsung SSD 980 500GB', 500e9, 'NVMe', 3, 6, 4], ['sda', 'WDC WD40EFAX-68JH4N1', 4e12, 'HDD', 74, 31, 62], ['sdb', 'WDC WD40EFAX-68JH4N1', 4e12, 'HDD', 2, 36, 28], ['sdc', 'ST8000VN004-3CP101', 8e12, 'HDD', 0, 0, 0]]
    .map(([naam, model, grootte, soort, l, sc, b], n) => ({ naam, model, grootte, soort, lezen: w(l, n), schrijven: w(sc, n + 2), bezet: rond(w(b, n)), iops: rond(w(l + sc, n + 1) * 3), ms: rond(w(b / 8, n + 4), 2) }));
  const kern = i => rond(g(18 + i * 2, 4 + i, totaal + (i % 3) * 4 - 4));
  return {
    cpu: { totaal, temp: rond(48 + totaal * 0.32), load: [rond(totaal / 100 * 12, 2), 3.12, 2.87], gebruiker: rond(totaal * 0.68), systeem: rond(totaal * 0.27), iowait: rond(g(2.5, 13, 3)), processen: 742,
      kernen: [0, 1, 2, 3, 4, 5].map(i => ({ pct: kern(i), ghz: rond(3.2 + kern(i) / 90, 2) })) },
    druk: { cpu: rond(g(3, 8, 4), 2), geheugen: rond(g(0.3, 20, 0.4), 2), schijf: rond(g(4, 15, 5), 2) },
    sensoren: { temp: [['k10temp · Tctl', 48 + totaal * 0.32], ['amdgpu · edge', 44 + Math.sin(s / 20)], ['nvme · Composite', 41 + 2 * Math.sin(s / 40)], ['nct6798 · SYSTIN', 36 + Math.sin(s / 60)]].map(([naam, v]) => ({ naam, waarde: rond(v) })),
      fan: [{ naam: 'nct6798 · ventilator 1', waarde: Math.round(820 + totaal * 4) }, { naam: 'nct6798 · ventilator 2', waarde: Math.round(640 + 20 * Math.sin(s / 30)) }] },
    ram: { totaal: T, gebruikt: T * 0.58, pct: 58, cache: T * 0.27, swapTotaal: 4 * 1024 ** 3, swapGebruikt: 0.2 * 1024 ** 3 },
    gpu: { pct: rond(g(12, 9, 14)), temp: 44, watt: rond(g(3, 11, 9)), mhz: Math.round(g(30, 9, 60)) * 10, gttGebruikt: 0.3 * 1024 ** 3, gttTotaal: 16 * 1024 ** 3, vramGebruikt: 0.4 * 1024 ** 3, vramTotaal: 2 * 1024 ** 3, naam: 'AMD Radeon' },
    net: { in: rond(Math.max(0, 180 + 140 * Math.sin(s / 11) + 60 * Math.sin(s / 3))), uit: rond(Math.max(0, 52 + 30 * Math.sin(s / 8))),
      totaal: { rx: 1.84e12 + s * 2e7, tx: 3.2e11 + s * 5e6 }, fouten: 0, gedropt: 12, tcp: Math.round(g(8, 17, 64)),
      nic: { naam: 'enp4s0', snelheid: 2500, duplex: 'full', status: 'up', draadloos: false } },
    schijven: { lezen: rond(sch.reduce((a, x) => a + x.lezen, 0), 2), schrijven: rond(sch.reduce((a, x) => a + x.schrijven, 0), 2), lijst: sch },
  };
}

/* ---------- meten en geschiedenis: 5 minuten (elke 2 s), 1 uur (elke 10 s) en 24 uur (per minuut) ---------- */
let nu = { tijd: Date.now(), cpu: null, ram: null, gpu: null, net: null, schijven: null, druk: null, sensoren: null };
let geschiedenis = lees('geschiedenis.json', []).filter(p => p && Date.now() - p.t < GESCH_MAX * GESCH_MS * 1.5);
const jong = p => p && Date.now() - p.t < DAG_MAX * DAG_MS;
const dagBestand = lees('dag.json', {});
let dag = (dagBestand.punten || []).filter(jong), dagEmmer = [];
let laatstePunt = 0;
let kort = [];                              // de laatste 5 minuten, elke meting
const appGesch = new Map();                 // per app (op naam, zodat een bijgewerkte container zijn geschiedenis houdt): { kort, uur, dag, emmer }
for (const [naam, punten] of Object.entries(dagBestand.apps || {})) { const d = punten.filter(jong); if (d.length) appGesch.set(naam, { kort: [], uur: [], dag: d, emmer: [] }); }
const systeem = CFG.demo
  ? { host: 'zimaos', kernel: '6.12.25', cpuNaam: 'AMD Ryzen 5 5600G with Radeon Graphics', kernen: 6, draden: 12, moederbord: 'ASRock B550M-ITX/ac', bios: 'P3.40' }
  : leesSysteem();
const demoBoot = Date.now() - 12.4 * 86400000;

// meerdere punten samenvoegen: per veld (ook in lijsten en groepen) één getal, met de gekozen rekenregel
function vouw(waarden, regel) {
  const w = waarden.filter(v => v != null);
  if (!w.length) return null;
  if (typeof w[0] === 'number') return rond(regel(w), 2);
  if (Array.isArray(w[0])) return w[0].map((_, i) => vouw(w.map(x => x[i]), regel));
  const uit = {};
  for (const k of new Set(w.flatMap(x => Object.keys(x)))) uit[k] = vouw(w.map(x => x[k]), regel);
  return uit;
}
const gemRegel = l => l.reduce((a, b) => a + b, 0) / l.length, maxRegel = l => l.reduce((a, b) => b > a ? b : a);
function samen(punten) {                     // gemiddelde, met in mx de hoogste waarden (pieken blijven zichtbaar)
  const kaal = punten.map(({ t, mx, ...rest }) => rest);
  return { t: punten[punten.length - 1].t, ...vouw(kaal, gemRegel), mx: vouw(punten.map((p, i) => p.mx || kaal[i]), maxRegel) };
}
function dunUit(punten, stap) {
  const uit = []; let groep = [], vak = null;
  for (const p of punten) { const v = Math.floor(p.t / stap); if (v !== vak && groep.length) { uit.push(samen(groep)); groep = []; } vak = v; groep.push(p); }
  if (groep.length) uit.push(samen(groep));
  return uit;
}
const schijfTemp = naam => { const h = ((CFG.demo ? demoGezond() : gezond).lijst || []).find(x => x.sleutel === naam || x.sleutel === naam.replace(/n\d+$/, '')); return h && !h.slaapt ? h.temp : null; };
function puntVan(m, t) {
  const c = m.cpu, r = m.ram, g = m.gpu, n = m.net, s = m.schijven, d = m.druk, sens = m.sensoren;
  const alsGroep = l => l && l.length ? Object.fromEntries(l.map(x => [x.naam, x.waarde])) : null;
  return { t, cpu: c && c.totaal, temp: c && c.temp, ram: r && r.pct, gpu: g && g.pct, gtemp: g && g.temp, rx: n && n.in, tx: n && n.uit, dr: s && s.lezen, dw: s && s.schrijven,
    cu: c && c.gebruiker, cs: c && c.systeem, iow: c && c.iowait, load: c && c.load ? c.load[0] : null, proc: c && c.processen,
    k: c && c.kernen ? c.kernen.map(x => x.pct) : null, kf: c && c.kernen ? c.kernen.map(x => x.ghz) : null,
    rgb: r && rond(r.gebruikt / 1024 ** 3, 2), rcache: r && rond(r.cache / 1024 ** 3, 2), swap: r && rond(r.swapGebruikt / 1024 ** 3, 2),
    vram: g && g.vramGebruikt != null ? rond(g.vramGebruikt / 1024 ** 2, 0) : null, gtt: g && g.gttGebruikt != null ? rond(g.gttGebruikt / 1024 ** 2, 0) : null, gw: g && g.watt, gf: g && g.mhz,
    tcp: n && n.tcp, pc: d && d.cpu, pm: d && d.geheugen, pio: d && d.schijf,
    sch: s ? Object.fromEntries(s.lijst.map(x => [x.naam, { r: x.lezen, w: x.schrijven, b: x.bezet, io: x.iops, ms: x.ms, temp: schijfTemp(x.naam) }])) : null,
    st: sens && alsGroep(sens.temp), sf: sens && alsGroep(sens.fan) };
}
function bewaarPunt(punt, uurPunt) {
  kort.push(punt); if (kort.length > KORT_MAX) kort.shift();
  if (uurPunt) { geschiedenis.push(punt); if (geschiedenis.length > GESCH_MAX) geschiedenis.splice(0, geschiedenis.length - GESCH_MAX); }
  if (dagEmmer.length && Math.floor(dagEmmer[0].t / DAG_MS) !== Math.floor(punt.t / DAG_MS)) { dag.push(samen(dagEmmer)); dagEmmer = []; dag = dag.filter(p => punt.t - p.t < DAG_MAX * DAG_MS); }
  dagEmmer.push(punt);
}

function meet() {
  let m;
  if (CFG.demo) m = demoMeting();
  else {
    const cpu = meetCpu();
    m = { cpu: cpu ? { ...cpu, temp: meetCpuTemp() } : null, ram: meetRam(), gpu: meetGpu(), net: meetNet(), schijven: meetSchijven(), druk: meetDruk(), sensoren: meetSensoren() };
    meetApps();
  }
  nu = { tijd: Date.now(), ...m };
  systeem.uptime = CFG.demo ? Math.round((Date.now() - demoBoot) / 1000) : uptime();
  const uurPunt = Date.now() - laatstePunt >= GESCH_MS;
  if (uurPunt) laatstePunt = Date.now();
  bewaarPunt(puntVan(nu, nu.tijd), uurPunt);
  registreerApps(nu.tijd, uurPunt);
}
function demoAppGeschiedenis(h, a) {
  const maak = (i, stap) => { const tijd = i * stap / 1000, x = Math.sin(tijd / (stap === DAG_MS ? 5200 : 140) + (a.cpu || 1)), y = Math.sin(tijd / 2100 + (a.ram || 1) % 7); const f = v => v == null ? v : rond(Math.max(0, v * (1 + 0.3 * x + 0.25 * y)));
    return { t: Date.now() - i * stap, cpu: f(a.cpu), ram: a.ram == null ? null : Math.round(a.ram * (1 + 0.03 * y)), in: f(a.in), uit: f(a.uit), lezen: f(a.lezen), schrijven: f(a.schrijven) }; };
  for (let i = DAG_MAX; i > 0; i--) h.dag.push(maak(i, DAG_MS));
  for (let i = GESCH_MAX; i > 0; i--) h.uur.push(maak(i, GESCH_MS));
  for (let i = KORT_MAX; i > 0; i--) h.kort.push(maak(i, METING_MS));
}
function registreerApps(t, uurPunt) {
  if (!apps) return;
  for (const a of apps) {
    if (!a) continue;
    let h = appGesch.get(a.naam);
    if (!h) { h = { kort: [], uur: [], dag: [], emmer: [] }; appGesch.set(a.naam, h); if (CFG.demo) demoAppGeschiedenis(h, a); }
    const p = { t, cpu: a.cpu, ram: a.ram, in: a.in, uit: a.uit, lezen: a.lezen, schrijven: a.schrijven };
    h.kort.push(p); if (h.kort.length > KORT_MAX) h.kort.shift();
    if (uurPunt) { h.uur.push(p); if (h.uur.length > GESCH_MAX) h.uur.shift(); }
    if (h.emmer.length && Math.floor(h.emmer[0].t / DAG_MS) !== Math.floor(t / DAG_MS)) { h.dag.push(samen(h.emmer)); h.emmer = []; h.dag = h.dag.filter(x => t - x.t < DAG_MAX * DAG_MS); }
    h.emmer.push(p);
  }
  const namen = new Set(apps.map(a => a && a.naam));
  for (const [naam, h] of appGesch) if (!namen.has(naam)) {   // verwijderde apps: na 24 uur vergeten
    h.kort = []; h.emmer = []; h.uur = h.uur.filter(p => t - p.t < GESCH_MAX * GESCH_MS); h.dag = h.dag.filter(p => t - p.t < DAG_MAX * DAG_MS);
    if (!h.uur.length && !h.dag.length) appGesch.delete(naam);
  }
}
const dagUit = punten => dunUit(punten, DAG_UIT_MS);
function appReeks(h, bereik) {                // de punten van één app voor een tijdvak
  if (!h) return [];
  if (bereik === 'kort') return h.kort;
  if (bereik === 'dag') return dagUit(h.emmer.length ? h.dag.concat(samen(h.emmer)) : h.dag);
  return h.uur;
}
if (CFG.demo) {   // demo: verzonnen geschiedenis, zodat de grafieken meteen iets tonen
  const echt = demoMeting(), basis = puntVan(echt, Date.now());
  const maak = (leeftijd, traag = 1) => {
    const t = Date.now() - leeftijd, s = t / 1000 / traag;
    let n = 0;
    const golf = v => { if (typeof v === 'number') { const i = ++n; return rond(Math.max(0, v * (1 + 0.28 * Math.sin(s / (190 + i % 7 * 23) + i) + 0.18 * Math.sin(s / (2300 + i % 5 * 700) + i * 2))), 2); }
      if (Array.isArray(v)) return v.map(golf); if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, golf(x)])); return v; };
    const { t: weg, ...rest } = basis, p = golf(rest);
    for (const k of ['temp', 'gtemp']) if (p[k] != null) p[k] = rond(basis[k] + (p[k] - basis[k]) * 0.3);
    for (const k of Object.keys(p.st || {})) p.st[k] = rond(basis.st[k] + (p.st[k] - basis.st[k]) * 0.3);
    for (const k of Object.keys(p.sch || {})) { p.sch[k].temp = basis.sch[k].temp == null ? null : rond(basis.sch[k].temp + 1.5 * Math.sin(s / 5000 + k.length)); p.sch[k].b = Math.min(100, p.sch[k].b); }
    p.k = p.k && p.k.map(v => Math.min(100, v));
    return { t, ...p };
  };
  if (!geschiedenis.length || !geschiedenis[0].k) geschiedenis = Array.from({ length: GESCH_MAX }, (_, i) => maak((GESCH_MAX - i) * GESCH_MS));
  if (!dag.length) dag = Array.from({ length: DAG_MAX - 1 }, (_, i) => { const p = maak((DAG_MAX - i) * DAG_MS, 12); return { ...p, mx: vouw([(({ t, ...r }) => r)(p)], l => l[0] * 1.08) }; });
  for (let i = KORT_MAX; i > 0; i--) kort.push(maak(i * METING_MS));
}
try { meet(); } catch (e) { log('Eerste meting mislukt:', e.message); }
setInterval(() => { try { meet(); } catch (e) { log('Meting mislukt:', e.stack || e.message); } }, METING_MS).unref();   // een fout in één meting mag de server nooit stoppen
setTimeout(controleerSchijven, 3000); setInterval(controleerSchijven, 10 * 60000).unref();   // elke 10 minuten; een slapende schijf blijft slapen
function bewaarGeschiedenis() {
  if (CFG.demo) return;
  schrijfSync('geschiedenis.json', geschiedenis);
  schrijfSync('dag.json', { punten: dag, apps: Object.fromEntries([...appGesch].map(([naam, h]) => [naam, h.dag])) });
}
setInterval(bewaarGeschiedenis, 5 * 60000).unref();          // niet vaker, dat spaart de SSD; bij netjes stoppen wordt ook bewaard

/* ---------- meldingen (web push): alleen bij echte problemen, gebundeld en 's nachts stil ---------- */
const PUSH_CONTACT = process.env.COCKPIT_PUSH_CONTACT || 'mailto:cockpit@example.com';
const PUSH_TZ = process.env.COCKPIT_TZ || process.env.TZ || 'Europe/Amsterdam', STIL = [23, 7];      // stil van 23:00 tot 07:00
const PUSH_WARM = +process.env.COCKPIT_PUSH_WARM || 60000;                                           // na het opstarten eerst een minuut meten voordat iets gemeld wordt
const PUSH_HTTP = process.env.COCKPIT_PUSH_HTTP === '1';                                              // alleen voor de test met een nep-pushdienst
const vapid = push.laadSleutels(path.join(CFG.data, 'vapid.json'));
let abonnementen = lees('push-abonnementen.json', []);
const pushStaat = push.nieuweStaat(lees('push-status.json', {}));
const opgestart = Date.now();
const MIN = 60000 * (process.env.COCKPIT_PUSH_MINSCHAAL === undefined ? 1 : +process.env.COCKPIT_PUSH_MINSCHAAL);   // wachttijden; alleen in de test op 0 gezet
function pushProblemen() {
  const l = [], c = nu.cpu, r = nu.ram, g = nu.gpu;
  if (c && c.totaal >= 95) l.push({ key: 'cpu', tekst: `Processor zwaar belast (${nu.cpu.totaal.toFixed(0)}%)`, min: 10 * MIN });
  if (c && c.temp != null && c.temp >= 90) l.push({ key: 'cputemp', tekst: `Processor te heet (${c.temp.toFixed(0)} °C)`, min: 5 * MIN });
  if (r && r.pct >= 95) l.push({ key: 'ram', tekst: `Geheugen bijna vol (${r.pct.toFixed(0)}%)`, min: 10 * MIN });
  if (g && g.temp != null && g.temp >= 95) l.push({ key: 'gputemp', tekst: `GPU te heet (${g.temp.toFixed(0)} °C)`, min: 5 * MIN });
  if (motor.SOCKET) return l;   // schijven meldt het onderdeel Schijven, apps het onderdeel Containers: geen dubbele berichten
  for (const h of gezond.lijst || []) if (h.status === 'fout') l.push({ key: 'schijf:' + h.id, tekst: `Schijf ${h.model || h.sleutel} heeft een probleem`, min: 0 });
  for (const a of apps || []) {
    if (!a || a.naam === 'cockpit') continue;
    if (a.staat === 'running' && a.gezondheid === 'unhealthy') l.push({ key: 'app:' + a.naam, tekst: `${a.naam} is niet gezond`, min: 3 * MIN });
    else if (a.staat === 'restarting') l.push({ key: 'app:' + a.naam, tekst: `${a.naam} herstart steeds`, min: 3 * MIN });
    else if ((a.staat === 'exited' || a.staat === 'dead') && a.exit && a.exit !== 137 && a.exit !== 143) l.push({ key: 'app:' + a.naam, tekst: `${a.naam} is gestopt met een fout (code ${a.exit})`, min: 5 * MIN });   // 137 en 143: gewoon gestopt met docker stop
  }
  return l;
}
async function stuurAllen(bericht) {
  if (motor.SOCKET) return motor.meld({ ...bericht, url: '/gebruik/' });
  const dood = [];
  await Promise.all(abonnementen.map(async a => {
    try {
      const r = await push.verstuur(a, bericht, vapid, PUSH_CONTACT, { toestaanHttp: PUSH_HTTP });
      if (r.status === 404 || r.status === 410) dood.push(a.endpoint); else if (r.status >= 400) log('Melding geweigerd door de pushdienst:', r.status);
    } catch (e) { log('Melding versturen mislukt:', e.message); }
  }));
  if (dood.length) { abonnementen = abonnementen.filter(a => !dood.includes(a.endpoint)); schrijfSync('push-abonnementen.json', abonnementen); }
}
async function pushControle() {
  if (Date.now() - opgestart < PUSH_WARM) return;
  const bericht = push.stap(pushStaat, pushProblemen(), Date.now(), { stil: push.isStil(new Date(), PUSH_TZ, STIL[0], STIL[1]), mag: !!motor.SOCKET || abonnementen.length > 0 });
  if (bericht) { schrijfSync('push-status.json', push.bewaar(pushStaat)); await stuurAllen(bericht); }
}
setInterval(() => pushControle().catch(e => log('Meldingen controleren mislukt:', e.message)), 10000).unref();
let laatsteTest = 0;

/* ---------- server ---------- */
const TYPES = { '.html': 'text/html; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.webmanifest': 'application/manifest+json', '.js': 'text/javascript', '.css': 'text/css' };
const fout = (status, bericht) => Object.assign(new Error(bericht), { status });
const VEILIG = { 'X-Content-Type-Options': 'nosniff', 'X-Frame-Options': 'DENY', 'Referrer-Policy': 'no-referrer', 'Content-Security-Policy': "frame-ancestors 'none'" };
const metGzip = req => /\bgzip\b/.test(req.headers['accept-encoding'] || '');
function stuur(req, res, status, type, buf, extra = {}) {   // verstuurt (zo mogelijk ingepakt) en altijd met de veiligheidskoppen
  const kop = { 'Content-Type': type, ...VEILIG, ...extra };
  if (buf.length > 1024 && metGzip(req)) { kop['Content-Encoding'] = 'gzip'; kop.Vary = 'Accept-Encoding'; buf = zlib.gzipSync(buf, { level: 4 }); }
  kop['Content-Length'] = buf.length;
  res.writeHead(status, kop); res.end(buf);
}
const stuurJson = (req, res, status, obj) => stuur(req, res, status, 'application/json; charset=utf-8', Buffer.from(JSON.stringify(obj)), { 'Cache-Control': 'no-store' });
function body(req) {
  return new Promise((ok, mis) => {
    let d = ''; req.on('data', c => { d += c; if (d.length > 20000) { mis(fout(413, 'Te groot')); req.destroy(); } });
    req.on('end', () => { try { ok(d ? JSON.parse(d) : {}); } catch { mis(fout(400, 'Ongeldige gegevens')); } });
  });
}

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, 'http://x'), p = url.pathname;
    if (req.method === 'GET' && !p.startsWith('/api/')) {
      const rel = p === '/' ? 'index.html' : p.replace(/^\/+/, '');
      const abs = path.join(PUBLIEK, rel);
      if (!abs.startsWith(PUBLIEK + path.sep)) throw fout(404, 'Niet gevonden');
      const data = await fsp.readFile(abs).catch(() => null);
      if (!data) throw fout(404, 'Niet gevonden');
      return stuur(req, res, 200, TYPES[path.extname(abs)] || 'application/octet-stream', data, { 'Cache-Control': rel === 'index.html' || rel === 'sw.js' ? 'no-cache' : 'public, max-age=3600' });
    }
    const sleutel = req.method + ' ' + p;
    if (sleutel === 'POST /api/login') {
      const ip = req.headers['cf-connecting-ip'] || req.headers['x-forwarded-for'] || req.socket.remoteAddress;
      const pg = pogingen.get(ip) || { n: 0, tot: 0 };
      if (pg.tot > Date.now()) throw fout(429, 'Te veel pogingen. Probeer het over 10 minuten opnieuw.');
      const b = await body(req);
      if (!gelijk(b.gebruiker || '', CFG.gebruiker) || !gelijk(b.wachtwoord || '', CFG.wachtwoord)) {
        pg.n++; if (pg.n >= 8) { pg.tot = Date.now() + 600000; pg.n = 0; } pogingen.set(ip, pg);
        if (pogingen.size > 500) for (const [k, v] of pogingen) if (v.tot < Date.now()) pogingen.delete(k);   // oude pogingen opruimen
        log('Mislukte inlogpoging vanaf', ip);
        await new Promise(ok => setTimeout(ok, 500));                      // een vertraging maakt raden duur
        throw fout(401, 'Gebruikersnaam of wachtwoord klopt niet');
      }
      pogingen.delete(ip);
      const t = crypto.randomBytes(32).toString('hex');
      sessies.set(t, { tot: Date.now() + SESSIE_DUUR }); bewaarSessies();
      res.setHeader('Set-Cookie', `cockpit_sessie=${t}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${SESSIE_DUUR / 1000}${req.headers['x-forwarded-proto'] === 'https' ? '; Secure' : ''}`);
      return stuurJson(req, res, 200, { ok: true });
    }
    const sessie = motor.SOCKET ? 'dashboard' : sessieVan(req);   // via de socket heeft het dashboard de login al gecontroleerd
    if (sleutel === 'GET /api/ik') return stuurJson(req, res, sessie ? 200 : 401, { ingelogd: !!sessie, versie: VERSIE });
    if (!sessie) throw fout(401, 'Niet ingelogd');
    if (sleutel === 'POST /api/uitloggen') { sessies.delete(sessie); bewaarSessies(); res.setHeader('Set-Cookie', 'cockpit_sessie=; Path=/; Max-Age=0'); return stuurJson(req, res, 200, { ok: true }); }
    if (sleutel === 'GET /api/nu') return stuurJson(req, res, 200, { versie: VERSIE, demo: CFG.demo, systeem, ...nu, apps, appsFout, punt: kort[kort.length - 1] || null });
    if (sleutel === 'GET /api/gezondheid') return stuurJson(req, res, 200, CFG.demo ? demoGezond() : gezond);
    if (sleutel === 'GET /api/geschiedenis') {
      if (url.searchParams.get('bereik') === 'dag') return stuurJson(req, res, 200, { stap: DAG_UIT_MS, punten: dagUit(dagEmmer.length ? dag.concat(samen(dagEmmer)) : dag) });
      return stuurJson(req, res, 200, { stap: GESCH_MS, punten: geschiedenis, kort });
    }
    if (sleutel === 'GET /api/app-geschiedenis') {
      const id = url.searchParams.get('id') || '', a = (apps || []).find(x => x.id === id), h = a && appGesch.get(a.naam);
      return stuurJson(req, res, 200, { uur: appReeks(h, 'uur'), kort: appReeks(h, 'kort'), dag: appReeks(h, 'dag') });
    }
    if (sleutel === 'GET /api/apps-geschiedenis') {          // alle apps tegelijk, voor de weergave onder elkaar
      const b = url.searchParams.get('bereik'), bereik = b === 'kort' || b === 'dag' ? b : 'uur';
      return stuurJson(req, res, 200, { bereik, apps: Object.fromEntries((apps || []).filter(Boolean).map(a => [a.naam, appReeks(appGesch.get(a.naam), bereik)])) });
    }
    if (sleutel === 'GET /api/push') return stuurJson(req, res, 200, { publiek: vapid.publiek, abonnees: abonnementen.length, stil: { van: STIL[0], tot: STIL[1] } });
    if (sleutel === 'POST /api/push/aan') {
      const a = (await body(req)).abonnement || {}, k = a.keys || {};
      const geldig = typeof a.endpoint === 'string' && a.endpoint.length < 1000 && (a.endpoint.startsWith('https://') || (PUSH_HTTP && a.endpoint.startsWith('http://')))
        && typeof k.p256dh === 'string' && k.p256dh.length < 200 && typeof k.auth === 'string' && k.auth.length < 100;
      if (!geldig) throw fout(400, 'Ongeldig abonnement');
      abonnementen = abonnementen.filter(x => x.endpoint !== a.endpoint);
      abonnementen.push({ endpoint: a.endpoint, keys: { p256dh: k.p256dh, auth: k.auth }, sinds: Date.now() });
      if (abonnementen.length > 20) abonnementen.shift();
      schrijfSync('push-abonnementen.json', abonnementen);
      return stuurJson(req, res, 200, { ok: true, abonnees: abonnementen.length });
    }
    if (sleutel === 'POST /api/push/uit') {
      const e = (await body(req)).endpoint;
      abonnementen = abonnementen.filter(x => x.endpoint !== e); schrijfSync('push-abonnementen.json', abonnementen);
      return stuurJson(req, res, 200, { ok: true, abonnees: abonnementen.length });
    }
    if (sleutel === 'POST /api/push/test') {
      if (Date.now() - laatsteTest < 5000) throw fout(429, 'Even wachten voor een volgende testmelding');
      laatsteTest = Date.now();
      await stuurAllen({ titel: 'Cockpit: testmelding', tekst: 'Meldingen werken.', tag: 'cockpit-test' });
      return stuurJson(req, res, 200, { ok: true });
    }
    throw fout(404, 'Onbekend verzoek');
  } catch (e) {
    if (!res.headersSent) stuurJson(req, res, e.status || 500, { fout: e.status ? e.message : 'Er ging iets mis op de server.' });
    if (!e.status) log('Onverwachte fout:', e.stack || e.message);
  }
});
motor.luister(server, CFG.poort, () => log(`Metingen ${VERSIE} gestart, gegevens in ${CFG.data}${CFG.demo ? ' (DEMO)' : ''}`));
const stop = () => { bewaarGeschiedenis(); schrijfSync('smart-geschiedenis.json', smartHist); process.exit(0); };
process.on('unhandledRejection', e => log('Onverwachte belofte-fout:', e && e.stack || e));
process.on('SIGTERM', stop); process.on('SIGINT', stop);
