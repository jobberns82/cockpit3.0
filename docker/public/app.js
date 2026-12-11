'use strict';
const $ = (id) => document.getElementById(id);
let containers = [];
let meta = {};
let up = null; // popup bij bijwerken: { names, withSelf, self, last, static, hidden, done }
let view = 'containers';
let query = '';
let busy = new Set();
let timer = null;
let seenJobs = null;       // naam -> tijdstip van de laatste getoonde melding
let checkRequested = false;

/* ---------- hulpfuncties ---------- */
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

function toast(msg, bad) {
  const t = $('toast');
  t.textContent = msg;
  t.className = 'toast' + (bad ? ' bad' : '');
  clearTimeout(toast.t);
  toast.t = setTimeout(() => t.classList.add('hidden'), bad ? 7000 : 3000);
}

async function api(method, url, body) {
  const r = await fetch(url, {
    method,
    headers: { 'X-Dock': '1', 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (r.status === 401 && url !== 'api/login') { showLogin(); throw new Error('Niet ingelogd'); }
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(data.error || 'Er ging iets mis');
  return data;
}

function fmtMem(b) {
  if (!b) return '0 MB';
  const mb = b / 1048576;
  return mb >= 1024 ? (mb / 1024).toFixed(1) + ' GB' : Math.round(mb) + ' MB';
}

function fmtStatus(s) {
  return String(s)
    .replace(/\s*\((healthy|unhealthy|health: starting)\)/, '')
    .replace(/^Up /, '')
    .replace('About a minute', 'ongeveer 1 minuut').replace('About an hour', 'ongeveer 1 uur')
    .replace('Less than a second', 'minder dan 1 sec')
    .replace(/(\d+) seconds?/, '$1 sec').replace(/(\d+) minutes?/, '$1 min')
    .replace(/(\d+) hours?/, '$1 uur').replace(/(\d+) days?/, '$1 dagen')
    .replace(/(\d+) weeks?/, '$1 weken').replace(/(\d+) months?/, '$1 maanden')
    .replace('a day', '1 dag').replace('a week', '1 week').replace('a month', '1 maand')
    .replace('Exited', 'Gestopt')
    .replace('Restarting', 'Herstart').replace('Paused', 'Gepauzeerd').replace('ago', 'geleden')
    .replace('Created', 'Aangemaakt');
}

// "3 dagen geleden": wanneer de container voor het laatst is aangemaakt, dus voor het laatst bijgewerkt
function fmtAgo(ms) {
  if (!ms) return '';
  const m = Math.floor((Date.now() - ms) / 60000);
  const pl = (n, e, m2) => `${n} ${n === 1 ? e : m2} geleden`;
  if (m < 1) return 'zojuist';
  if (m < 60) return pl(m, 'minuut', 'minuten');
  const h = Math.floor(m / 60);
  if (h < 24) return pl(h, 'uur', 'uur');
  const d = Math.floor(h / 24);
  if (d < 14) return pl(d, 'dag', 'dagen');
  if (d < 60) return pl(Math.floor(d / 7), 'week', 'weken');
  if (d < 365) return pl(Math.floor(d / 30), 'maand', 'maanden');
  return pl(Math.floor(d / 365), 'jaar', 'jaar');
}

function fmtTime(ms) {
  if (!ms) return '';
  const d = new Date(ms);
  const today = new Date();
  const hm = d.toLocaleTimeString('nl-NL', { hour: '2-digit', minute: '2-digit' });
  return d.toDateString() === today.toDateString() ? hm : d.toLocaleDateString('nl-NL', { day: 'numeric', month: 'short' }) + ' ' + hm;
}

const ICON = {
  start: '<svg viewBox="0 0 24 24" width="16" height="16"><path d="M8 5v14l11-7z" fill="currentColor"/></svg>',
  stop: '<svg viewBox="0 0 24 24" width="16" height="16"><rect x="6" y="6" width="12" height="12" rx="2" fill="currentColor"/></svg>',
  restart: '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M20 12a8 8 0 1 1-2.6-5.9"/><path d="M20 4v5h-5"/></svg>',
  remove: '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 7h16M10 11v6M14 11v6M6 7l1 12h10l1-12M9 7V4h6v3"/></svg>',
  info: '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><circle cx="12" cy="12" r="9"/><path d="M12 11v6"/><circle cx="12" cy="7.6" r=".6" fill="currentColor"/></svg>',
  logs: '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><path d="M5 6h14M5 12h14M5 18h9"/></svg>',
  update: '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9.5"/><path d="M12 17V8"/><path d="M8 12l4-4 4 4"/></svg>',
};
const verSpan = (u) => {
  if (!u || !(u.cur || u.next)) return '';
  const delen = [u.cur, u.next].map((v) => (v ? esc(verTxt(v)) : ''));
  return ` <span class="ver">${u.cur && u.next ? delen.join('<i class="pijl">→</i>') : (u.next ? '<i class="pijl">→</i>' + delen[1] : delen[0])}</span>`;
};
const verTxt = (v) => (v ? (/^\d/.test(v) ? 'v' + v : v) : '');
const LABEL = { start: 'Starten', remove: 'Verwijderen', stop: 'Stoppen', restart: 'Herstarten', logs: 'Logs', info: 'Info', update: 'Bijwerken' };

function ibtn(action, extra, attrs, disabled, title) {
  const t = title || LABEL[action];
  return `<button class="ibtn a-${action} ${extra || ''}" ${attrs} title="${esc(t)}" aria-label="${esc(t)}" ${disabled ? 'disabled' : ''}>${ICON[action]}</button>`;
}

// Gezondheid: groen = in orde, oranje = aandacht, rood = fout, grijs = netjes gestopt
function healthOf(c) {
  const s = c.status || '';
  if (c.state === 'running') {
    if (/unhealthy/.test(s)) return ['red', 'Actief, maar ongezond'];
    if (/health: starting/.test(s)) return ['orange', 'Actief, gezondheidscontrole loopt nog'];
    return ['green', /\(healthy\)/.test(s) ? 'Actief en gezond' : 'Actief'];
  }
  if (c.state === 'restarting') return ['orange', 'Blijft herstarten'];
  if (c.state === 'paused') return ['orange', 'Gepauzeerd'];
  if (c.state === 'dead') return ['red', 'Defect'];
  if (c.state === 'exited') {
    const m = s.match(/Exited \((\d+)\)/);
    const code = m ? Number(m[1]) : 0;
    if ([0, 137, 143].includes(code)) return ['grey', 'Gestopt'];
    return ['red', `Gestopt met fout (code ${code})`];
  }
  return ['grey', c.state];
}

// Gezondheid is een tweede laag onder de status: alleen zichtbaar als de container een gezondheidscontrole heeft.
function healthTag(c) {
  if (c.state !== 'running') return '';
  const s = c.status || '';
  if (/unhealthy/.test(s)) return '<span class="hl bad" title="De gezondheidscontrole van deze container mislukt">ongezond</span>';
  if (/health: starting/.test(s)) return '<span class="hl wait" title="De gezondheidscontrole loopt nog">controle</span>';
  if (/\(healthy\)/.test(s)) return '<span class="hl ok" title="De gezondheidscontrole slaagt">gezond</span>';
  return '';
}

const hasUpdate = (c) => c.update && c.update.status === 'update';
const jobBusy = (c) => c.job && (c.job.state === 'bezig' || c.job.state === 'wacht');

/* ---------- login ---------- */
function showLogin() {
  fetch('api/login-versie', { cache: 'no-store' }).then((r) => r.json()).then((d) => { if (d && d.versie) $('loginVersie').textContent = 'Dock ' + d.versie; }).catch(() => {});
  clearTimeout(timer);
  $('app').classList.add('hidden');
  $('login').classList.remove('hidden');
  $('user').focus();
}
function showApp() {
  $('login').classList.add('hidden');
  $('app').classList.remove('hidden');
  restoreUp();
  refresh();
}
$('loginForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  $('loginErr').textContent = '';
  try {
    await api('POST', 'api/login', { username: $('user').value.trim(), password: $('pw').value });
    $('pw').value = '';
    showApp();
  } catch (err) { $('loginErr').textContent = err.message; }
});
$('logout').addEventListener('click', async () => {
  await api('POST', 'api/logout').catch(() => {});
  showLogin();
});

/* ---------- ophalen en tonen ---------- */
document.addEventListener('visibilitychange', () => { if (!document.hidden && typeof refresh === 'function' && $('app') && !$('app').classList.contains('hidden')) refresh(); });
async function refresh() {
  clearTimeout(timer);
  if (document.hidden) { timer = setTimeout(refresh, 4000); return; } // tabblad op de achtergrond: wachten
  try {
    const data = await api('GET', 'api/containers');
    containers = data.containers;
    meta = data.meta || {};
    announceJobs();
    advanceUp();
    if (checkRequested && !meta.checking) {
      checkRequested = false;
      const n = containers.filter(hasUpdate).length;
      toast(n ? `${n} ${n === 1 ? 'update' : 'updates'} beschikbaar` : 'Alle containers zijn actueel');
    }
    render();
    if (!$('histModal').classList.contains('hidden')) loadHistory();
  } catch (e) {
    if (e.message !== 'Niet ingelogd') $('summary').textContent = 'Docker is niet bereikbaar: ' + e.message;
  }
  const fast = meta.checking || containers.some(jobBusy);
  clearTimeout(timer); // overlappende verversingen mogen geen extra lussen achterlaten
  timer = setTimeout(refresh, fast ? 1500 : 4000);
}

// Eén melding per afgeronde actie. De eerste keer laden we alleen de stand, zonder meldingen.
function announceJobs() {
  const first = seenJobs === null;
  if (first) seenJobs = {};
  for (const c of containers) {
    if (!c.job || c.job.state === 'bezig' || c.job.state === 'wacht') continue;
    if (seenJobs[c.name] === c.job.at) continue;
    seenJobs[c.name] = c.job.at;
    if (!first && !(up && !up.hidden)) toast(`${c.name}: ${c.job.msg}`, c.job.state === 'fout');
  }
}

function render() {
  renderUp();
  renderTop();
  if (view === 'containers') renderContainers();
  else { renderUpdates(); renderSettings(); }
}

function renderTop() {
  const n = containers.filter(hasUpdate).length;
  const btn = $('checkBtn');
  btn.disabled = !!meta.checking;
  btn.textContent = meta.checking ? 'Zoeken…' : 'Updates zoeken';
  $('checkInfo').textContent = meta.lastCheck ? `Laatst gecontroleerd ${fmtTime(meta.lastCheck)}` : '';
}

/* ---------- containers ---------- */
function matches(c) {
  const q = query.trim().toLowerCase();
  return !q || c.name.toLowerCase().includes(q) || c.image.toLowerCase().includes(q);
}

function rowHtml(c) {
  const running = c.state === 'running';
  const b = busy.has(c.id) || jobBusy(c);
  const [dot, dotTip] = healthOf(c);
  const st = c.stats;
  const id = (a) => `data-a="${a}" data-id="${c.id}"`;
  let acts = '';
  if (jobBusy(c)) acts += '<span class="spin" title="Bezig"></span>';
  else if (hasUpdate(c) && !c.self) acts += ibtn('update', '', id('update'), false, 'Bijwerken naar de nieuwste versie');
  else if (hasUpdate(c) && c.self) acts += ibtn('update', '', 'data-a="selfupdate"', false, 'Motor bijwerken');
  acts += running
    ? ibtn('restart', '', id('restart'), b || c.self) + ibtn('stop', '', id('stop'), b || c.self || c.protected)
    : ibtn('start', '', id('start'), b) + (c.self || c.protected ? '' : ibtn('remove', '', id('remove'), b));
  acts += ibtn('info', '', id('info'), false) + ibtn('logs', '', id('logs'), false);
  const image = c.image.replace(/@sha256:[0-9a-f]{12}.*/, '@sha256:…');
  const pill = hasUpdate(c) && !jobBusy(c) ? '<span class="pill update">Update</span>' : '';
  let upText = fmtStatus(c.status);
  const showHl = running && !jobBusy(c); // alleen een draaiende container heeft een kolom voor de gezondheid
  const hl = showHl ? healthTag(c) : '';
  let upCls = '';
  if (jobBusy(c)) { upText = c.job.msg; upCls = 'busy'; }
  return `<div class="row${hasUpdate(c) && !jobBusy(c) ? ' upd' : ''}">
    <span class="dot ${dot}" title="${esc(dotTip)}"></span>
    <div class="name" title="${esc(c.name)}"><span class="nm">${esc(c.name)}</span>${pill}${hl ? hl.replace('class="hl ', 'class="hl hm ') : ''}</div>
    <div class="image" title="${esc(image)}">${esc(image)}${hasUpdate(c) ? verSpan(c.update) : ''}</div>
    <div class="meta">
      <span class="up ${upCls}${showHl ? '' : ' wide'}">${esc(upText)}</span>${showHl ? `<span class="hlc">${hl}</span>` : ''}
      <span class="num">${running && st ? `${st.cpu.toFixed(1)}% · ${fmtMem(st.mem)}` : ''}</span>
    </div>
    <div class="acts">${acts}</div>
  </div>`;
}

// Problemen bovenaan: ongezond, dan aandacht, dan gestopt, dan de rest
const RANK = { red: 0, orange: 1, grey: 2, green: 3 };
const rankOf = (c) => RANK[healthOf(c)[0]] ?? 3;

function renderContainers() {
  const shown = containers.filter(matches);
  const run = containers.filter((c) => c.state === 'running').length;
  $('summary').textContent = `${run} van ${containers.length} actief`;

  const isRun = (c) => c.state === 'running';
  const upd = shown.filter((c) => isRun(c) && hasUpdate(c)).sort((a, b) => a.name.localeCompare(b.name));
  const rest = shown.filter((c) => isRun(c) && !hasUpdate(c));
  const stopped = shown.filter((c) => !isRun(c)).sort((a, b) => a.name.localeCompare(b.name));
  const updCard = upd.length
    ? `<div class="card updcard"><div class="updhead"><span>${upd.length} ${upd.length === 1 ? 'update' : 'updates'} beschikbaar</span><button class="knop primair klein" id="updAll2">${upd.length > 1 ? `Alles bijwerken (${upd.length})` : 'Bijwerken'}</button></div>${upd.map(rowHtml).join('')}</div>`
    : '';

  const groups = new Map();
  for (const c of rest) {
    const k = c.stack || '';
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push(c);
  }
  // Eén platte lijst. Een stack met meerdere containers staat in een eigen omranding met een kleine kop.
  const blocks = [];
  for (const [k, items] of groups) {
    if (k === '' || items.length === 1) {
      for (const c of items) blocks.push({ rank: rankOf(c), sort: c.name.toLowerCase(), html: rowHtml(c) });
    } else {
      blocks.push({
        rank: Math.min(...items.map(rankOf)),
        sort: items.map((c) => c.name.toLowerCase()).sort()[0],
        html: `<div class="group"><div class="group-head">Stack</div>${items.map(rowHtml).join('')}</div>`,
      });
    }
  }
  if (!blocks.length && !upd.length && !stopped.length) { $('list').innerHTML = '<div class="empty">Geen containers gevonden</div>'; return; }
  blocks.sort((a, b) => a.rank - b.rank || a.sort.localeCompare(b.sort));
  const stopCard = stopped.length ? `<h3 class="sectie">Gestopt</h3><div class="card">${stopped.map(rowHtml).join('')}</div>` : '';
  $('list').innerHTML = updCard + (blocks.length ? `<div class="card"${upd.length ? ' style="margin-top:14px"' : ''}>${blocks.map((b) => b.html).join('')}</div>` : '') + stopCard;
}

/* ---------- updates ---------- */
function statusPill(c) {
  if (jobBusy(c)) return `<span class="pill busy">Bezig</span><span class="up busy">${esc(c.job.msg)}</span>`;
  const u = c.update;
  if (!u) return '<span class="pill mute">Nog niet gecontroleerd</span>';
  const note = u.note ? `<span>${esc(u.note)}</span>` : '';
  switch (u.status) {
    case 'update': return `<span class="pill update">Update beschikbaar</span>${verSpan(u)}${note}`;
    case 'actueel': return `<span class="pill ok">Actueel</span>${note}`;
    case 'overgeslagen': return `<span class="pill mute">Overgeslagen</span>${verSpan(u)}${note}`;
    case 'vast': return `<span class="pill mute">Vastgezet</span>${note}`;
    case 'lokaal': return `<span class="pill mute">Lokaal gebouwd</span>`;
    default: return `<span class="pill bad" title="${esc(u.note || '')}">Niet te controleren</span>${note}`;
  }
}

function renderUpdates() {
  const rank = (c) => (hasUpdate(c) ? 0 : (c.update && c.update.status === 'fout' ? 1 : 2));
  const list = [...containers].sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name));
  const n = containers.filter(hasUpdate).length;
  const sk = containers.filter((c) => c.update && c.update.status === 'overgeslagen').length;
  $('updInfo').textContent = meta.lastCheck
    ? `${n ? n + (n === 1 ? ' update' : ' updates') + ' beschikbaar' : 'Alle containers zijn actueel'}${sk ? `, ${sk} overgeslagen` : ''}, laatst gecontroleerd ${fmtTime(meta.lastCheck)}`
    : 'Nog niet gecontroleerd. Start een controle met de knop Updates zoeken.';
  $("updList").innerHTML = `<div>${list.map((c) => {
    const image = c.image.replace(/@sha256:[0-9a-f]{12}.*/, '@sha256:…');
    const checkable = c.update && ['update', 'actueel', 'fout', 'overgeslagen'].includes(c.update.status);
    const auto = c.self || !checkable
      ? ''
      : (c.auto ? '<a class="auto" href="/instellingen#containers" title="Automatisch bijwerken staat aan; wijzigen bij Instellingen">Auto aan</a>' : '');
    const skipBtn = hasUpdate(c) && !jobBusy(c)
      ? `<button class="knop klein" data-a="skip" data-name="${esc(c.name)}" title="Deze versie overslaan. Bij een nieuwere versie komt de update vanzelf terug.">Overslaan</button>`
      : (c.update && c.update.status === 'overgeslagen' ? `<button class="knop klein" data-a="unskip" data-name="${esc(c.name)}" title="De overgeslagen versie alsnog beschikbaar maken">Toch bijwerken</button>` : '');
    const upd = (hasUpdate(c) && c.self ? '<button class="knop primair klein" data-a="selfupdate">Motor bijwerken</button>' : '');
    const notes = '';
    const rb = c.rollback && !jobBusy(c)
      ? `<button class="knop klein" data-a="rollback" data-id="${c.id}" title="Terug naar de vorige versie">Terugzetten</button>` : '';
    return `<div class="urow${hasUpdate(c) && !jobBusy(c) ? ' upd' : ''}">
      <div class="name" title="${esc(c.name)}"><span class="nm">${esc(c.name)}</span></div>
      <div class="st">${statusPill(c)}${c.created ? `<span class="wann" title="${esc(new Date(c.created).toLocaleString('nl-NL', { dateStyle: 'long', timeStyle: 'short' }))}">Bijgewerkt ${esc(fmtAgo(c.created))}</span>` : ''}</div>
      <div class="acts2">${notes}${auto}${rb}${skipBtn}${upd}</div>
    </div>`;
  }).join('')}</div>`;
}

/* ---------- recent bijgewerkt ---------- */
let histSig = '';
const fmtDatum = (ms) => { const d = new Date(ms); return d.toLocaleDateString('nl-NL', { day: 'numeric', month: 'short', year: 'numeric' }) + ' ' + d.toLocaleTimeString('nl-NL', { hour: '2-digit', minute: '2-digit' }); };
async function loadHistory() {
  try {
    const { history } = await api('GET', 'api/history');
    const html = history.length ? history.map((h) => {
      const wie = h.kind === 'update' && h.ok && h.auto ? ' <small>auto</small>' : '';
      let van, naar;
      if (h.kind === 'rollback') { van = h.from ? esc(verTxt(h.from)) : ''; naar = h.ok ? 'Teruggezet' + (h.to ? ' naar ' + esc(verTxt(h.to)) : '') : 'Terugzetten mislukt'; }
      else if (!h.ok) { van = h.from ? esc(verTxt(h.from)) : ''; naar = '<span class="fout">Mislukt</span>'; }
      else { van = h.from ? esc(verTxt(h.from)) : '–'; naar = (h.to ? esc(verTxt(h.to)) : '–') + wie; }
      return `<div class="histrow"><span class="when">${esc(fmtDatum(h.at))}</span><span class="nm" title="${esc(h.name)}">${esc(h.name)}</span><span class="van">${van}</span><i class="pijl">→</i><span class="naar"${h.msg ? ` title="${esc(h.msg)}"` : ''}>${naar}</span></div>`;
    }).join('') : 'Nog niets bijgewerkt.';
    if (html !== histSig) { histSig = html; $('histList').innerHTML = html; }
  } catch (_) { $('histList').textContent = 'Kon de geschiedenis niet laden.'; }
}
function closeHist() { $('histModal').classList.add('hidden'); }
$('histBtn').addEventListener('click', () => { $('histModal').classList.remove('hidden'); loadHistory(); });
$('histClose').addEventListener('click', closeHist);
$('histModal').addEventListener('click', (e) => { if (e.target === $('histModal')) closeHist(); });
document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !$('histModal').classList.contains('hidden')) closeHist(); });

/* ---------- instellingen ---------- */
function renderSettings() {
  const sel = $('interval');
  if (document.activeElement !== sel) sel.value = String(meta.intervalMin ?? 60);
  $('setInfo').textContent = meta.intervalMin && meta.nextCheck ? `Volgende controle rond ${fmtTime(meta.nextCheck)}.` : '';
  $('setWarn').classList.toggle('hidden', meta.persistent !== false);
  const w = meta.autoWindow || { on: false, from: '03:00', to: '05:00' };
  if (!['winOn', 'winFrom', 'winTo'].includes(document.activeElement && document.activeElement.id)) {
    $('winOn').checked = !!w.on; $('winFrom').value = w.from; $('winTo').value = w.to;
  }
  $('winRow').classList.toggle('uit', !w.on);
  $('winFrom').disabled = $('winTo').disabled = !w.on;
  const nu = $('notifyUpd');
  if (document.activeElement !== nu) nu.value = meta.notifyUpdates || 'uit';
  renderHeal();
  $('winInfo').textContent = w.on ? `Automatische updates worden uitgevoerd tussen ${w.from} en ${w.to}${w.tz ? ' (' + w.tz + ')' : ''}. Daarbuiten blijven ze wachten.` : '';
}
let healHtml = '';
function renderHeal() {
  const rows = containers.filter((c) => !c.self && ((c.state === 'running' && /\((healthy|unhealthy|health: starting)\)/.test(c.status || '')) || c.heal))
    .sort((a, b) => a.name.localeCompare(b.name));
  const html = rows.length ? rows.map((c) => `<div class="healrow"><span class="nm" title="${esc(c.name)}">${esc(c.name)}</span>${c.state === 'running' ? healthTag(c) : ''}<label class="auto" title="Herstart deze container automatisch als hij ongezond blijft"><input type="checkbox" data-heal="${esc(c.name)}" ${c.heal ? 'checked' : ''}> Herstellen</label></div>`).join('')
    : 'Geen containers met een gezondheidscontrole.';
  if (html !== healHtml) { healHtml = html; $('healList').innerHTML = html; }
}
$('healList').addEventListener('change', async (e) => {
  const cb = e.target.closest('input[data-heal]');
  if (!cb) return;
  try { await api('POST', 'api/heal', { name: cb.dataset.heal, enabled: cb.checked }); } catch (err) { toast(err.message, true); cb.checked = !cb.checked; }
  refresh();
});
$('notifyUpd').addEventListener('change', async (e) => {
  try { await api('POST', 'api/settings', { notifyUpdates: e.target.value }); toast('Opgeslagen'); } catch (err) { toast(err.message, true); }
  refresh();
});
async function saveWindow() {
  const body = { on: $('winOn').checked, from: $('winFrom').value, to: $('winTo').value, tz: (Intl.DateTimeFormat().resolvedOptions().timeZone || '') };
  try { await api('POST', 'api/settings', { autoWindow: body }); toast('Opgeslagen'); } catch (err) { toast(err.message, true); }
  refresh();
}
['winOn', 'winFrom', 'winTo'].forEach((id) => $(id).addEventListener('change', saveWindow));
$('interval').addEventListener('change', async (e) => {
  try { await api('POST', 'api/settings', { intervalMin: Number(e.target.value) }); toast('Opgeslagen'); } catch (err) { toast(err.message, true); }
  refresh();
});

/* ---------- menu en knoppen ---------- */
function showView(v) {
  view = v;
  for (const x of ['containers', 'settings']) $('view-' + x).classList.toggle('hidden', x !== view);
  const sb = $('setBtn');
  if (!sb.dataset.gear) sb.dataset.gear = sb.innerHTML;
  sb.innerHTML = view === 'settings' ? '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M15 6l-6 6 6 6"/></svg>' : sb.dataset.gear;
  sb.title = sb.ariaLabel = view === 'settings' ? 'Terug' : 'Beheer';
  sb.classList.toggle('ikoon', view === 'settings');
  $('search').classList.toggle('hidden', view === 'settings');
  $('histBtn').classList.toggle('hidden', view === 'settings');
  render();
  if (view === 'settings') { loadImages(); pushState(); }
  window.scrollTo(0, 0);
}
$('setBtn').addEventListener('click', () => showView(view === 'settings' ? 'containers' : 'settings'));
document.querySelector('.titel').addEventListener('click', (e) => { if (view === 'settings' && !e.target.closest('#reloadBtn')) showView('containers'); });

$('reloadBtn').addEventListener('click', () => location.reload());

$('checkBtn').addEventListener('click', async () => {
  try {
    await api('POST', 'api/check');
    checkRequested = true;
    meta.checking = true;
    renderTop();
    refresh();
  } catch (err) { toast(err.message, true); }
});

async function updateAll() {
  if (up && !up.done && !up.hidden) return;
  const others = containers.filter((c) => hasUpdate(c) && !c.self);
  const dockUp = containers.some((c) => hasUpdate(c) && c.self);
  if (!others.length && !dockUp) return toast('Niets om bij te werken');
  if (dockUp && !confirm('Alle updates uitvoeren, inclusief de containermotor? Die wordt als laatste bijgewerkt. De pagina is daarna kort niet beschikbaar en laadt automatisch opnieuw.')) return;
  try { if (others.length) await api('POST', 'api/update-all'); } catch (err) { return toast(err.message, true); }
  startUp(others.map((c) => c.name), dockUp);
  refresh();
}

async function onAction(e) {
  const b = e.target.closest('button');
  if (!b) return;
  if (b.id === 'updAll2') return updateAll();
  if (b.dataset.a === 'skip' || b.dataset.a === 'unskip') {
    try { await api('POST', 'api/' + b.dataset.a, { name: b.dataset.name }); toast(b.dataset.a === 'skip' ? `${b.dataset.name}: versie overgeslagen` : `${b.dataset.name}: weer beschikbaar`); } catch (err) { toast(err.message, true); }
    return refresh();
  }
  if (b.dataset.a === 'logs') return openLogs(b.dataset.id);
  if (b.dataset.a === 'info') return openInfo(b.dataset.id);
  if (b.dataset.a === 'selfupdate') return selfUpdate();
  if (b.dataset.a === 'remove') {
    const c1 = containers.find((x) => x.id === b.dataset.id);
    if (!confirm(`${c1 ? c1.name : 'Deze container'} verwijderen? Deze actie kan niet ongedaan worden gemaakt. Gegevens in gekoppelde mappen blijven behouden.`)) return;
  }
  if (b.dataset.a === 'stop') {
    const c0 = containers.find((x) => x.id === b.dataset.id);
    if (!confirm(`${c0 ? c0.name : 'Deze container'} stoppen?`)) return;
  }
  if (b.dataset.a === 'update' || b.dataset.a === 'rollback') {
    const c = containers.find((x) => x.id === b.dataset.id);
    if (!c) return refresh(); // de container is intussen verdwenen
    if (b.dataset.a === 'rollback' && !confirm(`${c.name} terugzetten naar de vorige versie? Automatisch bijwerken wordt dan uitgeschakeld.`)) return;
    try {
      await api('POST', `api/containers/${b.dataset.id}/${b.dataset.a}`);
      if (b.dataset.a === 'update') startUp([c.name], false); else toast(`${c.name}: terugzetten gestart`);
    } catch (err) { toast(err.message, true); }
    return refresh();
  }
  if (b.dataset.a) {
    const id = b.dataset.id;
    const c = containers.find((x) => x.id === id);
    if (!c) return refresh();
    busy.add(id); render();
    try {
      await api('POST', `api/containers/${id}/${b.dataset.a}`);
      toast(`${c.name}: ${{ start: 'gestart', stop: 'gestopt', restart: 'herstart', remove: 'verwijderd' }[b.dataset.a]}`);
    } catch (err) { toast(`${c.name}: ${err.message}`, true); }
    busy.delete(id); refresh();
  }
}
$('list').addEventListener('click', onAction);
$('updList').addEventListener('click', onAction);

$('search').addEventListener('input', (e) => { query = e.target.value; render(); });

/* ---------- logs ---------- */
let es = null, logLines = [], paused = false, logSearch = '';
const MAX_LINES = 5000;

function openLogs(id) {
  const c = containers.find((x) => x.id === id);
  $('logsTitle').textContent = 'Logs: ' + (c ? c.name : id.slice(0, 12));
  logLines = []; paused = false; logSearch = '';
  $('logSearch').value = ''; $('logPause').textContent = 'Pauzeren'; $('logBody').innerHTML = ''; $('logCount').textContent = '';
  $('logs').classList.remove('hidden');
  es = new EventSource(`api/containers/${id}/logs?tail=300`);
  es.onmessage = (m) => {
    const d = JSON.parse(m.data);
    logLines.push(d);
    if (logLines.length > MAX_LINES) logLines.shift();
    if (!paused) scheduleLogs();
  };
}

// Bij veel logregels per seconde niet bij elke regel alles opnieuw tekenen, maar hooguit een paar keer per seconde
let logTimer = null;
function scheduleLogs() {
  if (logTimer) return;
  logTimer = setTimeout(() => { logTimer = null; if (!paused) renderLogs(); }, 200);
}

// Docker geeft logtijden in UTC; hier in de tijd van de browser (voor jou: Nederlandse tijd)
function logTijd(iso) {
  const t = new Date(iso.replace(/(\.\d{3})\d+/, '$1'));   // Docker geeft 9 decimalen, sommige browsers (Safari) willen er hoogstens 3
  if (isNaN(t)) return iso.slice(11, 19);
  const p = (n) => String(n).padStart(2, '0');
  return p(t.getHours()) + ':' + p(t.getMinutes()) + ':' + p(t.getSeconds());
}

function lineHtml(d) {
  const i = d.l.indexOf(' ');
  const ts = i > 20 ? logTijd(d.l.slice(0, i)) : '';
  const text = i > 20 ? d.l.slice(i + 1) : d.l;
  let h = esc(text);
  if (logSearch) {
    const re = new RegExp(logSearch.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi');
    h = h.replace(re, (x) => `<mark>${x}</mark>`);
  }
  return `<div class="${d.s === 'err' ? 'lerr' : ''}"><span class="ts">${ts}</span> ${h}</div>`;
}

function renderLogs() {
  const body = $('logBody');
  const atBottom = body.scrollHeight - body.scrollTop - body.clientHeight < 40;
  const q = logSearch.toLowerCase();
  const hits = logLines.filter((d) => !q || d.l.toLowerCase().includes(q));
  body.innerHTML = hits.map(lineHtml).join('');
  $('logCount').textContent = q ? `${hits.length} van ${logLines.length} regels` : `${logLines.length} regels`;
  if (atBottom) body.scrollTop = body.scrollHeight;
}

$('logSearch').addEventListener('input', (e) => { logSearch = e.target.value; renderLogs(); });
$('logPause').addEventListener('click', () => {
  paused = !paused;
  $('logPause').textContent = paused ? 'Hervatten' : 'Pauzeren';
  if (!paused) renderLogs();
});
$('logSave').addEventListener('click', () => {
  if (!logLines.length) { toast('Er zijn nog geen logregels om op te slaan', true); return; }
  const naam = ($('logsTitle').textContent.replace(/^Logs: /, '') || 'container').replace(/[^\w.-]+/g, '_');
  const stamp = new Date().toISOString().slice(0, 16).replace(/[-:]/g, '').replace('T', '-');
  const blob = new Blob([logLines.map((d) => d.l.replace(/\n$/, '')).join('\n') + '\n'], { type: 'text/plain;charset=utf-8' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob); a.download = `${naam}-logs-${stamp}.txt`;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
});
$('logClear').addEventListener('click', () => { logLines = []; renderLogs(); });
$('logClose').addEventListener('click', closeLogs);
document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !$('logs').classList.contains('hidden')) closeLogs(); });
function closeLogs() {
  if (es) es.close();
  es = null;
  clearTimeout(logTimer); logTimer = null;
  $('logs').classList.add('hidden');
}

/* ---------- start ---------- */
(async () => {
  try { await api('GET', 'api/containers'); showApp(); } catch (_) { showLogin(); }
})();

/* thema */
(function () {
  const root = document.documentElement, boxen = document.querySelectorAll('.thema');
  const cur = () => { try { return localStorage.getItem('dock_thema') || 'auto'; } catch (e) { return 'auto'; } };
  const show = () => document.querySelectorAll('.thema button').forEach((b) => b.classList.toggle('on', b.dataset.t === cur()));
  boxen.forEach((box) => box.addEventListener('click', (e) => {
    const b = e.target.closest('button'); if (!b) return;
    try { localStorage.setItem('dock_thema', b.dataset.t); } catch (err) {}
    if (b.dataset.t === 'auto') root.removeAttribute('data-theme'); else root.setAttribute('data-theme', b.dataset.t);
    show();
  }));
  show();
})();

/* ---------- popup bij bijwerken ---------- */
const SVG = (d) => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/>${d}</svg>`;
const UPICON = { ok: SVG('<path d="M8 12.5l2.7 2.7L16 9.5"/>'), bad: SVG('<path d="M9 9l6 6M15 9l-6 6"/>'), wacht: SVG('<path d="M12 7.5V12l3 2"/>'), bezig: '<span class="spin"></span>' };

function startUp(names, withSelf) {
  up = { names, withSelf, self: withSelf ? { st: 'wacht', text: 'In wachtrij' } : null, last: {}, static: [], hidden: false, done: false };
  render();
  advanceUp();
}

// Status van één container, uit de taak die de server bijhoudt
function upState(name) {
  const c = containers.find((x) => x.name === name);
  const j = c && c.job;
  if (!j) return up.last[name] || { st: 'wacht', text: 'In wachtrij' };
  const r = j.state === 'klaar' ? { st: 'ok', text: 'Bijgewerkt' }
    : j.state === 'fout' ? { st: 'bad', text: j.msg }
    : j.state === 'bezig' ? { st: 'bezig', text: j.msg } : { st: 'wacht', text: 'In wachtrij' };
  up.last[name] = r;
  return r;
}

// Gaat verder als er iets klaar is: eerst de andere containers, Dock zelf als laatste
async function advanceUp() {
  if (!up || up.done) return;
  const rows = up.names.map(upState);
  const othersDone = rows.every((r) => r.st === 'ok' || r.st === 'bad');
  if (up.withSelf) {
    if (up.self.st === 'wacht' && othersDone && !up.selfStarting) {
      up.selfStarting = true;
      up.self = { st: 'bezig', text: 'Nieuwe versie ophalen…' };
      renderUp();
      up.gestart = meta.gestart;
      try { await api('POST', 'api/self-update'); up.selfPosted = true; } catch (err) { up.self = { st: 'bad', text: err.message }; }
    } else if (up.self.st === 'bezig' && up.selfPosted) {
      const su = meta.selfUpdate;
      if (!up.restarting && meta.gestart !== up.gestart) { // de motor is al herstart voordat we het zagen
        saveAfterReload(rows);
        return location.reload();
      }
      if (su && su.state === 'fout') up.self = { st: 'bad', text: su.msg };
      else if (su && su.state === 'klaar') {
        if (!su.changed) up.self = { st: 'ok', text: 'Reeds de nieuwste versie' };
        else if (!up.restarting) {
          up.restarting = true;
          up.self = { st: 'bezig', text: 'Containermotor wordt herstart…' };
          saveAfterReload(rows);
          waitForDock();
        }
      }
    }
  }
  const selfDone = !up.withSelf || up.self.st === 'ok' || up.self.st === 'bad';
  if (othersDone && selfDone) up.done = true;
  renderUp();
}

function renderUp() {
  const m = $('upModal');
  if (!up || up.hidden) { m.classList.add('hidden'); return; }
  const rows = [...up.static, ...up.names.map((n) => ({ name: n, ...upState(n) }))];
  if (up.withSelf) rows.push({ name: 'containermotor', ...up.self });
  $('upRows').innerHTML = rows.map((r) => `<div class="up-row ${r.st}"><span class="ic">${UPICON[r.st]}</span><span class="nm">${esc(r.name)}</span><span class="st">${esc(r.text)}</span></div>`).join('');
  const bad = rows.filter((r) => r.st === 'bad').length;
  const msg = $('upMsg');
  if (!up.done) { msg.className = 'up-msg'; msg.textContent = ''; }
  else if (bad) { msg.className = 'up-msg bad'; msg.textContent = `Voltooid met fouten: ${bad} mislukt.`; }
  else if (up.restored) { msg.className = 'up-msg ok'; msg.textContent = `Voltooid. ${$('dockVer').textContent} is actief.`; }
  else { msg.className = 'up-msg ok'; msg.textContent = rows.length !== 1 ? 'Voltooid. Alle updates zijn uitgevoerd.' : rows[0].text === 'Bijgewerkt' ? `Voltooid. ${rows[0].name} is bijgewerkt.` : `Voltooid. ${rows[0].name}: ${rows[0].text.toLowerCase()}.`; }
  const btn = $('upClose');
  btn.textContent = up.done ? 'Sluiten' : 'Verbergen';
  btn.className = up.done ? 'knop primair klein' : 'knop klein';
  m.classList.remove('hidden');
}
function closeUp() {
  if (!up) return;
  if (up.done) up = null; else up.hidden = true;
  renderUp();
}
$('upClose').addEventListener('click', closeUp);
document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && up && !$('upModal').classList.contains('hidden')) closeUp(); });

// Dock start opnieuw op en de pagina laadt opnieuw: onthoud wat er al klaar was, om na afloop te tonen
function saveAfterReload(rows) {
  if (up.hidden) return;
  try { sessionStorage.setItem('dock_na_update', JSON.stringify({ ts: Date.now(), rows: [...up.static, ...up.names.map((n, i) => ({ name: n, ...rows[i] }))] })); } catch (_) { /* geen opslag */ }
}
function restoreUp() {
  let s = null;
  try { s = JSON.parse(sessionStorage.getItem('dock_na_update') || 'null'); sessionStorage.removeItem('dock_na_update'); } catch (_) { /* geen opslag */ }
  if (!s || Date.now() - s.ts > 10 * 60000) return;
  up = { names: [], withSelf: true, self: { st: 'ok', text: 'Bijgewerkt' }, last: {}, static: s.rows || [], hidden: false, done: true, restored: true };
  renderUp();
}

function waitForDock() {
  const vorige = up.gestart, begin = Date.now();
  setTimeout(async function poll() {
    try {
      const r = await fetch('api/containers', { headers: { 'X-Dock': '1' }, cache: 'no-store' });
      if (r.status === 401) return location.reload();
      // pas herladen als de nieuwe motor antwoordt, niet zolang de oude nog draait
      if (r.ok && (await r.json()).meta.gestart !== vorige) return location.reload();
    } catch (_) { /* nog niet terug */ }
    if (Date.now() - begin > 90000) return location.reload();
    setTimeout(poll, 2500);
  }, 3000);
}
function selfUpdate() {
  if (up && !up.done && !up.hidden) return;
  if (!confirm('Containermotor bijwerken? De pagina is ongeveer een halve minuut niet beschikbaar en laadt daarna automatisch opnieuw.')) return;
  startUp([], true);
}

/* ---------- opruimen ---------- */
const fmtSize = (b) => (b >= 1073741824 ? (b / 1073741824).toFixed(1) + ' GB' : Math.round(b / 1048576) + ' MB');
let imgData = null;
function renderImages() {
  if (!imgData) return;
  const withRes = $('pruneReserve').checked;
  const imgs = imgData.images;
  const rows = imgs.map((i) => {
    const nm = i.tags.length ? i.tags.join(', ') : i.id.replace('sha256:', '').slice(0, 12);
    const skip = i.reserve && !withRes; // reserve wordt overgeslagen zolang het vinkje uit staat
    return `<div class="imgrow${skip ? ' skip' : ''}"><span class="nm" title="${esc(nm)}">${esc(nm)}</span>${i.reserve ? '<span class="pill mute" title="Vorige versie, bewaard voor Terugzetten">reserve</span>' : ''}<span class="num">${fmtSize(i.size)}</span></div>`;
  }).join('');
  const del = imgs.filter((i) => withRes || !i.reserve);
  const size = del.reduce((n, i) => n + i.size, 0);
  const res = imgs.filter((i) => i.reserve).length;
  $('imgList').innerHTML = imgs.length
    ? rows + `<div class="imgrow tot"><span>Wordt verwijderd</span><span class="num">${del.length ? `${del.length} ${del.length === 1 ? 'image' : 'images'}, ${fmtSize(size)}` : 'niets'}</span></div>`
      + (!withRes && res ? `<p class="muted imghint">${res === imgs.length ? 'Alle' : res} ${res === 1 ? 'image is een' : 'images zijn'} reserve voor Terugzetten en ${res === 1 ? 'wordt' : 'worden'} overgeslagen. Vink "Inclusief reserve voor terugzetten" aan om ${res === 1 ? 'die' : 'ze'} toch te verwijderen.</p>` : '')
    : 'Geen ongebruikte images.';
  $('pruneBtn').disabled = !del.length;
}
async function loadImages() {
  try {
    imgData = await api('GET', 'api/images');
    renderImages();
  } catch (err) { $('imgList').textContent = err.message; }
  loadDisk();
}
let diskData = null;
async function loadDisk() {
  try { diskData = await api('GET', 'api/disk'); renderDisk(); } catch (err) { $('diskInfo').textContent = ''; $('volList').textContent = err.message; }
}
const volName = (v) => (v.anonymous ? 'anoniem ' + v.name.slice(0, 12) : v.name);
function renderDisk() {
  const d = diskData;
  if (!d) return;
  $('diskInfo').textContent = `Docker gebruikt ${fmtSize(d.images + d.containers + d.volumes + d.buildCache)}: images ${fmtSize(d.images)}, volumes ${fmtSize(d.volumes)}, build-cache ${fmtSize(d.buildCache)} en containers ${fmtSize(d.containers)}.`;
  const vs = d.unusedVolumes;
  $('volList').innerHTML = vs.length
    ? vs.map((v) => `<div class="imgrow"><span class="nm" title="${esc(v.name)}">${esc(volName(v))}</span>${v.anonymous ? '<span class="pill mute" title="Door Docker zelf aangemaakt, zonder naam">anoniem</span>' : ''}<span class="num">${fmtSize(v.size)}</span></div>`).join('')
      + `<div class="imgrow tot"><span>Totaal</span><span class="num">${fmtSize(vs.reduce((n, v) => n + v.size, 0))}</span></div>`
    : 'Geen ongebruikte volumes.';
  $('volBtn').disabled = !vs.length;
  $('cacheInfo').textContent = d.buildCache ? `${fmtSize(d.buildCache)} in totaal, waarvan ${fmtSize(d.buildCacheFree)} te wissen.` : 'Geen build-cache.';
  $('cacheBtn').disabled = !d.buildCacheFree;
}
$('volBtn').addEventListener('click', async () => {
  const vs = diskData ? diskData.unusedVolumes : [];
  if (!vs.length) return;
  if (!confirm(`${vs.length} ${vs.length === 1 ? 'ongebruikt volume' : 'ongebruikte volumes'} (${fmtSize(vs.reduce((n, v) => n + v.size, 0))}) verwijderen?\n\nDit kan niet ongedaan worden gemaakt. De gegevens in deze volumes zijn daarna weg.`)) return;
  try {
    const r = await api('POST', 'api/volumes/prune');
    toast(`${r.removed} verwijderd, ${fmtSize(r.freed)} vrijgemaakt${r.errors.length ? ` (${r.errors.length} mislukt)` : ''}`, !!r.errors.length);
  } catch (err) { toast(err.message, true); }
  loadDisk();
});
$('cacheBtn').addEventListener('click', async () => {
  if (!confirm('Build-cache wissen? Dit is veilig: de cache wordt bij een volgende build vanzelf opnieuw opgebouwd.')) return;
  try { const r = await api('POST', 'api/buildcache/prune'); toast(`${fmtSize(r.freed)} vrijgemaakt`); } catch (err) { toast(err.message, true); }
  loadDisk();
});
$('pruneReserve').addEventListener('change', renderImages);
$('pruneBtn').addEventListener('click', async () => {
  const withRes = $('pruneReserve').checked;
  if (!confirm(withRes ? 'Alle ongebruikte images verwijderen, inclusief de reserve voor terugzetten?' : 'Ongebruikte images verwijderen?')) return;
  try {
    const r = await api('POST', 'api/images/prune', { includeReserve: withRes });
    toast(`${r.removed} verwijderd, ${fmtSize(r.freed)} vrijgemaakt${r.errors.length ? ` (${r.errors.length} mislukt)` : ''}`);
  } catch (err) { toast(err.message, true); }
  loadImages();
});

/* ---------- meldingen in de browser ---------- */
const pushOk = 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
async function pushState() {
  const info = $('pushInfo'), btn = $('pushBtn');
  if (!window.isSecureContext) { btn.disabled = true; info.textContent = 'Meldingen vereisen een beveiligde verbinding (https), bijvoorbeeld via een eigen domein.'; return; }
  if (!pushOk) { btn.disabled = true; info.textContent = 'Deze browser ondersteunt geen meldingen. Op een iPhone: voeg Cockpit eerst toe aan het beginscherm.'; return; }
  const reg = await navigator.serviceWorker.getRegistration();
  const sub = reg && await reg.pushManager.getSubscription();
  btn.disabled = false;
  btn.textContent = sub ? 'Meldingen deactiveren op dit apparaat' : 'Meldingen activeren op dit apparaat';
  $('pushTest').classList.toggle('hidden', !sub);
  const s = await api('GET', 'api/push' + (sub ? '?endpoint=' + encodeURIComponent(sub.endpoint) : '')).catch(() => ({}));
  info.textContent = (Notification.permission === 'denied' ? 'Meldingen zijn in de browser geblokkeerd voor deze pagina. ' : '')
    + (s.count ? `${s.count} ${s.count === 1 ? 'apparaat ontvangt' : 'apparaten ontvangen'} meldingen.` : 'Nog geen apparaat aangemeld.')
    + (s.persistent === false ? ' Let op: er is geen map gekoppeld. Na een herstart van de containermotor moeten meldingen opnieuw worden geactiveerd.' : '');
}
$('pushBtn').addEventListener('click', async () => {
  try {
    const reg = await navigator.serviceWorker.register('/sw.js');
    await navigator.serviceWorker.ready;
    const old = await reg.pushManager.getSubscription();
    if (old) {
      await api('POST', 'api/push/unsubscribe', { endpoint: old.endpoint });
      await old.unsubscribe();
      toast('Meldingen gedeactiveerd');
    } else {
      if ((await Notification.requestPermission()) !== 'granted') throw new Error('Toestemming voor meldingen is niet verleend');
      const { publicKey } = await api('GET', 'api/push');
      const key = Uint8Array.from(atob(publicKey.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));
      const sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key });
      await api('POST', 'api/push/subscribe', { subscription: sub.toJSON() });
      toast('Meldingen geactiveerd');
    }
  } catch (err) { toast(err.message, true); }
  pushState();
});
$('pushTest').addEventListener('click', async () => {
  try { const r = await api('POST', 'api/push/test'); toast(r.count ? 'Testmelding verstuurd' : 'Geen apparaat aangemeld', !r.count); } catch (err) { toast(err.message, true); }
});


/* ---------- info over een container ---------- */
async function openInfo(id) {
  const body = $('infoBody');
  $('infoTitle').textContent = 'Info';
  body.innerHTML = '<div class="muted">Laden…</div>';
  $('infoModal').classList.remove('hidden');
  try {
    const d = await api('GET', `api/containers/${id}/info`);
    const c = containers.find((x) => x.id === id);
    const when = (t) => (t ? new Date(t).toLocaleString('nl-NL', { dateStyle: 'medium', timeStyle: 'short' }) : '');
    const rows = [];
    const add = (k, v) => { if (v !== '' && v != null) rows.push(`<dt>${esc(k)}</dt><dd>${esc(String(v))}</dd>`); };
    $('infoTitle').textContent = d.name;
    add('Versie', d.version ? `${d.version}${d.versionBron === 'tag' ? ' (uit de naam van het image)' : ''}` : 'Niet vermeld door de maker');
    add('Image', d.image);
    add('Image gebouwd', when(d.built));
    add('Image-code', d.digest);
    if (c && c.update && c.update.status === 'update') add('Update', 'Er is een nieuwere versie beschikbaar');
    add('Status', c ? fmtStatus(c.status) : d.state);
    add('Gestart', when(d.started));
    add('Laatst bijgewerkt', d.created ? `${when(d.created)} (${fmtAgo(Date.parse(d.created))})` : '');
    add('Herstarts', d.restarts ? String(d.restarts) : '');
    add('Herstartbeleid', d.restartPolicy);
    add('Poorten', d.ports.join('\n'));
    add('Netwerken', d.networks.join(', '));
    add('Opslag', d.mounts ? `${d.mounts} gekoppeld` : '');
    body.innerHTML = rows.join('');
  } catch (e) {
    body.innerHTML = `<div class="muted">Info ophalen mislukt: ${esc(e.message)}</div>`;
  }
}
function closeInfo() { $('infoModal').classList.add('hidden'); }
$('infoClose').addEventListener('click', closeInfo);
$('infoModal').addEventListener('click', (e) => { if (e.target === $('infoModal')) closeInfo(); });
document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !$('infoModal').classList.contains('hidden')) closeInfo(); });
