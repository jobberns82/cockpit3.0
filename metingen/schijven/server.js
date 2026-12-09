// Disks: gezondheid en capaciteit van de schijven in de thuisserver.
// Geen extra Node-pakketten: alleen Node en smartctl (smartmontools), dat in het image zit.
'use strict';
const http = require('http');
const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const crypto = require('crypto');
const { execFile } = require('child_process');
const Push = require('./push');

const VERSIE = '3.1.22';
const motor = require('../../gemeen/motor');
const CFG = {
  poort: +process.env.DISKS_PORT || 8080,
  data: process.env.DISKS_DATA || '/data',
  gebruiker: process.env.DISKS_USER || '',
  wachtwoord: process.env.DISKS_PASS || '',
  smartctl: process.env.DISKS_SMARTCTL || 'smartctl',
  // mappen waarin naar schijven wordt gezocht (zoals ze in de container zijn gekoppeld)
  mappen: (process.env.DISKS_MAPPEN || '/media,/DATA').split(',').map(s => s.trim()).filter(Boolean),
  mountinfo: process.env.DISKS_MOUNTINFO || '/proc/self/mountinfo',
  diskstats: process.env.DISKS_DISKSTATS || '/proc/diskstats',
  pushOnderwerp: process.env.DISKS_PUSH_ONDERWERP || 'mailto:disks@example.com',   // VAPID 'sub'; moet een mailto: of https-adres zijn
  pushTest: !!process.env.DISKS_PUSH_TEST,                                          // alleen voor testen: ook een lokale pushdienst toestaan
  nepRuimte: process.env.DISKS_NEP_RUIMTE || '',    // alleen voor testen: JSON met { map: [totaal, vrij] }
};
if (!motor.SOCKET && (!CFG.gebruiker || !CFG.wachtwoord)) { console.error('DISKS_USER en DISKS_PASS moeten in de compose staan. Gestopt.'); process.exit(1); }
const PUBLIEK = path.join(__dirname, 'public');
const log = (...a) => console.log(new Date().toISOString().replace('T', ' ').slice(0, 19), ...a);
fs.mkdirSync(CFG.data, { recursive: true });

/* ---------- opslag ---------- */
function lees(naam, standaard) { try { return JSON.parse(fs.readFileSync(path.join(CFG.data, naam), 'utf8')); } catch { return standaard; } }
const schrijfRij = new Map();
function schrijf(naam, data) {
  const vorige = schrijfRij.get(naam) || Promise.resolve();
  const volgende = vorige.then(async () => {
    const doel = path.join(CFG.data, naam), tmp = doel + '.tmp';
    await fsp.writeFile(tmp, JSON.stringify(data));
    await fsp.rename(tmp, doel);
  }).catch(e => log('Opslaan mislukt:', naam, e.message));
  schrijfRij.set(naam, volgende);
  return volgende;
}

const STANDAARD = {
  frequentie: 60,          // minuten tussen S.M.A.R.T.-controles; 0 = alleen handmatig
  nietWekken: true,        // slapende schijven niet wekken voor een controle
  namen: {},               // { schijfId: 'eigen naam' }
  bewaren: 30,             // dagen temperatuurgeschiedenis
};
let instellingen = { ...STANDAARD, ...lees('instellingen.json', {}) };
delete instellingen.testGrootte; delete instellingen.schrijftest; delete instellingen.tempHdd; delete instellingen.tempSsd; delete instellingen.ruimte;
let schijven = lees('schijven.json', {});        // { id: laatste gegevens }
let geschiedenis = lees('geschiedenis.json', {}); // { id: { temp: [[t, c]], attr: { dag: { id: raw } } } }
let laatsteControle = lees('toestand.json', {}).laatsteControle || 0;
let abonnementen = lees('push.json', []);        // [{ endpoint, keys: { p256dh, auth }, sinds, apparaat }]
let vapid = lees('vapid.json', null);            // { prive, publiek } (JWK); wordt één keer aangemaakt
if (!vapid || !vapid.prive) { vapid = Push.nieuweSleutels(); try { fs.writeFileSync(path.join(CFG.data, 'vapid.json'), JSON.stringify(vapid), { mode: 0o600 }); } catch (e) { console.error('vapid.json opslaan mislukt:', e.message); } }
let meldingen = lees('meldingen.json', []);     // [{ id, tijd, schijf, naam, niveau, tekst, sleutel, weg }]

/* ---------- inloggen ---------- */
let sessies = new Map(Object.entries(lees('sessies.json', {})));
const SESSIE_DUUR = 30 * 86400000;
const pogingen = new Map();
function gelijk(a, b) { const x = Buffer.from(String(a)), y = Buffer.from(String(b)); return x.length === y.length && crypto.timingSafeEqual(x, y); }
function sessieVan(req) {
  const m = /(?:^|;\s*)disks_sessie=([a-f0-9]{64})/.exec(req.headers.cookie || '');
  if (!m) return null;
  const s = sessies.get(m[1]);
  return s && s.tot >= Date.now() ? m[1] : null;
}
function bewaarSessies() { for (const [k, s] of sessies) if (s.tot < Date.now()) sessies.delete(k); schrijf('sessies.json', Object.fromEntries(sessies)); }

/* ---------- hulpjes ---------- */
function draai(cmd, args, { timeout = 60000 } = {}) {
  return new Promise(ok => execFile(cmd, args, { timeout, maxBuffer: 20 * 1024 * 1024 }, (e, so, se) => ok({ code: e ? (typeof e.code === 'number' ? e.code : -1) : 0, uit: so || '', fout: (se || (e && e.message) || '').trim() })));
}
const rond = (x, n = 1) => x == null || !Number.isFinite(+x) ? null : Math.round(x * 10 ** n) / 10 ** n;

/* ---------- koppelpunten en capaciteit ---------- */
// welke partitie hoort bij welke map, via mountinfo van de container
function koppelpunten() {
  let tekst = '';
  try { tekst = fs.readFileSync(CFG.mountinfo, 'utf8'); } catch { return []; }
  const uit = [];
  for (const regel of tekst.split('\n')) {
    const [links, rechts] = regel.split(' - ');
    if (!rechts) continue;
    const l = links.split(' '), r = rechts.split(' ');
    const map = l[4].replace(/\\040/g, ' '), bron = r[1], type = r[0], alleenLezen = /(^|,)ro(,|$)/.test(l[5] || '');
    if (!bron || !bron.startsWith('/dev/')) continue;
    if (!CFG.mappen.some(m => map === m || map.startsWith(m + '/'))) continue;
    if (CFG.mappen.includes(map) && map !== '/DATA') continue;   // /media zelf is geen schijf
    uit.push({ map, bron, type, alleenLezen, schijf: ouderSchijf(bron) });
  }
  // een map die onder een andere gekoppelde map ligt (bijv. /DATA/AppData) niet dubbel tellen
  const zonderGenest = uit.filter(k => !uit.some(a => a !== k && a.bron === k.bron && k.map.startsWith(a.map + '/')));
  // dezelfde partitie kan op meerdere plekken in mountinfo staan (bind-mounts, subvolumes): elke bron maar één keer
  // voorkeur voor /DATA, anders de kortste map
  const perBron = new Map();
  for (const k of zonderGenest) {
    const eerder = perBron.get(k.bron);
    if (!eerder || (k.map === '/DATA' && eerder.map !== '/DATA') || (eerder.map !== '/DATA' && k.map.length < eerder.map.length)) perBron.set(k.bron, k);
  }
  return [...perBron.values()];
}
function ouderSchijf(bron) {
  const n = path.basename(bron);
  if (/^nvme\d+n\d+p\d+$/.test(n) || /^mmcblk\d+p\d+$/.test(n)) return '/dev/' + n.replace(/p\d+$/, '');
  if (/^[shv]d[a-z]+\d+$/.test(n)) return '/dev/' + n.replace(/\d+$/, '');
  try { // device-mapper, raid e.d.: via /sys de onderliggende schijf zoeken
    const s = fs.readdirSync(`/sys/class/block/${n}/slaves`);
    if (s.length) return ouderSchijf('/dev/' + s[0]);
  } catch {}
  return bron;
}
async function ruimteVan(map) {
  if (CFG.nepRuimte) { const n = JSON.parse(CFG.nepRuimte)[map]; if (n) return { totaal: n[0], vrij: n[1] }; }
  try { const s = await fsp.statfs(map); return { totaal: s.blocks * s.bsize, vrij: s.bavail * s.bsize }; } catch { return null; }
}

/* ---------- SMART ---------- */
// belangrijkste ATA-attributen: [naam, oordeel] — oordeel: 'nul' = elke waarde boven 0 is een signaal, 'info' = alleen tonen
const ATA = {
  1: ['Leesfouten (ruw)', 'info'], 3: ['Opstarttijd', 'info'], 4: ['Start/stop-teller', 'info'],
  5: ['Herplaatste sectoren', 'nul'], 7: ['Zoekfouten', 'info'], 9: ['Draaiuren', 'info'],
  10: ['Opstartpogingen', 'nul'], 12: ['Aan/uit-cycli', 'info'], 177: ['Slijtage', 'info'],
  183: ['Slechte blokken tijdens gebruik', 'nul'], 184: ['End-to-end-fouten', 'nul'], 187: ['Onherstelbare fouten', 'nul'],
  188: ['Time-outs van opdrachten', 'nul'], 190: ['Luchttemperatuur', 'info'], 192: ['Noodparkeringen', 'info'],
  193: ['Laadcycli kop', 'info'], 194: ['Temperatuur', 'info'], 196: ['Herplaatsingen', 'nul'],
  197: ['Wachtende sectoren', 'nul'], 198: ['Offline onherstelbaar', 'nul'], 199: ['CRC-fouten (kabel)', 'nul'],
  231: ['Resterende levensduur', 'info'], 233: ['Slijtage-indicator', 'info'], 241: ['Totaal geschreven', 'info'], 242: ['Totaal gelezen', 'info'],
};
// attributen waarvan elke waarde boven 0 een foutenteller is (voor de meldingen bij een stijging)
const TELLERS = Object.keys(ATA).map(Number).filter(id => ATA[id][1] === 'nul');

function soortVan(j) {
  if (j.device && /nvme/i.test(j.device.type || j.device.protocol || '')) return 'NVMe';
  if (j.rotation_rate === 0 || /ssd|solid/i.test(j.model_name || '')) return 'SSD';
  if (j.rotation_rate > 0) return 'HDD';
  return 'Schijf';
}
function laatsteZelftest(j) {
  const t = j.ata_smart_self_test_log && j.ata_smart_self_test_log.standard && j.ata_smart_self_test_log.standard.table;
  if (t && t.length) { const x = t[0]; return { ok: !!(x.status && x.status.passed), tekst: (x.type && x.type.string ? x.type.string.replace('Short offline', 'Kort').replace('Extended offline', 'Lang') + ': ' : '') + (x.status && x.status.passed ? 'geslaagd' : (x.status && x.status.string) || 'mislukt') + (x.lifetime_hours != null ? ` (bij ${x.lifetime_hours} uur)` : '') }; }
  const n = j.nvme_self_test_log && j.nvme_self_test_log.table;
  if (n && n.length) { const x = n[0]; const ok = x.self_test_result && x.self_test_result.value === 0; return { ok, tekst: ((x.self_test_code && x.self_test_code.string) || 'Zelftest').replace('Short', 'Kort').replace('Extended', 'Lang') + ': ' + (ok ? 'geslaagd' : (x.self_test_result && x.self_test_result.string) || 'mislukt') }; }
  return null;
}
function zelftestBezig(j) {
  const s = j && j.ata_smart_data && j.ata_smart_data.self_test && j.ata_smart_data.self_test.status;
  if (s && s.remaining_percent != null && s.value >= 240 && s.value <= 255) return { rest: s.remaining_percent };
  const n = j && j.nvme_self_test_log;
  if (n && n.current_self_test_operation && n.current_self_test_operation.value) return { rest: 100 - (n.current_self_test_completion_percent || 0) };
  return null;
}

/* ---------- meldingen: opvallende veranderingen, op de pagina weg te klikken ---------- */
function meld(d, niveau, tekst, sleutel) {
  const k = d.id + '|' + sleutel;
  if (meldingen.some(m => m.sleutel === k)) return;   // dezelfde melding nooit twee keer, ook niet als hij al is weggeklikt
  meldingen.unshift({ id: Date.now().toString(36) + crypto.randomBytes(3).toString('hex'), tijd: Date.now(), schijf: d.id, naam: d.naam, niveau, tekst, sleutel: k, weg: false });
  log(`Melding (${niveau}) ${d.naam}: ${tekst}`);
  stuurPush({ titel: 'Schijf ' + d.naam, tekst, url: '/#/schijf/' + d.id, tag: k }, niveau === 'fout' ? 'high' : 'normal');
}
// Web Push naar alle aangemelde apparaten (of één, bij `alleen`). Ongeldige aanmeldingen (404/410) worden opgeruimd.
async function stuurPush(bericht, urgentie = 'normal', alleen = null) {
  if (motor.SOCKET) { await motor.meld({ ...bericht, url: '/schijven/' + String(bericht.url || '').replace(/^\//, ''), urgent: urgentie === 'high' }); return { gelukt: 1, mislukt: 0, status: null }; }
  const lijst = alleen ? abonnementen.filter(a => a.endpoint === alleen) : abonnementen.slice();
  const uit = { gelukt: 0, mislukt: 0, status: null };
  let opgeruimd = false;
  await Promise.all(lijst.map(async a => {
    const r = await Push.verstuur(a, bericht, { sleutels: vapid, onderwerp: CFG.pushOnderwerp, urgentie });
    if (r.ok) { uit.gelukt++; return; }
    uit.mislukt++; uit.status = uit.status || r.status || r.fout;
    log(`Push mislukt (${a.apparaat}): ${r.status || r.fout}`);
    if (r.status === 404 || r.status === 410) { abonnementen = abonnementen.filter(x => x.endpoint !== a.endpoint); opgeruimd = true; }
  }));
  if (opgeruimd) schrijf('push.json', abonnementen);
  return uit;
}
function apparaatVan(ua) { ua = String(ua || ''); return /iPhone/.test(ua) ? 'iPhone' : /iPad/.test(ua) ? 'iPad' : /Android/.test(ua) ? 'Android' : /Windows/.test(ua) ? 'Windows' : /Mac/.test(ua) ? 'Mac' : /Linux/.test(ua) ? 'Linux' : 'Apparaat'; }
const ruwVan = (smart, id) => { const a = ((smart && smart.ata_smart_attributes && smart.ata_smart_attributes.table) || []).find(x => x.id === id); return a ? (a.raw ? a.raw.value : 0) : null; };
function vergelijk(d, oud) {
  const s = d.smart, o = oud.smart;
  if (!s || d.slaapt) return;
  const dag = new Date().toISOString().slice(0, 10);
  // alleen feiten die de schijf zelf meldt: een foutenteller stijgt, een kritieke waarschuwing, een mislukte zelftest
  if (o) for (const id of TELLERS) {
    const nu = ruwVan(s, id), was = ruwVan(o, id);
    if (nu != null && was != null && nu > was) meld(d, 'info', `${ATA[id][0]} gestegen van ${was} naar ${nu}.`, `attr${id}:${nu}`);
  }
  const nv = s.nvme_smart_health_information_log, onv = o && o.nvme_smart_health_information_log;
  if (nv && onv) {
    if (nv.media_errors > onv.media_errors) meld(d, 'info', `Mediafouten gestegen van ${onv.media_errors} naar ${nv.media_errors}.`, 'media:' + nv.media_errors);
    if (nv.critical_warning && !onv.critical_warning) meld(d, 'fout', 'De SSD meldt zelf een kritieke waarschuwing.', 'kritiek:' + dag);
  }
  const gefaald = x => !!(x && x.smart_status && x.smart_status.passed === false);
  if (gefaald(s) && !gefaald(o)) meld(d, 'fout', 'De schijf meldt zelf: S.M.A.R.T.-zelfbeoordeling gefaald.', 'smart:' + dag);
  const zt = laatsteZelftest(s), ozt = o ? laatsteZelftest(o) : null;
  if (zt && !zt.ok && (!ozt || ozt.tekst !== zt.tekst)) meld(d, 'fout', `Zelftest mislukt: ${zt.tekst}.`, 'zelftest:' + zt.tekst);
}

/* ---------- een controle van alle schijven ---------- */
let bezigMetControle = false;
async function controleer() {
  if (bezigMetControle) return;
  bezigMetControle = true;
  try {
    const scan = await draai(CFG.smartctl, ['--scan-open', '-j']);
    let lijst = [];
    try { lijst = JSON.parse(scan.uit).devices || []; } catch {}
    const kp = koppelpunten();
    const gezien = new Set();
    for (const dev of lijst) {
      const args = ['-a', '-j'];
      if (dev.type && dev.type !== 'scsi') args.push('-d', dev.type);
      if (instellingen.nietWekken) args.push('-n', 'standby');
      args.push(dev.name);
      const r = await draai(CFG.smartctl, args, { timeout: 60000 });
      let j = null; try { j = JSON.parse(r.uit); } catch {}
      if (!j) continue;
      // bit 1 = schijf kon niet worden geopend; met -n standby geeft een slapende schijf exitcode 2
      const slaapt = !!(j.smartctl && j.smartctl.messages || []).find(m => /STANDBY|SLEEP/i.test(m.string || '')) || (r.code & 2 && !j.model_name && !j.model_family);
      const serie = j.serial_number || null;
      // een slapende schijf geeft geen serienummer: dan de bekende schijf op hetzelfde apparaat gebruiken
      const bekend = !serie ? Object.values(schijven).find(x => x.apparaat === dev.name) : null;
      const id = bekend ? bekend.id : (serie || dev.name).replace(/[^A-Za-z0-9_-]/g, '');
      gezien.add(id);
      const oud = schijven[id] || {};
      const partities = [];
      for (const k of kp.filter(k => k.schijf === dev.name || k.schijf.replace(/n\d+$/, '') === dev.name)) {
        const r2 = await ruimteVan(k.map);
        partities.push({ map: k.map, naam: k.map === '/DATA' ? 'ZimaOS' : path.basename(k.map), bron: k.bron, type: k.type, alleenLezen: k.alleenLezen, ...(r2 || {}) });
      }
      const d = {
        id, apparaat: dev.name, partities: partities.length ? partities : (oud.partities || []),
        laatst: Date.now(), slaapt: !!slaapt,
      };
      if (slaapt && oud.smart) { d.smart = oud.smart; d.smartTijd = oud.smartTijd; }
      else if (!slaapt) { d.smart = j; d.smartTijd = Date.now(); }
      const s = d.smart || {};
      Object.assign(d, {
        model: s.model_name || oud.model || dev.name, familie: s.model_family || null, serie: s.serial_number || oud.serie || null,
        firmware: s.firmware_version || null, grootte: (s.user_capacity && s.user_capacity.bytes) || s.nvme_total_capacity || oud.grootte || null,
        soort: d.smart ? soortVan(s) : (oud.soort || 'Schijf'), toerental: s.rotation_rate || null,
        aansluiting: (s.interface_speed && s.interface_speed.current && s.interface_speed.current.string) || (s.nvme_pci_vendor ? 'PCIe' : null),
        uren: s.power_on_time ? s.power_on_time.hours : null, temp: s.temperature ? s.temperature.current : null,
        zelftest: zelftestBezig(s),
      });
      d.naam = instellingen.namen[id] || (partities[0] && partities[0].naam) || oud.naam || d.model;
      schijven[id] = d;
      vergelijk(d, oud);
      // geschiedenis
      const g = geschiedenis[id] || (geschiedenis[id] = { temp: [] });
      if (!slaapt && d.temp != null) g.temp.push([Date.now(), d.temp]);
    }
    // schijven die niet meer gevonden worden, blijven nog 7 dagen zichtbaar
    for (const id of Object.keys(schijven)) if (!gezien.has(id)) {
      if (!schijven[id].weg) meld(schijven[id], 'fout', 'De schijf wordt niet meer gevonden. Controleer of hij nog goed is aangesloten.', 'weg:' + schijven[id].laatst);
      schijven[id].weg = true; if (Date.now() - schijven[id].laatst > 7 * 86400000) delete schijven[id];
    }
    for (const id of gezien) delete schijven[id].weg;
    opruimen();
    laatsteControle = Date.now();
    schrijf('schijven.json', schijven); schrijf('geschiedenis.json', geschiedenis); schrijf('toestand.json', { laatsteControle });
    schrijf('meldingen.json', meldingen);
    log(`Controle klaar: ${gezien.size} schijven`);
  } catch (e) { log('Controle mislukt:', e.message); }
  finally { bezigMetControle = false; stuurLive(); }
}
function opruimen() {
  // weggeklikte meldingen 60 dagen onthouden (zodat ze niet terugkomen), daarna echt weg
  const mGrens = Date.now() - 60 * 86400000;
  meldingen = meldingen.filter(m => !m.weg || m.tijd >= mGrens).slice(0, 500);
  const grens = Date.now() - instellingen.bewaren * 86400000;
  for (const g of Object.values(geschiedenis)) { g.temp = g.temp.filter(p => p[0] >= grens); delete g.attr; }
}

/* ---------- zelftest ---------- */
async function startZelftest(id, soort) {
  const d = schijven[id]; if (!d) throw fout(404, 'Schijf niet gevonden');
  const args = ['-t', soort === 'lang' ? 'long' : 'short'];
  if (d.smart && d.smart.device && d.smart.device.type && d.smart.device.type !== 'scsi') args.push('-d', d.smart.device.type);
  args.push(d.apparaat);
  const r = await draai(CFG.smartctl, args);
  if (r.code & 1 || r.code & 4) throw fout(500, 'De zelftest kon niet worden gestart: ' + (r.fout || r.uit.split('\n').slice(-3).join(' ')).slice(0, 300));
  log(`Zelftest (${soort}) gestart op ${d.naam}`);
  setTimeout(controleer, 5000);
}

/* ---------- actuele snelheid: uit /proc/diskstats (alleen lezen, wekt geen schijf) ---------- */
let vorigeTeller = null, snelheid = {};   // snelheid: { schijfId: { lees, schrijf, bezet } } in bytes per seconde en % van de tijd bezig
function leesDiskstats() {
  let t; try { t = fs.readFileSync(CFG.diskstats, 'utf8'); } catch { return null; }
  const uit = {};
  for (const regel of t.split('\n')) {
    const v = regel.trim().split(/\s+/);
    if (v.length >= 13) uit[v[2]] = { gelezen: +v[5] * 512, geschreven: +v[9] * 512, ms: +v[12] };   // sectoren zijn hier altijd 512 bytes
  }
  return uit;
}
function meetSnelheid() {
  const nu = Date.now(), t = leesDiskstats();
  if (!t) return;
  const vorige = vorigeTeller; vorigeTeller = { t: nu, d: t };
  if (!vorige) return;
  const sec = (nu - vorige.t) / 1000; if (sec <= 0) return;
  const uit = {};
  for (const d of Object.values(schijven)) {
    const basis = path.basename(d.apparaat || '');
    // sda -> sda; nvme0 -> nvme0n1, nvme0n2, ...
    const namen = Object.keys(t).filter(n => n === basis || (/^nvme\d+$/.test(basis) && n.startsWith(basis + 'n') && /^\d+$/.test(n.slice(basis.length + 1))));
    let l = 0, s = 0, bezet = 0, aantal = 0;
    for (const naam of namen) {
      const a = t[naam], b = vorige.d[naam]; if (!b) continue;
      aantal++; l += Math.max(0, a.gelezen - b.gelezen); s += Math.max(0, a.geschreven - b.geschreven);
      bezet = Math.max(bezet, Math.max(0, a.ms - b.ms) / (sec * 10));
    }
    if (aantal) uit[d.id] = { lees: Math.round(l / sec), schrijf: Math.round(s / sec), bezet: Math.min(100, Math.round(bezet)) };
  }
  snelheid = uit;
}

/* ---------- live: de pagina krijgt elke 2 seconden de snelheid, en hoort het als een controle begint of klaar is ---------- */
const kijkers = new Set();
function stuurLive() { if (!kijkers.size) return; const data = JSON.stringify({ bezig: bezigMetControle, snelheid }); for (const res of kijkers) res.write(`data: ${data}\n\n`); }
setInterval(() => { meetSnelheid(); stuurLive(); }, 2000);

/* ---------- planning ---------- */
function volgendeGepland(vanaf = Date.now()) {
  const f = instellingen.frequentie; if (!f) return null;
  const nu = new Date(vanaf), middernacht = new Date(nu.getFullYear(), nu.getMonth(), nu.getDate()).getTime(), stap = f * 60000;
  return middernacht + (Math.floor((vanaf - middernacht) / stap) + 1) * stap;
}
let volgende = volgendeGepland();
setInterval(() => {
  if (volgende && Date.now() >= volgende) { volgende = volgendeGepland(); controleer(); }
  else if (Object.values(schijven).some(d => d.zelftest) && Date.now() - laatsteControle > 120000) controleer();   // zelftest volgen
}, 15000);

/* ---------- http ---------- */
function fout(status, bericht) { const e = new Error(bericht); e.status = status; return e; }
function stuurJson(res, status, data) { res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }); res.end(JSON.stringify(data)); }
async function body(req) {
  let n = 0; const delen = [];
  for await (const d of req) { n += d.length; if (n > 100000) throw fout(413, 'Te groot'); delen.push(d); }
  try { return delen.length ? JSON.parse(Buffer.concat(delen)) : {}; } catch { throw fout(400, 'Ongeldige gegevens'); }
}
const TYPES = { '.webmanifest': 'application/manifest+json', '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.json': 'application/json' };
// Wat de schijf zelf meldt, ongewogen: het eigen oordeel en de ruwe foutentellers. Geen eigen beoordeling.
function smartOordeel(s) { return s.smart_status ? (s.smart_status.passed ? 'PASSED' : 'FAILED') : null; }
//  HDD/SATA-SSD: attributen 5, 187, 197, 198; NVMe: mediafouten, kritieke waarschuwing, gebruikt en reserve
function tellersVan(s) {
  const n = s.nvme_smart_health_information_log;
  if (n) return [['Mediafouten', n.media_errors, ''], ['Kritieke waarschuwing', n.critical_warning, ''], ['Levensduur gebruikt', n.percentage_used, '%'], ['Reserve', n.available_spare, '%']]
    .filter(x => x[1] != null).map(([label, waarde, eenheid]) => ({ label, waarde, eenheid }));
  const t = (s.ata_smart_attributes && s.ata_smart_attributes.table) || [], NM = { 5: 'Herplaatst', 187: 'Onherstelbaar', 197: 'Wachtend', 198: 'Offline onherst.' };
  return t.filter(a => NM[a.id]).map(a => ({ label: NM[a.id], id: a.id, waarde: a.raw ? a.raw.value : 0, eenheid: '' }));
}
function samenvatting(d, smart) {
  const s = smart || {};
  return { smart: d.smart ? smartOordeel(s) : null, tellers: d.smart ? tellersVan(s) : null };
}
function schijfVoorApp(d, volledig) {
  const { smart, status: _oud1, controles: _oud2, ...rest } = d;
  const uit = { ...rest };
  uit.extra = samenvatting(d, smart);
  if (volledig) {
    uit.attributen = ((smart && smart.ata_smart_attributes && smart.ata_smart_attributes.table) || []).map(a => ({
      id: a.id, naam: ATA[a.id] ? ATA[a.id][0] : a.name.replace(/_/g, ' '), engels: a.name, waarde: a.value, slechtste: a.worst, drempel: a.thresh,
      ruw: a.raw ? a.raw.string : '', ruwGetal: a.raw ? a.raw.value : null, type: a.flags && a.flags.prefailure ? 'Pre-fail' : 'Old age', faalt: a.when_failed || '',
    }));
    uit.nvme = smart && smart.nvme_smart_health_information_log || null;
    uit.zelftesten = ((smart && smart.ata_smart_self_test_log && smart.ata_smart_self_test_log.standard && smart.ata_smart_self_test_log.standard.table) || []).slice(0, 10).map(x => ({ soort: x.type && x.type.string, ok: !!(x.status && x.status.passed), status: x.status && x.status.string, uren: x.lifetime_hours }))
      .concat(((smart && smart.nvme_self_test_log && smart.nvme_self_test_log.table) || []).slice(0, 10).map(x => ({ soort: x.self_test_code && x.self_test_code.string, ok: x.self_test_result && x.self_test_result.value === 0, status: x.self_test_result && x.self_test_result.string, uren: x.power_on_hours })));
    uit.temps = (geschiedenis[d.id] && geschiedenis[d.id].temp) || [];
    uit.ruw = smart || null;   // de volledige smartctl-uitvoer
  }
  return uit;
}
// systeemschijf eerst, daarna op naam; niet-gekoppelde schijven achteraan
const volgorde = d => d.partities.some(p => p.map === '/DATA') ? 0 : d.partities.length ? 1 : 2;
function statusVoorApp() {
  return {
    versie: VERSIE, instellingen, volgende, laatsteControle, bezig: bezigMetControle, gebruiker: CFG.gebruiker, snelheid, push: { aantal: abonnementen.length },
    meldingen: meldingen.filter(m => !m.weg).slice(0, 50).map(({ sleutel, weg, ...m }) => m),
    schijven: Object.values(schijven).sort((a, b) => volgorde(a) - volgorde(b) || String(a.naam).localeCompare(String(b.naam), 'nl', { numeric: true })).map(d => schijfVoorApp(d, false)),
  };
}
function getal(v, min, max, std) { const n = Number(v); return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : std; }

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, 'http://x');
    const p = url.pathname;
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'same-origin');
    if (!p.startsWith('/api/')) {
      const rel = p === '/' ? 'index.html' : decodeURIComponent(p).replace(/^\/+/, '');
      const abs = path.join(PUBLIEK, rel);
      if (!abs.startsWith(PUBLIEK + path.sep)) throw fout(404, 'Niet gevonden');
      const data = await fsp.readFile(abs).catch(() => null);
      if (!data) throw fout(404, 'Niet gevonden');
      res.writeHead(200, { 'Content-Type': TYPES[path.extname(abs)] || 'application/octet-stream', 'Cache-Control': ['index.html', 'sw.js', 'manifest.webmanifest'].includes(rel) ? 'no-cache' : 'public, max-age=3600' });
      return res.end(data);
    }
    const sleutel = req.method + ' ' + p;
    if (sleutel === 'POST /api/login') {
      const ip = req.headers['cf-connecting-ip'] || req.headers['x-forwarded-for'] || req.socket.remoteAddress;
      const pg = pogingen.get(ip) || { n: 0, tot: 0 };
      if (pg.tot > Date.now()) throw fout(429, 'Te veel pogingen. Probeer het over 10 minuten opnieuw.');
      const b = await body(req);
      if (!gelijk(b.gebruiker || '', CFG.gebruiker) || !gelijk(b.wachtwoord || '', CFG.wachtwoord)) {
        pg.n++; if (pg.n >= 8) { pg.tot = Date.now() + 600000; pg.n = 0; } pogingen.set(ip, pg);
        log('Mislukte inlogpoging vanaf', ip);
        throw fout(401, 'Gebruikersnaam of wachtwoord klopt niet');
      }
      pogingen.delete(ip);
      const t = crypto.randomBytes(32).toString('hex');
      sessies.set(t, { tot: Date.now() + SESSIE_DUUR }); bewaarSessies();
      res.setHeader('Set-Cookie', `disks_sessie=${t}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${SESSIE_DUUR / 1000}`);
      return stuurJson(res, 200, { ok: true });
    }
    const sessie = motor.SOCKET ? 'dashboard' : sessieVan(req);   // via de socket heeft het dashboard de login al gecontroleerd
    if (sleutel === 'GET /api/ik') return stuurJson(res, sessie ? 200 : 401, { ingelogd: !!sessie, versie: VERSIE });
    if (!sessie) throw fout(401, 'Niet ingelogd');
    if (req.method === 'POST' && req.headers['content-type'] && !/application\/json/.test(req.headers['content-type'])) throw fout(415, 'Alleen JSON');

    if (sleutel === 'POST /api/uitloggen') { sessies.delete(sessie); bewaarSessies(); res.setHeader('Set-Cookie', 'disks_sessie=; Path=/; Max-Age=0'); return stuurJson(res, 200, { ok: true }); }
    if (sleutel === 'GET /api/status') return stuurJson(res, 200, statusVoorApp());
    if (sleutel === 'GET /api/schijf') {
      const d = schijven[url.searchParams.get('id')]; if (!d) throw fout(404, 'Schijf niet gevonden');
      return stuurJson(res, 200, schijfVoorApp(d, true));
    }
    if (sleutel === 'POST /api/controleer') { controleer(); return stuurJson(res, 200, { ok: true }); }
    if (sleutel === 'POST /api/melding/weg') {
      const b = await body(req);
      for (const m of meldingen) if (b.alles || m.id === b.id) m.weg = true;
      schrijf('meldingen.json', meldingen); return stuurJson(res, 200, statusVoorApp());
    }
    if (sleutel === 'GET /api/push/sleutel') return stuurJson(res, 200, { publiek: Push.b64u(Push.publiekPunt(vapid.publiek)) });
    if (sleutel === 'POST /api/push/aanmelden') {
      const b = await body(req), a = b.abonnement || {};
      if (!Push.endpointToegestaan(String(a.endpoint || ''), CFG.pushTest)) throw fout(400, 'Deze pushdienst wordt niet ondersteund');
      const k = a.keys || {};
      try { if (Push.ub64(k.p256dh).length !== 65 || Push.ub64(k.auth).length !== 16) throw 0; } catch { throw fout(400, 'Ongeldige sleutels in de aanmelding'); }
      const nieuw = { endpoint: String(a.endpoint), keys: { p256dh: String(k.p256dh), auth: String(k.auth) }, sinds: Date.now(), apparaat: apparaatVan(req.headers['user-agent']) };
      abonnementen = abonnementen.filter(x => x.endpoint !== nieuw.endpoint).concat(nieuw).slice(-20);
      schrijf('push.json', abonnementen); log(`Push aangemeld: ${nieuw.apparaat}`);
      return stuurJson(res, 200, { ok: true, aantal: abonnementen.length });
    }
    if (sleutel === 'POST /api/push/afmelden') {
      const b = await body(req);
      abonnementen = abonnementen.filter(x => x.endpoint !== String(b.endpoint || ''));
      schrijf('push.json', abonnementen); log('Push afgemeld');
      return stuurJson(res, 200, { ok: true, aantal: abonnementen.length });
    }
    if (sleutel === 'POST /api/push/test') {
      const b = await body(req);
      if (!abonnementen.some(x => x.endpoint === String(b.endpoint || ''))) throw fout(404, 'Dit apparaat is niet aangemeld voor pushmeldingen');
      return stuurJson(res, 200, await stuurPush({ titel: 'Schijven', tekst: 'Testmelding: pushmeldingen werken op dit apparaat.', url: '/', tag: 'test' }, 'normal', String(b.endpoint)));
    }
    if (sleutel === 'POST /api/zelftest') { const b = await body(req); await startZelftest(String(b.id), b.soort === 'lang' ? 'lang' : 'kort'); return stuurJson(res, 200, { ok: true }); }
    if (sleutel === 'POST /api/instellingen') {
      const b = await body(req);
      const namen = {};
      for (const [k, v] of Object.entries(b.namen || {})) if (schijven[k] && String(v).trim()) namen[k] = String(v).trim().slice(0, 40);
      instellingen = {
        frequentie: [0, 1, 5, 15, 30, 60, 120, 360, 720, 1440].includes(+b.frequentie) ? +b.frequentie : instellingen.frequentie,
        nietWekken: b.nietWekken == null ? instellingen.nietWekken : !!b.nietWekken,
        namen, bewaren: getal(b.bewaren, 1, 365, instellingen.bewaren),
      };
      schrijf('instellingen.json', instellingen);
      for (const d of Object.values(schijven)) d.naam = namen[d.id] || (d.partities[0] && d.partities[0].naam) || d.model;
      volgende = volgendeGepland(); opruimen(); schrijf('schijven.json', schijven);
      log('Instellingen opgeslagen');
      return stuurJson(res, 200, statusVoorApp());
    }
    if (sleutel === 'GET /api/live') {
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
      res.write(`data: ${JSON.stringify({ bezig: bezigMetControle })}\n\n`);
      kijkers.add(res);
      const hart = setInterval(() => res.write(': hartslag\n\n'), 25000);
      req.on('close', () => { clearInterval(hart); kijkers.delete(res); });
      return;
    }
    throw fout(404, 'Onbekend verzoek');
  } catch (e) {
    if (!res.headersSent) stuurJson(res, e.status || 500, { fout: e.status ? e.message : 'Er ging iets mis op de server.' });
    if (!e.status) log('Onverwachte fout:', e.stack || e.message);
  }
});
motor.luister(server, CFG.poort, () => {
  log(`Schijven ${VERSIE} gestart, gegevens in ${CFG.data}`);
  draai(CFG.smartctl, ['--version']).then(r => { if (r.code) log('smartctl niet gevonden of niet bruikbaar:', r.fout); });
  controleer();
});
process.on('SIGTERM', () => process.exit(0));
