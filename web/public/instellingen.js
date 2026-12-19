// Instellingen: meldingen op dit apparaat.
(() => {
  'use strict';
  const $ = (i) => document.getElementById(i);
  async function vraag(url, inhoud) {
    const kop = { 'X-Dock': '1' };
    if (inhoud !== undefined) kop['Content-Type'] = 'application/json';
    const r = await fetch(url, inhoud === undefined ? { cache: 'no-store', headers: kop } : { method: 'POST', headers: kop, body: JSON.stringify(inhoud) });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(j.fout || j.error || 'Er ging iets mis');
    return j;
  }
  /* ---------- meldingen op dit apparaat ---------- */
  fetch('/api/versie').then((r) => r.json()).then((j) => { $('versie').textContent = 'Cockpit ' + j.versie; }).catch(() => {});
  const kan = window.isSecureContext && 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
  let publiek = null, sub = null, tekst = '';
  async function toon() {
    if (!kan) { $('uitleg').textContent = !window.isSecureContext ? 'Meldingen werken alleen via https. Open Cockpit via een domeinnaam in plaats van een IP-adres.' : 'Deze browser ondersteunt geen meldingen. Op iPhone en iPad: voeg Cockpit toe aan het beginscherm en open de app daar.'; return; }
    const j = await vraag('/api/push'); publiek = j.publiek;
    const reg = await navigator.serviceWorker.register('/sw.js'); await navigator.serviceWorker.ready;
    sub = await reg.pushManager.getSubscription();
    // na een herinstallatie hoort een oude aanmelding bij een andere sleutel
    if (sub && sub.options.applicationServerKey && btoa(String.fromCharCode(...new Uint8Array(sub.options.applicationServerKey))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '') !== publiek) { await sub.unsubscribe(); sub = null; }
    $('aanuit').disabled = false; $('aanuit').textContent = sub ? 'Meldingen uitzetten' : 'Meldingen aanzetten'; $('test').hidden = !sub;
    $('uitleg').textContent = tekst || `${sub ? 'Aan op dit apparaat.' : 'Uit op dit apparaat.'} Aangemelde apparaten: ${j.abonnees}.`;
  }
  $('aanuit').addEventListener('click', async () => {
    $('aanuit').disabled = true; tekst = '';
    try {
      const reg = await navigator.serviceWorker.ready;
      if (sub) { const e = sub.endpoint; await sub.unsubscribe(); await vraag('/api/push/uit', { endpoint: e }); }
      else {
        if ((await Notification.requestPermission()) !== 'granted') throw new Error('Meldingen zijn niet toegestaan. Sta ze toe in de browser- of apparaatinstellingen.');
        const key = Uint8Array.from(atob(publiek.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - publiek.length % 4) % 4)), (c) => c.charCodeAt(0));
        const nieuw = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key });
        await vraag('/api/push/aan', { abonnement: nieuw.toJSON() });
      }
    } catch (e) { tekst = e.message; }
    toon().catch((e) => { $('uitleg').textContent = e.message; });
  });
  $('test').addEventListener('click', async () => { try { await vraag('/api/push/test', { endpoint: sub.endpoint }); tekst = 'Testmelding verstuurd.'; } catch (e) { tekst = e.message; } toon(); });
  toon().catch((e) => { $('uitleg').textContent = e.message; });
})();
