// De schil om elke pagina: menubalk, dag/nacht, uitloggen. Wordt in de <head> geladen.
(() => {
  'use strict';
  const doc = document.documentElement;
  if (navigator.standalone === true) doc.classList.add('ios-app');
  const lees = () => { try { const t = localStorage.getItem('c3_thema'); return t === 'light' || t === 'dark' ? t : 'auto'; } catch { return 'auto'; } };
  // elk onderdeel onthield zijn eigen keuze; die volgen nu allemaal de keuze in de menubalk
  function zet(t) {
    if (t === 'auto') doc.removeAttribute('data-theme'); else doc.setAttribute('data-theme', t);
    try {
      localStorage.setItem('c3_thema', t);
      localStorage.setItem('cockpit_thema', JSON.stringify(t === 'auto' ? null : t));
      localStorage.setItem('disks_thema', JSON.stringify(t));
      localStorage.setItem('dock_thema', t);
      localStorage.setItem('theme', t);
    } catch { /* geen opslag */ }
    document.querySelectorAll('.c3-thema button').forEach((b) => b.classList.toggle('on', b.dataset.t === t));
  }
  zet(lees());
  window.c3Thema = { zet, lees };   // voor het loginscherm, dat geen menubalk heeft
  const pad = location.pathname;
  const deel = ['gebruik', 'schijven', 'containers', 'local', 'instellingen', 'meldingen', 'login'].find((d) => pad === '/' + d || pad.startsWith('/' + d + '/') || pad.startsWith('/' + d + '.')) || 'dashboard';
  doc.classList.add('c3', 'c3-' + deel);
  const naarLogin = () => { if (deel !== 'login') location.replace('/login.html?naar=' + encodeURIComponent(location.pathname)); };
  const echt = window.fetch.bind(window);
  window.fetch = async (...a) => { const r = await echt(...a); if (r.status === 401 && deel !== 'login') naarLogin(); return r; };
  if (deel === 'login') return;
  addEventListener('DOMContentLoaded', () => {
    const items = [['dashboard', '/', 'Dashboard'], ['gebruik', '/gebruik/', 'Gebruik'], ['schijven', '/schijven/', 'Schijven'], ['containers', '/containers/', 'Containers'], ['local', '/local/', 'Lokaal']];
    const nav = document.createElement('div');   // geen <nav>: de eigen pagina's hebben stijlen en knoppen op <nav>
    nav.setAttribute('role', 'navigation');
    nav.className = 'c3-menu'; nav.setAttribute('aria-label', 'Hoofdmenu');
    nav.innerHTML = `<div class="c3-in"><a class="c3-merk" href="/"><svg viewBox="0 0 64 64" aria-hidden="true"><path d="M48 15A23 23 0 1 0 48 49" fill="none" stroke="var(--accent)" stroke-width="7.5" stroke-linecap="round"/><path d="M20 32h9l4-11 6 22 5-11h13" fill="none" stroke="var(--ok)" stroke-width="4.3" stroke-linecap="round" stroke-linejoin="round"/></svg><span>Cock<b>pit</b></span></a>
      <button type="button" class="c3-ham" aria-label="Menu" aria-expanded="false" aria-controls="c3-tabs"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path class="dicht" d="M4 7h16M4 12h16M4 17h16"/><path class="open" d="M6 6l12 12M18 6L6 18"/></svg></button>
      <div class="c3-tabs" id="c3-tabs">${items.map(([id, url, naam]) => `<a href="${url}"${id === deel ? ' class="on" aria-current="page"' : ''}>${naam}</a>`).join('')}</div>
      <div class="c3-rechts"><div class="c3-thema" role="group" aria-label="Dag- en nachtmodus"><button type="button" data-t="auto" title="Volgt je apparaat">Auto</button><button type="button" data-t="light" title="Dagmodus">☀︎</button><button type="button" data-t="dark" title="Nachtmodus">☾</button></div>
      <a class="c3-tand c3-bel${deel === 'meldingen' ? ' on" aria-current="page' : ''}" href="/meldingen" title="Meldingen" aria-label="Meldingen"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M18 8a6 6 0 0 0-12 0c0 7-3 9-3 9h18s-3-2-3-9M13.7 21a2 2 0 0 1-3.4 0"/></svg><span class="c3-label">Meldingen</span></a>
      <a class="c3-tand${deel === 'instellingen' ? ' on" aria-current="page' : ''}" href="/instellingen" title="Instellingen" aria-label="Instellingen"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/></svg><span class="c3-label">Instellingen</span></a>
      <button type="button" class="c3-uit" title="Uitloggen" aria-label="Uitloggen"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M9 20H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h3"/><path d="M16 16l4-4-4-4M20 12H10"/></svg><span class="c3-label">Uitloggen</span></button></div></div>`;
    document.body.prepend(nav);
    nav.querySelector('.c3-thema').addEventListener('click', (e) => { const b = e.target.closest('button'); if (b) zet(b.dataset.t); });
    nav.querySelector('.c3-uit').addEventListener('click', async () => { try { await echt('/api/uitloggen', { method: 'POST' }); } catch { /* geen verbinding */ } location.replace('/login.html'); });
    zet(lees());
    // hamburgermenu op een smal scherm
    const ham = nav.querySelector('.c3-ham');
    const open = (ja) => { nav.classList.toggle('open', ja); ham.setAttribute('aria-expanded', String(ja)); };
    ham.addEventListener('click', () => open(!nav.classList.contains('open')));
    document.addEventListener('click', (e) => { if (!nav.contains(e.target)) open(false); });
    document.addEventListener('keydown', (e) => { if (e.key === 'Escape') open(false); });
    addEventListener('pageshow', () => open(false));
    // rood bolletje bij Containers zolang er een update klaarstaat
    const tab = nav.querySelector('.c3-tabs a[href="/containers/"]');
    async function updates() {
      if (document.hidden) return;
      try {
        const r = await fetch('/containers/api/containers?stil=1', { cache: 'no-store' });
        if (!r.ok) return;
        const n = ((await r.json()).containers || []).filter((c) => c.update && c.update.status === 'update').length;
        const tekst = n ? `${n} ${n === 1 ? 'update' : 'updates'} beschikbaar` : '';
        let stip = tab.querySelector('.c3-stip');
        nav.classList.toggle('c3-heeft-update', n > 0);
        if (!n) { if (stip) stip.remove(); tab.removeAttribute('title'); return; }
        if (!stip) { stip = document.createElement('i'); stip.className = 'c3-stip'; stip.setAttribute('role', 'img'); tab.append(stip); }
        stip.setAttribute('aria-label', tekst); tab.title = tekst;
      } catch { /* geen verbinding: laat staan wat er stond */ }
    }
    updates(); setInterval(updates, 30000);
    document.addEventListener('visibilitychange', updates);
    // rood bolletje bij het belletje zolang er een melding is die je nog niet hebt bekeken
    const bel = nav.querySelector('.c3-bel');
    async function meldingen() {
      if (document.hidden) return;
      try {
        const r = await fetch('/api/meldingen/nieuw', { cache: 'no-store' });
        if (!r.ok) return;
        const n = (await r.json()).aantal;
        const tekst = n ? `Meldingen, ${n} nieuw` : 'Meldingen';
        bel.classList.toggle('nieuw', n > 0); nav.classList.toggle('c3-heeft-melding', n > 0);
        bel.title = tekst; bel.setAttribute('aria-label', tekst);
      } catch { /* geen verbinding */ }
    }
    meldingen(); setInterval(meldingen, 30000);
    document.addEventListener('visibilitychange', meldingen);
    addEventListener('c3-meldingen-gezien', meldingen);
  });
})();
