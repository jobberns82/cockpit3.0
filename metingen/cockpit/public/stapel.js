// Cockpit: de weergave "Onder elkaar" (sinds 2.1.0). Alle onderdelen uitklapbaar, met grafieken over 5 minuten, 1 uur of 24 uur.
// Gebruikt de hulpjes uit index.html (nl, esc, grafiek, bereik, laatste, ...).
'use strict';
var weergave = 'kolommen';
try { if (localStorage.getItem('cockpit_weergave') === 'stapel') weergave = 'stapel'; } catch {}
let appsH = null, appsGehaald = 0, getekend = 0, hovId = null, hovF = null;

const SECTIES = [['nu', 'Status'], ['cpu', 'CPU'], ['gpu', 'GPU'], ['ram', 'RAM'], ['net', 'Netwerk'], ['io', 'Disk I/O'], ['temp', 'Sensoren'], ['apps', 'Containers'], ['smart', 'SMART']];
let dicht = new Set(SECTIES.map(x => x[0]).filter(k => k !== 'nu'));     // bij het openen is alleen Status open
const CHEV = '<svg class="chev" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m6 9 6 6 6-6"/></svg>';
const procent = v => v == null ? '–' : nl(v, v < 10 ? 1 : 0) + '%';
const mib = v => v >= 1024 ? nl(v / 1024, 1) + ' GB' : nl(v, 0) + ' MB';

function bouwStapel() {
  const el = $('stapel'); if (el.firstChild) return;
  el.innerHTML = '<div class="sbalk"><div id="sBereik"></div><button class="knop" id="sAlles"></button></div>'
    + SECTIES.map(([k, t]) => `<section class="card sec" id="sec-${k}"><button class="seck" data-sec="${k}" aria-expanded="${!dicht.has(k)}"><h2>${t}</h2><span class="sam"></span>${CHEV}</button><div class="secb"${dicht.has(k) ? ' hidden' : ''}></div></section>`).join('');
  balk();
}
function balk() {
  if (!$('sBereik')) return;
  $('sBereik').innerHTML = bereikKnoppen();
  $('sAlles').textContent = dicht.size ? 'Alles uitklappen' : 'Alles inklappen';
}

/* een grafiek in de stapel: eigen breedte (scherpe tekst) en een eigen aanwijslijn */
function breedte(kol, tussen = 14, rand = 30) { const w = $('stapel').clientWidth - (innerWidth <= 640 ? 30 : 42); return Math.max(130, Math.floor((w - (kol - 1) * tussen) / kol) - rand); }
const kolommen = () => innerWidth > 900 ? 2 : 1;
function lijnG(id, titel, eenh, reeksen, max, fmt, o = {}) {
  const kol = o.kol || kolommen(), oud = hover, bron = bronVan(geschiedenis, kort, dagP);
  const top = typeof max === 'number' ? max : mooi(maxVan(bron, reeksen.map(r => p => { const v = waardeVan(r, p); return v == null ? null : v * (r.f || 1); })));
  hover = hovId === id ? hovF : null;
  const h = grafiek(titel, eenh, reeksen, bron, top, fmt, { w: o.w || breedte(kol, o.tussen, o.rand), h: o.h || 170, kort: o.kort, as: o.as, kaal: o.kaal });
  hover = oud;
  return `<div data-g="${esc(id)}">${h}</div>`;
}
const raster = (inhoud, kol = kolommen()) => `<div class="gg" style="--kol:${kol}">${inhoud.join('')}</div>`;
const heeft = f => bronVan(geschiedenis, kort, dagP).some(p => f(p) != null);

/* netwerk in bits: elke waarde met zijn eenheid (kbps, Mbps of Gbps) */
function netG(id, titel, reeksen) {
  const bron = bronVan(geschiedenis, kort, dagP), m = maxVan(bron, reeksen.map(r => p => waardeVan(r, p)));
  return lijnG(id, titel, '', reeksen, mooi(m), bits);
}

/* ---------- Nu: de actuele stand ---------- */
function nuInhoud(d) {
  const c = d.cpu, r = d.ram, g = d.gpu, n = d.net, s = d.schijven, a = d.apps, sys = d.systeem || {};
  const blok = (naar, titel, groot, onder, st = '') => `<button class="nu ${st}" data-naar="${naar}"><span>${titel}</span><b>${groot}</b><em>${onder || '&nbsp;'}</em></button>`;
  const stat = $('stat'), hoogste = stat.classList.contains('fout') ? 'fout' : stat.classList.contains('letop') ? 'letop' : '';
  const gs = gezondSamenvatting(s), temps = ((gez && gez.lijst) || []).filter(h => h.temp != null && !h.slaapt);
  const warmst = temps.sort((x, y) => y.temp - x.temp)[0], draaien = a ? a.filter(x => x.staat === 'running').length : null, p = a ? appsProbleem(a) : null;
  return `<div class="nugrid">${[
    blok(hoogste ? 'apps' : 'smart', 'Status', hoogste ? 'Let op' : 'Alles in orde', hoogste ? esc($('statTekst').textContent) : 'geen bijzonderheden', hoogste),
    blok('cpu', 'Uptime', sys.uptime != null ? duur(sys.uptime) : '–', esc(sys.host || '')),
    blok('cpu', 'CPU', c ? `${nl(c.totaal)}<small>%</small>` : '–', c ? [c.temp != null ? nl(c.temp) + ' °C' : '', c.load ? 'load ' + nl(c.load[0], 2) : ''].filter(Boolean).join(' · ') : '', c ? ergste(status(c.totaal, GRENS.cpu), status(c.temp, GRENS.temp)) : ''),
    blok('gpu', 'GPU', g && g.pct != null ? `${nl(g.pct)}<small>%</small>` : '–', g ? [g.temp != null ? nl(g.temp) + ' °C' : '', g.watt != null ? nl(g.watt, 1) + ' W' : ''].filter(Boolean).join(' · ') : 'geen GPU gevonden', g ? status(g.temp, GRENS.gtemp) : ''),
    blok('ram', 'RAM', r ? `${nl(r.pct)}<small>%</small>` : '–', r ? `${gb(r.gebruikt)} van ${gb(r.totaal)}` : '', r ? status(r.pct, GRENS.ram) : ''),
    blok('net', 'Download', n ? `<span class="in">↓ ${bits(n.in)}</span>` : '–', n && n.nic ? `${esc(n.nic.naam)} · ${link(n.nic.snelheid)}` : ''),
    blok('net', 'Upload', n ? `<span class="uit">↑ ${bits(n.uit)}</span>` : '–', n && n.tcp != null ? `${n.tcp} TCP-verbindingen` : ''),
    blok('io', 'Disk read', s ? `${snel(s.lezen)}<small>MB/s</small>` : '–', c && c.iowait != null ? `iowait ${procent(c.iowait)}` : ''),
    blok('io', 'Disk write', s ? `${snel(s.schrijven)}<small>MB/s</small>` : '–', s ? `drukste schijf ${nl(Math.max(0, ...s.lijst.map(x => x.bezet || 0)))}% util` : ''),
    blok('apps', 'Containers', a ? `${draaien}<small>van ${a.length} running</small>` : '–', p && p.fout.length + p.letop.length ? esc([...p.fout, ...p.letop].map(x => x.naam).join(', ')) : 'geen problemen', p ? (p.fout.length ? 'fout' : p.letop.length ? 'letop' : '') : ''),
    blok('smart', 'SMART', gs ? (gs.fout ? 'Probleem' : gs.letop ? 'Let op' : 'Gezond') : '–', gs ? gs.tekst : '', gs ? (gs.fout ? 'fout' : gs.letop ? 'letop' : '') : ''),
    blok('temp', 'Hoogste disk temp', warmst ? `${nl(warmst.temp)}<small>°C</small>` : '–', warmst ? esc(warmst.model) : ''),
  ].join('')}</div>`;
}

/* ---------- processor ---------- */
function cpuInhoud(d) {
  const kernen = (d.cpu && d.cpu.kernen) || [], kk = innerWidth > 1200 ? 6 : innerWidth > 700 ? 3 : 2;
  const g = [lijnG('cpu', 'CPU usage', '%', [{ k: 'cpu' }], 100),
    lijnG('cpuv', 'User / system', '%', [{ k: 'cu', naam: 'User' }, { k: 'cs', naam: 'System' }], null)];
  g.push(heeft(p => p.temp) ? lijnG('cput', 'CPU temp (package)', '°C', [{ k: 'temp' }], 100) : '');
  g.push(lijnG('load', 'Load average (1 min)', '', [{ k: 'load' }], null));
  if (heeft(p => p.pc)) g.push(lijnG('pc', 'CPU pressure (PSI)', '%', [{ k: 'pc' }], null));
  g.push(lijnG('proc', 'Processen / threads', '', [{ k: 'proc' }], null));
  let h = raster(g);
  if (kernen.length) h += `<div class="sh">Per core</div><div class="gg kernen" style="--kol:${kk}">${kernen.map((x, i) => lijnG('k' + i, `Core ${i + 1}${x.ghz ? ' · ' + nl(x.ghz, 2) + ' GHz' : ''}`, '%', [{ get: p => p.k ? p.k[i] : null }], 100, null, { kol: kk, tussen: 10, rand: 22, h: 82, kort: true })).join('')}</div>`;
  return h;
}
/* ---------- grafische chip ---------- */
function gpuInhoud(d) {
  const g = d.gpu; if (!g) return '<div class="leeg">Geen GPU gevonden.</div>';
  const l = [lijnG('gpu', 'GPU usage', '%', [{ k: 'gpu' }], 100)];
  if (heeft(p => p.gtemp)) l.push(lijnG('gt', 'GPU temp', '°C', [{ k: 'gtemp' }], 100));
  if (g.vramTotaal) l.push(lijnG('vram', `VRAM (van ${gb(g.vramTotaal)})`, '', [{ k: 'vram' }], Math.round(g.vramTotaal / 1048576), mib));
  if (heeft(p => p.gtt)) l.push(lijnG('gtt', `GTT${g.gttTotaal ? ' (van ' + gb(g.gttTotaal) + ')' : ''}`, '', [{ k: 'gtt' }], null, mib));
  if (heeft(p => p.gw)) l.push(lijnG('gw', 'Power draw', 'W', [{ k: 'gw' }], null));
  if (heeft(p => p.gf)) l.push(lijnG('gf', 'GPU clock', 'MHz', [{ k: 'gf' }], null));
  return raster(l);
}
/* ---------- geheugen ---------- */
function ramInhoud(d) {
  const r = d.ram; if (!r) return '<div class="leeg">Geen gegevens.</div>';
  const tot = r.totaal / 1024 ** 3;
  const l = [lijnG('ram', 'RAM usage', '%', [{ k: 'ram' }], 100),
    lijnG('rgb', `Used / cache (van ${gb(r.totaal)})`, 'GB', [{ k: 'rgb', naam: 'Used' }, { k: 'rcache', naam: 'Cache' }], Math.ceil(tot), v => nl(v, 1))];
  if (r.swapTotaal) l.push(lijnG('swap', `Swap (van ${gb(r.swapTotaal)})`, 'GB', [{ k: 'swap' }], null, v => nl(v, 2)));
  if (heeft(p => p.pm)) l.push(lijnG('pm', 'Memory pressure (PSI)', '%', [{ k: 'pm' }], null));
  return raster(l);
}
/* ---------- netwerk ---------- */
function netInhoud(d) {
  const n = d.net; if (!n) return '<div class="leeg">Geen gegevens.</div>';
  const l = [netG('rx', 'Download (RX)', [{ k: 'rx' }]), netG('tx', 'Upload (TX)', [{ get: p => p.tx }])];
  const max = n.nic && n.nic.snelheid;
  if (max) l.push(lijnG('vol', `Link utilization (${link(max)})`, '%', [{ get: p => p.rx == null ? null : Math.max(p.rx, p.tx || 0) / max * 100 }], null));
  if (heeft(p => p.tcp)) l.push(lijnG('tcp', 'TCP-verbindingen', '', [{ k: 'tcp' }], null));
  const nic = n.nic, rij = [['Interface', nic ? esc(nic.naam) + (nic.draadloos ? ' (wifi)' : '') : null], ['Link', nic ? link(nic.snelheid) + (nic.duplex === 'full' || nic.duplex === 'half' ? ' · ' + nic.duplex + ' duplex' : '') : null],
    ['RX sinds boot', n.totaal ? bytesTekst(n.totaal.rx) : null], ['TX sinds boot', n.totaal ? bytesTekst(n.totaal.tx) : null], ['Errors · drops', n.fouten != null ? `${nl(n.fouten)} · ${nl(n.gedropt)}` : null]];
  return raster(l) + `<div class="sh">Interface</div><div class="gezond"><div class="meta">${rij.filter(x => x[1]).map(([a, b]) => `<span>${a} <b>${b}</b></span>`).join('')}</div></div>`;
}
/* ---------- schijfactiviteit ---------- */
function ioInhoud(d) {
  const s = d.schijven; if (!s) return '<div class="leeg">Geen gegevens.</div>';
  const l = [lijnG('io', 'Throughput (alle disks)', 'MB/s', [{ k: 'dr', naam: 'Read' }, { k: 'dw', naam: 'Write' }], null),
    lijnG('iow', 'CPU iowait', '%', [{ k: 'iow' }], null)];
  if (heeft(p => p.pio)) l.push(lijnG('pio', 'I/O pressure (PSI)', '%', [{ k: 'pio' }], null));
  const alle = k => p => p.sch ? Object.values(p.sch).reduce((t, x) => t + ((x && x[k]) || 0), 0) : null;
  l.push(lijnG('ioall', 'IOPS (alle disks)', '', [{ get: alle('io') }], null));
  if (l.length < 4) l.splice(2, 1);
  let h = raster(l);
  for (const x of s.lijst) {
    const w = k => p => p.sch && p.sch[x.naam] ? p.sch[x.naam][k] : null, hz = gezondVoor(x), delen = hz && hz.partities ? hz.partities.filter(p => p.totaal) : [];
    const naam = delen.length === 1 ? delen[0].naam : x.naam;
    h += `<div class="sh"><span>${esc(naam)}</span><small>${esc(x.model || x.naam)} · ${esc(x.naam)} · ${esc(x.soort)} ${schijfGrootte(x.grootte)}</small></div>` + raster([
      lijnG('s' + x.naam, 'Read / write', 'MB/s', [{ get: w('r'), naam: 'Read' }, { get: w('w'), naam: 'Write' }], null),
      lijnG('b' + x.naam, 'Utilization', '%', [{ get: w('b') }], 100),
      lijnG('i' + x.naam, 'IOPS', '', [{ get: w('io') }], null),
      lijnG('m' + x.naam, 'Latency (await)', 'ms', [{ get: w('ms') }], null)]);
  }
  return h;
}
/* ---------- temperaturen en ventilatoren ---------- */
function tempInhoud(d) {
  const s = d.sensoren || { temp: [], fan: [] };
  const passend = n => innerWidth <= 640 ? 1 : innerWidth <= 1000 ? 2 : n % 4 === 0 ? 4 : n % 3 === 0 ? 3 : n <= 2 ? 2 : n % 2 === 0 ? 4 : 3;   // zo min mogelijk losse grafieken
  const maak = (lst, veld, eenh, max) => { const kol = passend(lst.length); return raster(lst.map(x => lijnG(veld + x.naam, esc(x.naam), eenh, [{ get: p => p[veld] ? p[veld][x.naam] : null }], max, null, { kol, h: 130, kort: true })), kol); };
  const schijven = ((d.schijven && d.schijven.lijst) || []).filter(x => heeft(p => p.sch && p.sch[x.naam] ? p.sch[x.naam].temp : null));
  let h = s.temp.length ? maak(s.temp, 'st', '°C', 100) : '<div class="leeg">De server meldt geen temperatuursensoren.</div>';
  if (schijven.length) h += '<div class="sh">Disk temps</div>' + raster(schijven.map(x => lijnG('t' + x.naam, `${esc(x.model || x.naam)} · ${esc(x.naam)}`, '°C', [{ get: p => p.sch && p.sch[x.naam] ? p.sch[x.naam].temp : null }], 80, null, { kol: 1, h: 130, kort: true })), 1);
  if (s.fan.length) h += '<div class="sh">Fans</div>' + maak(s.fan, 'sf', 'rpm', null);
  return h;
}
/* ---------- apps: gestapelde grafieken (de zes grootste en de rest) en een tabel ---------- */
const kleuren = {};     // per grafiek: een app houdt zijn kleur zolang hij bij de zes grootste hoort
function stapelG(id, titel, eenh, waarde, fmt, d) {
  const kol = kolommen(), W = breedte(kol), H = 200, PW = W - GL - GR, PH = H - GT - GB, span = BEREIK[bereik], t0 = venT0(), stap = STAP[bereik];
  const vakken = new Map(), series = [];
  for (const [naam, punten] of Object.entries(appsH.apps)) {
    const m = new Map(); let som = 0;
    for (const p of punten) { if (p.t < t0) continue; const v = waarde(p); if (v == null) continue; const k = Math.round(p.t / stap); m.set(k, v); vakken.set(k, true); som += v; }
    if (m.size) series.push({ naam, m, som });
  }
  const ks = [...vakken.keys()].sort((a, b) => a - b);
  if (ks.length < 2) return `<div class="gblok"><div class="gk">${titel}</div><div class="leeg">Nog geen geschiedenis.</div></div>`;
  series.sort((a, b) => b.som - a.som);
  const top = series.slice(0, 6), rest = series.slice(6), bezet = kleuren[id] || (kleuren[id] = new Map());
  for (const n of [...bezet.keys()]) if (!top.some(s => s.naam === n)) bezet.delete(n);
  for (const s of top) if (!bezet.has(s.naam)) bezet.set(s.naam, [1, 2, 3, 4, 5, 6].find(i => ![...bezet.values()].includes(i)));
  const lagen = top.map(s => ({ naam: s.naam, kl: `var(--s${bezet.get(s.naam)})`, v: ks.map(k => s.m.get(k) || 0) })).sort((a, b) => a.kl.localeCompare(b.kl));   // vaste kleurvolgorde
  if (rest.length) lagen.push({ naam: `Overige (${rest.length})`, kl: 'var(--so)', v: ks.map(k => rest.reduce((t, s) => t + (s.m.get(k) || 0), 0)) });
  const totaal = ks.map((_, i) => lagen.reduce((t, l) => t + l.v[i], 0)), max = mooi(Math.max(...totaal));
  const X = k => GL + Math.min(1, Math.max(0, (k * stap - t0) / span)) * PW, Y = v => GT + PH - Math.min(1, v / max) * PH;
  const onder = ks.map(() => 0);
  const vlakken = lagen.map(l => {
    const boven = l.v.map((v, i) => onder[i] + v);
    const pad = boven.map((v, i) => (i ? 'L' : 'M') + X(ks[i]).toFixed(1) + ' ' + Y(v).toFixed(1)).join('') + onder.map((v, i) => 'L' + X(ks[i]).toFixed(1) + ' ' + Y(v).toFixed(1)).reverse().join('') + 'Z';
    boven.forEach((v, i) => onder[i] = v);
    return `<path class="st" style="fill:${l.kl}" d="${pad}"/>`;
  }).join('');
  const as = ASSEN[bereik];
  const lijnen = asGetallen(max, H, W, Y, id === 'anet' || id === 'aram' ? fmt : v => asTekst(v) + (id === 'acpu' ? '%' : ''))
    + `<text x="${GL}" y="${H - 5}">${as[0]}</text><text x="${GL + PW / 2}" y="${H - 5}" text-anchor="middle">${as[1]}</text><text x="${GL + PW}" y="${H - 5}" text-anchor="end">${as[2]}</text>`;
  let kruis = '', tip = '', n = ks.length - 1;
  if (hovId === id && hovF != null) {
    const tH = t0 + hovF * span; n = ks.reduce((b, k, i) => Math.abs(k * stap - tH) < Math.abs(ks[b] * stap - tH) ? i : b, 0);
    const x = X(ks[n]);
    kruis = `<line class="kruis" x1="${x.toFixed(1)}" x2="${x.toFixed(1)}" y1="${GT}" y2="${GT + PH}"/>`;
    tip = `<div class="gtip" style="${hovF > 0.6 ? `right:calc(${((1 - x / W) * 100).toFixed(1)}% + 10px)` : `left:calc(${(x / W * 100).toFixed(1)}% + 10px)`}"><div class="m">${tijdTekst(ks[n] * stap)} · samen <b>${fmt(totaal[n])}</b></div>${lagen.map(l => `<div><span class="vk" style="background:${l.kl}"></span>${esc(l.naam)} <b>${fmt(l.v[n])}</b></div>`).reverse().join('')}</div>`;
  }
  const legenda = lagen.map(l => `<span><span class="vk" style="background:${l.kl}"></span>${esc(l.naam)} <b>${fmt(l.v[ks.length - 1])}</b></span>`).join('');
  return `<div data-g="${id}"><div class="gblok"><div class="gk">${titel}${eenh ? ' · ' + eenh : ''}</div><div class="legenda">${legenda}</div><div class="gw"><svg class="gr" viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(titel)}">${lijnen}${vlakken}${kruis}</svg>${tip}</div></div></div>`;
}
function appsInhoud(d) {
  const a = d.apps;
  if (!a) return '<div class="leeg">De apps konden niet worden uitgelezen via de Docker-socket.</div>';
  const som = (x, y) => x == null && y == null ? null : (x || 0) + (y || 0);
  let h = appsH && appsH.bereik === bereik ? raster([
    stapelG('acpu', 'CPU per container', '% van totaal', p => p.cpu, v => nl(v, v < 10 ? 1 : 0) + '%', d),
    stapelG('aram', 'RAM per container', '', p => p.ram == null ? null : p.ram / 1048576, mib, d),
    stapelG('anet', 'Netwerk I/O per container (RX + TX)', '', p => som(p.in, p.uit), bits, d),
    stapelG('aio', 'Disk I/O per container (read + write)', 'MB/s', p => som(p.lezen, p.schrijven), v => nl(v, v < 10 ? 1 : 0), d)]) : '<div class="leeg">Grafieken worden geladen…</div>';
  const rijen = [...a].sort(sorteer === 'naam' ? (x, y) => x.naam.localeCompare(y.naam) : (x, y) => (y[sorteer] || 0) - (x[sorteer] || 0) || (y.cpu || 0) - (x.cpu || 0));
  const lijntje = (naam, k) => { const v = ((appsH && appsH.apps[naam]) || []).map(p => p[k]).filter(v => v != null); return spark([v], Math.max(k === 'cpu' ? 2 : 1, ...v) * 1.05); };
  const tNu = d.tijd, kop = [['naam', 'Container'], ['cpu', 'CPU'], ['ram', 'RAM'], ['in', 'RX'], ['uit', 'TX'], ['lezen', 'Read'], ['schrijven', 'Write']];
  const cel = (x, k, cls = 'kolB') => x.hostnet && (k === 'in' || k === 'uit') ? `<td class="stil ${cls}" title="Gebruikt het netwerk van de server zelf">host</td>` : `<td class="${cls}">${k === 'in' || k === 'uit' ? bits(x[k]) : snel(x[k]) + '<span class="eenh">MB/s</span>'}</td>`;
  h += `<div class="atabel"><table><thead><tr>${kop.map(([k, t], i) => `<th class="${i > 2 ? 'kolB' : ''}${sorteer === k ? ' sort' : ''}"><button data-sort="${k}">${t}</button></th>`).join('')}<th class="kolB">Uptime</th></tr></thead><tbody>${rijen.map(x => { const ts = appToestand(x);
    return `<tr data-app="${esc(x.id)}" class="${x.staat === 'running' ? '' : 'gestopt'}"><td class="naam" title="${esc(x.naam)} · ${esc(ts.tekst)}"><span class="cdot ${ts.kl}"></span>${esc(x.naam)}</td><td>${lijntje(x.naam, 'cpu')}${x.cpu == null ? '–' : nl(x.cpu, 1) + '%'}</td><td>${lijntje(x.naam, 'ram')}${gb(x.ram)}</td>${cel(x, 'in')}${cel(x, 'uit')}${cel(x, 'lezen')}${cel(x, 'schrijven')}<td class="stil kolB">${x.staat === 'running' && x.startte ? duur((tNu - x.startte) / 1000) : '–'}</td></tr>`; }).join('')}</tbody></table></div><div class="voetregel">Klik op een container voor al zijn grafieken.</div>`;
  return h;
}
/* ---------- schijven en SMART ---------- */
function smartInhoud(d) {
  const s = d.schijven; if (!s || !s.lijst.length) return '<div class="leeg">Geen schijven gevonden.</div>';
  return `<div class="smartgrid">${s.lijst.map(x => { const h = gezondVoor(x), [tekst, kl] = h ? staatVan(h) : ['', ''], delen = h && h.partities ? h.partities.filter(p => p.totaal) : [];
    return `<div class="smart"><div class="ck"><b>${esc(delen.length === 1 ? delen[0].naam : x.model || x.naam)}</b>${h ? `<span class="chip ${kl}"><i></i><span>${tekst}</span></span>` : ''}</div><div class="sub">${esc(x.model || x.naam)} · ${esc(x.naam)} · ${esc(x.soort)} ${schijfGrootte(x.grootte)}</div>${gezondPaneel(x)}</div>`; }).join('')}</div>`;
}

/* ---------- samenvatting in de kop van elk onderdeel (ook als het is ingeklapt) ---------- */
function samenvatting(k, d) {
  const c = d.cpu, r = d.ram, g = d.gpu, n = d.net, s = d.schijven, a = d.apps, b = t => `<b>${t}</b>`;
  if (k === 'nu') return esc($('statTekst').textContent);
  if (k === 'cpu') return c ? `${b(nl(c.totaal) + '%')}${c.temp != null ? ' · ' + nl(c.temp) + ' °C' : ''}` : '';
  if (k === 'gpu') return g ? `${b(g.pct != null ? nl(g.pct) + '%' : '–')}${g.temp != null ? ' · ' + nl(g.temp) + ' °C' : ''}` : '';
  if (k === 'ram') return r ? `${b(nl(r.pct) + '%')} · ${gb(r.gebruikt)}` : '';
  if (k === 'net') return n ? `↓ ${b(bits(n.in))} · ↑ ${b(bits(n.uit))}` : '';
  if (k === 'io') return s ? `R ${b(snel(s.lezen))} · W ${b(snel(s.schrijven))} MB/s${c && c.iowait != null ? ' · iowait ' + procent(c.iowait) : ''}` : '';
  if (k === 'temp') { const t = d.sensoren && d.sensoren.temp; return t && t.length ? `hoogste ${b(nl(Math.max(...t.map(x => x.waarde))) + ' °C')}` : ''; }
  if (k === 'apps') return a ? `${b(a.filter(x => x.staat === 'running').length)} van ${a.length} running` : '';
  const gs = gezondSamenvatting(s); return gs ? gs.tekst : s ? s.lijst.length + ' schijven' : '';
}
const INHOUD = { nu: nuInhoud, cpu: cpuInhoud, gpu: gpuInhoud, ram: ramInhoud, net: netInhoud, io: ioInhoud, temp: tempInhoud, apps: appsInhoud, smart: smartInhoud };

function tekenStapel(alles) {
  if (weergave !== 'stapel' || !laatste) return;
  bouwStapel();
  const d = laatste, nuT = Date.now(), vol = alles || bereik === 'kort' || nuT - getekend >= 9500;   // grafieken over 1 en 24 uur hoeven niet elke 2 seconden
  if (vol) getekend = nuT;
  for (const [k] of SECTIES) {
    const sec = $('sec-' + k), sam = sec.querySelector('.sam'), t = samenvatting(k, d), body = sec.querySelector('.secb');
    if (sam.innerHTML !== t) sam.innerHTML = t;
    if (!dicht.has(k) && (vol || k === 'nu' || !body.firstChild)) zetHtml(body, INHOUD[k](d));
  }
}
async function stapelApps(nu) {
  if (weergave !== 'stapel' || dicht.has('apps') || $('app').hidden) return;
  if (!nu && Date.now() - appsGehaald < (bereik === 'dag' ? 55000 : 9000)) return;
  appsGehaald = Date.now(); const b = bereik;
  try { const j = await api('apps-geschiedenis?bereik=' + b); if (b === bereik) { appsH = j; tekenStapel(true); } } catch {}
}
function stapelBereik() { balk(); tekenStapel(true); stapelApps(true); }

function zetWeergave(w) {
  weergave = w; try { localStorage.setItem('cockpit_weergave', w); } catch {}
  document.querySelectorAll('#weergave button').forEach(b => b.classList.toggle('on', b.dataset.w === w));
  const stapel = w === 'stapel';
  $('stapel').hidden = !stapel; $('kolommen').hidden = stapel; $('kBereik').hidden = stapel; hovId = hovF = null;
  if (laatste) teken(laatste);
  bovenKnop();
  if (stapel && !$('app').hidden) { haalDag(); stapelBereik(); }
}
document.querySelectorAll('#weergave button').forEach(b => b.addEventListener('click', () => zetWeergave(b.dataset.w)));
$('stapel').addEventListener('click', e => {
  const bk = e.target.closest('[data-bereik]'), kop = e.target.closest('[data-sec]'), naar = e.target.closest('[data-naar]'), so = e.target.closest('[data-sort]'), app = e.target.closest('[data-app]');
  if (bk) zetBereik(bk.dataset.bereik);
  else if (e.target.closest('#sAlles')) { dicht = dicht.size ? new Set() : new Set(SECTIES.map(x => x[0])); for (const [k] of SECTIES) klap(k); balk(); tekenStapel(true); stapelApps(true); }
  else if (kop) { const k = kop.dataset.sec; dicht.has(k) ? dicht.delete(k) : dicht.add(k); klap(k); balk(); tekenStapel(true); if (k === 'apps') stapelApps(true); }
  else if (naar) { const k = naar.dataset.naar; dicht.delete(k); klap(k); balk(); tekenStapel(true); if (k === 'apps') stapelApps(true); const s = $('sec-' + k); window.scrollTo({ top: s.getBoundingClientRect().top + scrollY - 60, behavior: 'smooth' }); }
  else if (so) { sorteer = so.dataset.sort; bewaarApps(); tekenStapel(true); }
  else if (app) openVenster({ soort: 'app', id: app.dataset.app });
});
function klap(k) { const sec = $('sec-' + k); sec.querySelector('.seck').setAttribute('aria-expanded', !dicht.has(k)); sec.querySelector('.secb').hidden = dicht.has(k); }
/* aanwijzen in een grafiek: tijd en waarden */
let wachtHover = false;
function wijs(e) {
  const w = e.target.closest && e.target.closest('.gw'), blok = w && w.closest('[data-g]'); let id = null, f = null;
  if (blok) { const svg = w.querySelector('svg'), r = svg.getBoundingClientRect(), W = svg.viewBox.baseVal.width, x = (e.clientX - r.left) / r.width * W; f = (x - GL) / (W - GL - GR); if (f >= -0.02 && f <= 1.02) { id = blok.dataset.g; f = Math.min(1, Math.max(0, f)); } else f = null; }
  if (id === hovId && f === hovF) return;
  const oud = hovId; hovId = id; hovF = f;
  if (wachtHover) return;
  wachtHover = true; requestAnimationFrame(() => { wachtHover = false; const sec = (e.target.closest && e.target.closest('.sec')) || null; tekenSectie(sec); if (oud && oud !== hovId) tekenStapel(true); });
}
function tekenSectie(sec) { if (!sec || !laatste) { tekenStapel(true); return; } const k = sec.id.slice(4); if (!dicht.has(k)) zetHtml(sec.querySelector('.secb'), INHOUD[k](laatste)); }
$('stapel').addEventListener('pointermove', wijs);
$('stapel').addEventListener('pointerdown', wijs);
$('stapel').addEventListener('pointerleave', () => { if (hovId) { hovId = hovF = null; tekenStapel(true); } });
/* knop Naar boven: pas zichtbaar als je een stuk naar beneden bent */
const bovenKnop = () => { $('naarBoven').hidden = weergave !== 'stapel' || scrollY < 400; };
addEventListener('scroll', bovenKnop, { passive: true });
$('naarBoven').addEventListener('click', () => window.scrollTo({ top: 0, behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' }));
let maatTimer = null;
addEventListener('resize', () => { clearTimeout(maatTimer); maatTimer = setTimeout(() => tekenStapel(true), 150); });
zetWeergave(weergave);
