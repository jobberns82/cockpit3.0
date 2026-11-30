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
      localStorage.setItem('gate_thema', t);
    } catch { /* geen opslag */ }
    document.querySelectorAll('.c3-thema button').forEach((b) => b.classList.toggle('on', b.dataset.t === t));
  }
  zet(lees());
  const pad = location.pathname;
  const deel = ['gebruik', 'schijven', 'containers', 'local', 'gate', 'instellingen', 'login'].find((d) => pad === '/' + d || pad.startsWith('/' + d + '/') || pad.startsWith('/' + d + '.')) || 'dashboard';
  doc.classList.add('c3', 'c3-' + deel);
  const naarLogin = () => { if (deel !== 'login') location.replace('/login.html?naar=' + encodeURIComponent(location.pathname)); };
  const echt = window.fetch.bind(window);
  window.fetch = async (...a) => { const r = await echt(...a); if (r.status === 401 && deel !== 'login') naarLogin(); return r; };
  if (deel === 'login') return;
  addEventListener('DOMContentLoaded', () => {
    const items = [['dashboard', '/', 'Dashboard'], ['gebruik', '/gebruik/', 'Gebruik'], ['schijven', '/schijven/', 'Schijven'], ['containers', '/containers/', 'Containers'], ['gate', '/gate/', 'Toegang'], ['local', '/local/', 'Lokaal'], ['instellingen', '/instellingen', 'Instellingen']];
    const nav = document.createElement('div');   // geen <nav>: Gate heeft eigen stijlen en knoppen daarop
    nav.setAttribute('role', 'navigation');
    nav.className = 'c3-menu'; nav.setAttribute('aria-label', 'Hoofdmenu');
    nav.innerHTML = `<div class="c3-in"><a class="c3-merk" href="/"><img src="/icon.svg" alt=""><span>Cock<b>pit</b></span></a>
      <div class="c3-tabs">${items.map(([id, url, naam]) => `<a href="${url}"${id === deel ? ' class="on" aria-current="page"' : ''}>${naam}</a>`).join('')}</div>
      <div class="c3-rechts"><div class="c3-thema" role="group" aria-label="Dag- en nachtmodus"><button type="button" data-t="auto" title="Volgt je apparaat">Auto</button><button type="button" data-t="light" title="Dagmodus">☀︎</button><button type="button" data-t="dark" title="Nachtmodus">☾</button></div>
      <button type="button" class="c3-uit" title="Uitloggen" aria-label="Uitloggen"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M9 20H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h3"/><path d="M16 16l4-4-4-4M20 12H10"/></svg></button></div></div>`;
    document.body.prepend(nav);
    nav.querySelector('.c3-thema').addEventListener('click', (e) => { const b = e.target.closest('button'); if (b) zet(b.dataset.t); });
    nav.querySelector('.c3-uit').addEventListener('click', async () => { try { await echt('/api/uitloggen', { method: 'POST' }); } catch { /* geen verbinding */ } location.replace('/login.html'); });
    zet(lees());
    const aan = nav.querySelector('.c3-tabs a.on'); if (aan) aan.parentElement.scrollLeft = aan.offsetLeft - 40;
  });
})();
