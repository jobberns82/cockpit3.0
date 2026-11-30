// Geschiedenis van de meldingen die Cockpit heeft verstuurd.
(() => {
  'use strict';
  const $ = (i) => document.getElementById(i);
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  let toonNieuw = null; // wat bij het openen nieuw was, blijft zo gemarkeerd tot je de pagina verlaat
  let getekend = '';
  function dag(t) {
    const d = new Date(t), nu = new Date(), gisteren = new Date(nu.getFullYear(), nu.getMonth(), nu.getDate() - 1);
    if (d.toDateString() === nu.toDateString()) return 'Vandaag';
    if (d.toDateString() === gisteren.toDateString()) return 'Gisteren';
    return d.toLocaleDateString('nl-NL', { weekday: 'long', day: 'numeric', month: 'long' });
  }
  async function laad() {
    if (document.hidden) return;
    let j;
    try { const r = await fetch('/api/meldingen', { cache: 'no-store' }); if (!r.ok) throw new Error(); j = await r.json(); }
    catch { if (!getekend) $('sub').textContent = 'De meldingen konden niet worden geladen.'; return; }
    if (toonNieuw === null) toonNieuw = j.gezien;
    const l = j.meldingen;
    $('sub').textContent = `De laatste ${j.maximum} meldingen van alle onderdelen`;
    $('wis').hidden = !l.length;
    const groepen = [];
    for (const m of l) { const d = dag(m.tijd); if (!groepen.length || groepen[groepen.length - 1][0] !== d) groepen.push([d, []]); groepen[groepen.length - 1][1].push(m); }
    const html = groepen.map(([d, lijst]) => `<section class="c3-kaart"><h2>${esc(d)}</h2>${lijst.map((m) => `<a class="melding${/weer in orde/i.test(m.titel) ? ' goed' : ''}${m.id > toonNieuw ? ' nieuw' : ''}" href="${esc(m.url)}"><i></i><time>${new Date(m.tijd).toLocaleTimeString('nl-NL', { hour: '2-digit', minute: '2-digit' })}</time><div><b>${esc(m.titel)}</b><span>${esc(m.tekst)}</span></div></a>`).join('')}</section>`).join('')
      || '<section class="c3-kaart"><p class="c3-sub">Nog geen meldingen. Zodra Cockpit iets meldt, zie je het hier terug.</p></section>';
    if (html !== getekend) { getekend = html; $('lijst').innerHTML = html; }
    if (l.length && l[0].id > j.gezien) {
      await fetch('/api/meldingen/gezien', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ tot: l[0].id }) });
      dispatchEvent(new Event('c3-meldingen-gezien'));
    }
  }
  $('wis').addEventListener('click', async () => {
    if (!confirm('Alle meldingen uit de geschiedenis wissen?')) return;
    await fetch('/api/meldingen/wissen', { method: 'POST' });
    dispatchEvent(new Event('c3-meldingen-gezien')); laad();
  });
  addEventListener('DOMContentLoaded', laad);
  setInterval(laad, 30000);
  document.addEventListener('visibilitychange', laad);
})();
