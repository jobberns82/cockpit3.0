// Cockpit: de weergave "Kolommen" (sinds 2.2.0 in dezelfde stijl als Onder elkaar). Boven: Systeem, CPU, GPU, RAM. Onder: links Netwerk, Disk I/O, Sensoren en SMART, rechts Containers (even hoog, één lijst).
// Gebruikt de hulpjes uit index.html en stapel.js (nl, esc, lijnG, bits, seg, appToestand, ...).
'use strict';
const BOVEN = ['sys', 'cpu', 'gpu', 'ram'];
const LINKS = ['net', 'io', 'temp', 'smart'];                             // het blok linksonder, even hoog als Containers
const VAKKEN = [...BOVEN, ...LINKS, 'apps'];
const OPENT = { cpu: 'cpu', gpu: 'gpu', ram: 'ram', net: 'net', io: 'schijven', smart: 'schijven', sys: 'systeem' };
let kRij = 340, kRij2 = 340, kHov = null;

function bouwKolommen() {
  const el = $('kolommen'); if (el.firstChild) return;
  const vak = k => `<section class="card kt kt-${k}" id="kt-${k}"${OPENT[k] ? ` data-open="${OPENT[k]}" role="button" tabindex="0" title="Klik voor details"` : ''}></section>`;
  el.innerHTML = '<div class="kbalk" id="kBereik"></div><div class="kgrid" id="kgrid">' + BOVEN.map(vak).join('') + `<div class="klinks">${LINKS.map(vak).join('')}</div>` + vak('apps') + '</div>';
}
const kAantal = () => innerWidth > 1250 ? 4 : innerWidth > 640 ? 2 : 1;
const APPS_KOP = 70, APPS_RIJ = 20;
function kMaten() {   // lage vakken (sinds 2.2.4): de hoogte loopt iets mee met het venster
  kRij = Math.round(Math.min(380, Math.max(320, innerHeight * 0.34)));
  const n = (laatste && laatste.apps && laatste.apps.length) || 0;
  kRij2 = Math.max(kRij, Math.ceil((APPS_KOP + n * APPS_RIJ - 14) / 2));    // bij veel containers groeien de vakken ernaast mee
  $('kgrid').style.setProperty('--rij', kRij + 'px');
}
function kGrafiek(id, reeksen, max, fmt, as, rij = kRij) {
  const n = kAantal(), w = Math.max(200, Math.floor(($('kgrid').clientWidth - (n - 1) * 14) / n) - 34);
  const m = typeof max === 'number' ? max : mooi(maxVan(bronVan(geschiedenis, kort, dagP), reeksen.map(r => p => waardeVan(r, p))));
  return lijnG('kol-' + id, id, '', reeksen, m, fmt, { w, h: n === 1 ? 128 : Math.max(96, rij - 196), kaal: true, as });
}
const kKop = (titel, rechts, cls = '') => `<div class="kk"><h2>${titel}</h2><small class="${cls}" title="${rechts.replace(/<[^>]*>/g, '')}">${rechts}</small></div>`;
const kFeiten = l => `<dl class="kf">${l.map(([a, b]) => `<div><dt>${a}</dt><dd title="${String(b ?? '–').replace(/<[^>]*>/g, '')}">${b ?? '–'}</dd></div>`).join('')}</dl>`;
const kGroot = (w, eenh, cls = '') => `<b class="${cls}">${w}${eenh ? `<small>${eenh}</small>` : ''}</b>`;
const kAs = v => nl(v) + '%';
const kPct = v => v == null ? '–' : nl(v, v < 10 ? 1 : 0) + '%';

const KVAK = {
  cpu(d) {
    const c = d.cpu, sys = d.systeem || {}, k = (c && c.kernen) || [];
    const naam = (sys.cpuNaam || '').replace(/\(R\)|\(TM\)| with Radeon Graphics| Processor|AMD |Intel |\d+-Core/g, '').trim();
    return { st: c ? ergste(status(c.totaal, GRENS.cpu), status(c.temp, GRENS.temp)) : '', html: kKop('CPU', esc(naam))
      + `<div class="kw">${kGroot(c ? nl(c.totaal) : '–', '%')}<span class="${c ? status(c.temp, GRENS.temp) : ''}">${c && c.temp != null ? nl(c.temp) + ' °C' : ''}</span></div>`
      + (k.length ? `<div class="kkern" style="--n:${k.length}">${k.map((x, i) => `<span title="Core ${i + 1}: ${nl(x.pct)}%">${seg(x.pct, status(x.pct, GRENS.cpu), 8)}</span>`).join('')}</div>` : seg(c && c.totaal, c ? status(c.totaal, GRENS.cpu) : '', 36))
      + kGrafiek('cpu', [{ k: 'cpu' }], 100, kPct, kAs)
      + kFeiten([['Load', c && c.load ? nl(c.load[0], 2) : null], ['User', c ? kPct(c.gebruiker) : null], ['System', c ? kPct(c.systeem) : null],
        ['iowait', c ? kPct(c.iowait) : null], ['Processen', c && c.processen], ['Uptime', sys.uptime != null ? duur(sys.uptime) : null]]) };
  },
  gpu(d) {
    const g = d.gpu; if (!g) return { st: '', html: kKop('GPU', '') + '<div class="leeg">Geen GPU gevonden.</div>' };
    return { st: ergste(status(g.pct, GRENS.gpu), status(g.temp, GRENS.gtemp)), html: kKop('GPU', esc(g.naam || ''))
      + `<div class="kw">${kGroot(g.pct != null ? nl(g.pct) : '–', '%')}<span class="${status(g.temp, GRENS.gtemp)}">${g.temp != null ? nl(g.temp) + ' °C' : ''}</span></div>`
      + seg(g.pct, status(g.pct, GRENS.gpu), 36) + kGrafiek('gpu', [{ k: 'gpu' }], 100, kPct, kAs)
      + kFeiten([['Power', g.watt != null ? nl(g.watt, 1) + ' W' : null], ['Clock', g.mhz != null ? nl(g.mhz) + ' MHz' : null], ['Temp', g.temp != null ? nl(g.temp) + ' °C' : null],
        ['VRAM', g.vramGebruikt != null ? gb(g.vramGebruikt) : null], ['VRAM max', g.vramTotaal ? gb(g.vramTotaal) : null], ['GTT', g.gttGebruikt != null ? gb(g.gttGebruikt) : null]]) };
  },
  ram(d) {
    const r = d.ram, dr = d.druk || {};
    return { st: r ? status(r.pct, GRENS.ram) : '', html: kKop('RAM', r ? gb(r.totaal) : '')
      + `<div class="kw">${kGroot(r ? nl(r.pct) : '–', '%')}<span>${r ? gb(r.gebruikt) : ''}</span></div>`
      + seg(r && r.pct, r ? status(r.pct, GRENS.ram) : '', 36) + kGrafiek('ram', [{ k: 'ram' }], 100, kPct, kAs)
      + kFeiten([['Used', r ? gb(r.gebruikt) : null], ['Available', r ? gb(r.totaal - r.gebruikt) : null], ['Cache', r ? gb(r.cache) : null],
        ['Swap', r ? (r.swapTotaal ? gb(r.swapGebruikt) : 'geen') : null], ['Swap max', r && r.swapTotaal ? gb(r.swapTotaal) : null], ['PSI', dr.geheugen != null ? kPct(dr.geheugen) : null]]) };
  },
  net(d) {
    const n = d.net, nic = n && n.nic, gebruik = nic && nic.snelheid && n ? Math.max(n.in, n.uit) / nic.snelheid * 100 : null;
    return { st: '', html: kKop('Netwerk', nic ? esc(nic.naam) + ' · ' + link(nic.snelheid) : '')
      + `<div class="kw duo2">${kGroot('↓ ' + (n ? bits(n.in) : '–'), '', 'in')}${kGroot('↑ ' + (n ? bits(n.uit) : '–'), '', 'uit')}</div>`
      + seg(n ? gebruik || 0 : null, 'neutraal', 36) + kGrafiek('net', [{ k: 'rx', naam: 'RX' }, { k: 'tx', naam: 'TX' }], null, bits, undefined, kRij2)
      + kFeiten([['Util', gebruik != null ? nl(gebruik, 1) + '%' : null], ['TCP', n && n.tcp], ['Duplex', nic && /full|half/.test(nic.duplex || '') ? nic.duplex : null],
        ['RX boot', n && n.totaal ? bytesTekst(n.totaal.rx) : null], ['TX boot', n && n.totaal ? bytesTekst(n.totaal.tx) : null], ['Err · drop', n && n.fouten != null ? n.fouten + ' · ' + n.gedropt : null]]) };
  },
  io(d) {
    const s = d.schijven, c = d.cpu, dr = d.druk || {}, l = (s && s.lijst) || [];
    const druk = l.length ? l.reduce((a, x) => (x.bezet || 0) > (a.bezet || 0) ? x : a) : null, som = l.reduce((t, x) => t + (x.iops || 0), 0), ms = Math.max(0, ...l.map(x => x.ms || 0));
    const naam = x => { const h = gezondVoor(x), p = h && h.partities ? h.partities.filter(y => y.totaal) : []; return p.length === 1 ? p[0].naam : x.naam; };
    return { st: druk ? status(druk.bezet, GRENS.bezet) : '', html: kKop('Disk I/O', s ? 'MB/s' : '')
      + `<div class="kw duo2">${kGroot('R ' + (s ? snel(s.lezen) : '–'), '', 'in')}${kGroot('W ' + (s ? snel(s.schrijven) : '–'), '', 'uit')}</div>`
      + seg(druk ? druk.bezet : null, druk ? status(druk.bezet, GRENS.bezet) || 'neutraal' : '', 36)
      + kGrafiek('io', [{ k: 'dr', naam: 'Read' }, { k: 'dw', naam: 'Write' }], null, v => snel(v) + ' MB/s', asTekst, kRij2)
      + kFeiten([['iowait', c ? kPct(c.iowait) : null], ['Util', druk ? kPct(druk.bezet) : null], ['Drukste', druk && druk.bezet >= 1 ? esc(naam(druk)) : '–'],
        ['IOPS', s ? nl(som) : null], ['Latency', s ? nl(ms, 1) + ' ms' : null], ['PSI', dr.schijf != null ? kPct(dr.schijf) : null]]) };
  },
  smart(d) {
    const s = d.schijven, gs = gezondSamenvatting(s), st = gs ? (gs.fout ? 'fout' : gs.letop ? 'letop' : '') : '';
    if (!s || !s.lijst.length) return { st: '', html: kKop('SMART', '') + '<div class="leeg">Geen schijven gevonden.</div>' };
    const kop = '<div class="kshead"><span>Schijf</span><span>Bezet</span><span>Temp</span><span>Status</span></div>';
    return { st, html: kKop('SMART', gs ? gs.tekst : s.lijst.length + ' schijven', st) + `<div class="kschijven">${kop}${s.lijst.map(x => {
      const h = gezondVoor(x), [tekst, kl] = h ? staatVan(h) : ['', ''], delen = h && h.partities ? h.partities.filter(p => p.totaal) : [];
      const totaal = delen.reduce((t, p) => t + p.totaal, 0), vrij = delen.reduce((t, p) => t + p.vrij, 0), pct = totaal ? (totaal - vrij) / totaal * 100 : null, vol = pct == null ? '' : status(pct, RUIMTE);
      const titel = delen.length === 1 ? delen[0].naam : (x.model || x.naam), temp = h && h.temp != null && !h.slaapt ? nl(h.temp) + ' °C' : '–';
      return `<div class="ksch" data-schijf="${esc(x.naam)}" role="button" tabindex="0" title="${esc(x.model || x.naam)} · klik voor SMART en gezondheid"><b>${esc(titel)}</b><span class="num ${vol}">${pct == null ? '–' : nl(pct) + '%'}</span><span class="num">${temp}</span>${h ? `<span class="chip ${kl}"><i></i><span>${tekst}</span></span>` : '<span class="num">–</span>'}</div>`;
    }).join('')}</div>` };
  },
  temp(d) {
    const c = d.cpu, g = d.gpu, sens = d.sensoren || { temp: [], fan: [] };
    const kort1 = n => { const [chip, ...rest] = String(n).split(' · '); return rest.join(' · ') || chip; };
    const schijven = ((gez && gez.lijst) || []).filter(h => h.temp != null && !h.slaapt).map(h => {
      const p = h.partities ? h.partities.filter(y => y.totaal) : []; return [p.length === 1 ? p[0].naam : h.model || h.sleutel, h.temp]; }).sort((x, y) => y[1] - x[1]).map(([n, t]) => [esc(n), nl(t) + ' °C']);
    const overig = (sens.temp || []).filter(x => !/^(k10temp|amdgpu|coretemp)/.test(x.naam)).map(x => [esc(kort1(x.naam)), nl(x.waarde) + ' °C']);
    const fans = (sens.fan || []).map(x => [esc(kort1(x.naam).replace('ventilator', 'Fan')), nl(x.waarde) + ' rpm']);
    const rest = [...fans.slice(0, 2), ...overig].slice(0, 3);
    const feiten = [...schijven.slice(0, 6 - rest.length), ...rest];
    for (const x of [...schijven.slice(6 - rest.length), ...overig, ...fans]) if (feiten.length < 6 && !feiten.some(f => f[0] === x[0])) feiten.push(x);
    const bron = bronVan(geschiedenis, kort, dagP), max = k => { const m = maxVan(bron, [k]); return m ? nl(m) + ' °C' : null; };
    for (const x of [['CPU max', max('temp')], ['GPU max', max('gtemp')]]) if (feiten.length < 6) feiten.push(x);
    const alle = [c && c.temp, g && g.temp, ...(sens.temp || []).map(x => x.waarde), ...((gez && gez.lijst) || []).filter(h => !h.slaapt).map(h => h.temp)].filter(v => v != null);
    const hoogste = alle.length ? Math.max(...alle) : null, st = ergste(c ? status(c.temp, GRENS.temp) : '', g ? status(g.temp, GRENS.gtemp) : '');
    return { st, html: kKop('Sensoren', hoogste != null ? 'hoogste ' + nl(hoogste) + ' °C' : '')
      + `<div class="kw duo2">${kGroot('CPU ' + (c && c.temp != null ? nl(c.temp) + '°' : '–'), '', 'in')}${kGroot('GPU ' + (g && g.temp != null ? nl(g.temp) + '°' : '–'), '', 'uit')}</div>`
      + seg(hoogste, st || 'neutraal', 36)
      + kGrafiek('temp', [{ k: 'temp', naam: 'CPU' }, { k: 'gtemp', naam: 'GPU' }], 100, v => nl(v) + ' °C', v => nl(v) + '°', kRij2)
      + kFeiten(feiten) };
  },
  sys(d) {
    const s = d.systeem || {}, r = d.ram, g = d.gpu, nic = d.net && d.net.nic, sch = d.schijven;
    const rijen = [['server', 'Server', s.host], ['klok', 'Uptime', s.uptime != null ? duur(s.uptime) : null],
      ['cpu', 'CPU', s.cpuNaam && s.cpuNaam.replace(/\(R\)|\(TM\)| with Radeon Graphics| Processor|AMD |Intel |\d+-Core/g, '').trim()],
      ['kernen', 'Cores', s.kernen ? `${s.kernen} cores · ${s.draden} threads` : s.draden ? `${s.draden} threads` : null], ['ram', 'RAM', r ? gb(r.totaal) : null], ['gpu', 'GPU', g ? g.naam || 'GPU' : null],
      ['nic', 'NIC', nic ? `${nic.naam} · ${link(nic.snelheid)}` : null], ['schijf', 'Opslag', sch && sch.lijst.length ? `${sch.lijst.length} disks · ${schijfGrootte(sch.lijst.reduce((t, x) => t + (x.grootte || 0), 0))}` : null],
      ['bord', 'Board', s.moederbord], ['bord', 'BIOS', s.bios], ['kernel', 'Kernel', s.kernel]].filter(x => x[2]);
    return { st: '', html: kKop('Systeem', '') + `<dl class="ksys">${rijen.map(([i, a, b]) => `<div>${ico(i)}<dt>${a}</dt><dd title="${esc(b)}">${esc(b)}</dd></div>`).join('')}</dl>` };
  },
  apps(d) {
    const a = d.apps;
    const knop = `<button class="schakel${verberg ? ' on' : ''}" id="filter" title="Containers die bijna niets doen verbergen"><i></i>Kleine waarden verbergen</button>`;
    const kop = t => `<div class="kk"><h2>Containers</h2><small>${t}</small>${a ? knop : ''}</div>`;
    if (!a) return { st: '', html: kop('') + `<div class="leeg">${d.appsFout === 'geen-socket'
      ? 'De cijfers per container zijn nog niet beschikbaar. Koppel in de compose de Docker-socket alleen-lezen:<br><code>/var/run/docker.sock:/var/run/docker.sock:ro</code>'
      : 'De containers konden niet worden uitgelezen via Docker.'}</div>` };
    let rijen = [...a];
    if (verberg) rijen = rijen.filter(x => ['warn', 'bad'].includes(appToestand(x).kl) || (sorteer === 'ram' ? (x.ram || 0) >= 50 * 1024 ** 2 : bezig(x)));
    const kolKop = [['naam', 'Naam'], ['cpu', 'CPU'], ['ram', 'RAM'], ['in', 'RX'], ['uit', 'TX'], ['lezen', 'Read'], ['schrijven', 'Write']];
    const op = kolKop.some(([k]) => k === sorteer) ? sorteer : 'cpu', w = x => x[op] || 0;      // zelfde sorteerkeuze als bij Onder elkaar
    rijen.sort(op === 'naam' ? (x, y) => x.naam.localeCompare(y.naam) : (x, y) => w(y) - w(x) || (y.cpu || 0) - (x.cpu || 0));
    const maxCpu = Math.max(2, ...a.map(x => x.cpu || 0));
    const net = (x, k) => x.hostnet ? '<td class="stil" title="Gebruikt het netwerk van de server zelf">host</td>' : `<td class="${x[k] == null || x[k] < 0.05 ? 'stil' : ''}">${bits(x[k])}</td>`;
    const schijf = (x, k) => `<td class="rw ${x[k] == null || x[k] < 0.01 ? 'stil' : ''}">${x[k] == null ? '–' : snel(x[k]) + '<small>MB/s</small>'}</td>`;
    const rij = x => { const ts = appToestand(x);
      return `<tr data-app="${esc(x.id)}" class="${x.staat === 'running' ? '' : 'gestopt'}" style="--w:${x.cpu ? (x.cpu / maxCpu * 100).toFixed(1) : 0}%"><td class="naam" title="${esc(x.naam)} · ${esc(ts.tekst)}"><span class="cdot ${ts.kl}"></span>${esc(x.naam)}</td><td>${x.cpu == null ? '–' : nl(x.cpu, 1) + '%'}</td><td>${gb(x.ram)}</td>${net(x, 'in')}${net(x, 'uit')}${schijf(x, 'lezen')}${schijf(x, 'schrijven')}</tr>`; };
    const tabel = `<table><thead><tr>${kolKop.map(([k, t]) => `<th class="${op === k ? 'sort' : ''}"><button data-sort="${k}">${t}</button></th>`).join('')}</tr></thead><tbody>${rijen.map(rij).join('')}</tbody></table>`;
    const draaien = a.filter(x => x.staat === 'running').length, weg = a.length - rijen.length, p = appsProbleem(a);
    return { st: p.fout.length ? 'fout' : p.letop.length ? 'letop' : '', html: kop(`${draaien} van ${a.length} running${weg ? ` · ${weg} verborgen` : ''}`)
      + (rijen.length ? `<div class="ktabel" style="--rh:${Math.max(APPS_RIJ, Math.min(24, Math.floor((2 * kRij2 + 14 - APPS_KOP) / rijen.length)))}px">${tabel}</div>` : '<div class="leeg">Op dit moment is geen enkele container merkbaar bezig.</div>') };
  },
};

let kGetekend = 0;
function tekenKolommen(alles) {
  if (weergave !== 'kolommen' || !laatste) return;
  bouwKolommen(); kMaten();
  const knoppen = bereikKnoppen(); zetHtml($('kBereik'), knoppen);
  for (const k of VAKKEN) {
    const el = $('kt-' + k), uit = KVAK[k](laatste);
    el.dataset.st = uit.st; zetKaart(el, uit.html);
  }
}
function zetKaart(el, html) {   // alleen tekenen als er iets verandert; toetsenbordfocus binnen het vak blijft staan
  if (html === el.dataset.html) return;
  const ae = document.activeElement, fk = ae && el.contains(ae) && ae !== el ? ['schijf', 'sort', 'app'].find(k => ae.dataset[k] != null) : null, fv = fk ? ae.dataset[fk] : null;
  el.innerHTML = html; el.dataset.html = html;
  if (fk) { const f = el.querySelector(`[data-${fk}="${CSS.escape(fv)}"]`); if (f) f.focus({ preventScroll: true }); }
}
function kKlik(e) {
  const bk = e.target.closest('[data-bereik]'), so = e.target.closest('[data-sort]'), app = e.target.closest('[data-app]'), sch = e.target.closest('[data-schijf]'), open = e.target.closest('[data-open]');
  if (bk) zetBereik(bk.dataset.bereik);
  else if (e.target.closest('#filter')) { verberg = !verberg; bewaarApps(); tekenKolommen(); }
  else if (so) { sorteer = so.dataset.sort; bewaarApps(); tekenKolommen(); }
  else if (app) openVenster({ soort: 'app', id: app.dataset.app });
  else if (sch) openVenster({ soort: 'schijf', naam: sch.dataset.schijf });
  else if (open) openVenster({ soort: open.dataset.open });
}
$('kolommen').addEventListener('click', kKlik);
$('kolommen').addEventListener('keydown', e => {   // vakken en schijfregels zijn met het toetsenbord te openen
  if ((e.key === 'Enter' || e.key === ' ') && e.target.matches('[role="button"]')) { e.preventDefault(); e.target.click(); }
});
function kWijs(e) {   // aanwijzen in een grafiek: tijd en waarden
  const w = e.target.closest && e.target.closest('.gw'), blok = w && w.closest('[data-g]'); let id = null, f = null;
  if (blok) { const svg = w.querySelector('svg'), r = svg.getBoundingClientRect(), W = svg.viewBox.baseVal.width, x = (e.clientX - r.left) / r.width * W; f = (x - GL) / (W - GL - GR); if (f >= -0.02 && f <= 1.02) { id = blok.dataset.g; f = Math.min(1, Math.max(0, f)); } else f = null; }
  if (id === hovId && f === hovF) return;
  hovId = id; hovF = f;
  if (kHov) return;
  kHov = requestAnimationFrame(() => { kHov = null; tekenKolommen(); });
}
$('kolommen').addEventListener('pointermove', kWijs);
$('kolommen').addEventListener('pointerdown', kWijs);
$('kolommen').addEventListener('pointerleave', () => { if (hovId) { hovId = hovF = null; tekenKolommen(); } });
let kTimer = null;
addEventListener('resize', () => { clearTimeout(kTimer); kTimer = setTimeout(() => tekenKolommen(), 150); });
