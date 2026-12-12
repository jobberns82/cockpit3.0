// Alle instellingen op één pagina. Niets verandert voordat je op Opslaan klikt.
(() => {
  'use strict';
  const $ = (i) => document.getElementById(i);
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  async function vraag(url, inhoud) {
    const kop = { 'X-Dock': '1' };
    if (inhoud !== undefined) kop['Content-Type'] = 'application/json';
    const r = await fetch(url, inhoud === undefined ? { cache: 'no-store', headers: kop } : { method: 'POST', headers: kop, body: JSON.stringify(inhoud) });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(j.fout || j.error || 'Er ging iets mis');
    return j;
  }
  const vink = (naam, aan, tekst, extra = '') => `<label class="vink"><input type="checkbox" name="${esc(naam)}"${aan ? ' checked' : ''} ${extra}><span>${tekst}</span></label>`;
  const keuze = (naam, waarde, opties) => `<select name="${naam}">${opties.map(([v, t]) => `<option value="${v}"${String(v) === String(waarde) ? ' selected' : ''}>${t}</option>`).join('')}</select>`;
  const aan = (form, naam) => form.elements[naam].checked;
  const waarde = (form, naam) => form.elements[naam].value;

  /* ---------- de secties: laad → teken → bewaar ---------- */
  const schijven = {
    knop: 'Opslaan',
    laad: () => vraag('/schijven/api/status'),
    teken(s) {
      const i = s.instellingen;
      return `<h3>Uitlezen</h3><div class="velden">
        <label class="veld">S.M.A.R.T. automatisch uitlezen${keuze('frequentie', i.frequentie, [[0, 'Alleen handmatig'], [1, 'Elke minuut'], [5, 'Elke 5 minuten'], [15, 'Elk kwartier'], [30, 'Elk halfuur'], [60, 'Elk uur'], [120, 'Elke 2 uur'], [360, 'Elke 6 uur'], [720, 'Elke 12 uur'], [1440, 'Eén keer per dag']])}</label>
        <label class="veld">Temperatuur bewaren (dagen)<input type="number" name="bewaren" min="1" max="365" required value="${esc(i.bewaren)}"></label>
        ${vink('nietWekken', i.nietWekken, 'Slapende schijven niet wekken')}</div>
        <h3>Namen</h3><div class="velden">${s.schijven.map((d) => `<label class="veld">${esc(d.apparaat)} · ${esc(d.model)}<input type="text" maxlength="40" data-schijf="${esc(d.id)}" name="naam:${esc(d.id)}" value="${esc(i.namen[d.id] || '')}" placeholder="${esc((d.partities[0] && d.partities[0].naam) || d.model)}"></label>`).join('') || '<p class="c3-sub">Nog geen schijven gevonden.</p>'}</div>
        <p class="c3-sub" style="margin-top:8px">Laat een naam leeg om de naam van de map te gebruiken.</p>`;
    },
    async bewaar(f, s) {
      // namen van schijven die nu niet zichtbaar zijn blijven bewaard
      const namen = { ...s.instellingen.namen };
      f.querySelectorAll('[data-schijf]').forEach((x) => { namen[x.dataset.schijf] = x.value.trim(); });
      await vraag('/schijven/api/instellingen', { frequentie: +waarde(f, 'frequentie'), bewaren: +waarde(f, 'bewaren'), nietWekken: aan(f, 'nietWekken'), namen });
    },
  };

  /* ---------- gedeeld gedrag ---------- */
  const open = new Set(); // secties met niet-opgeslagen wijzigingen
  const stand = (form) => Object.fromEntries([...form.elements].filter((x) => x.name).map((x) => [x.name, x.type === 'checkbox' ? x.checked : x.value]));

  async function sectie(id, def, melding) {
    const kaart = $(id), titel = kaart.querySelector('h2');
    kaart.replaceChildren(titel);
    let data;
    try { data = await def.laad(); } catch (e) {
      kaart.insertAdjacentHTML('beforeend', `<p style="color:var(--bad)">Niet bereikbaar: ${esc(e.message)}</p><button type="button" class="c3-knop">Opnieuw proberen</button>`);
      kaart.querySelector('button').addEventListener('click', () => sectie(id, def));
      return;
    }
    const form = document.createElement('form');
    form.noValidate = false;
    form.innerHTML = `<fieldset class="inhoud">${def.teken(data)}</fieldset><div class="voet"><p class="staat" role="status"></p><button type="button" class="c3-knop herstel" disabled>Ongedaan maken</button><button type="submit" class="c3-knop prim" disabled>${def.knop}</button></div>`;
    kaart.append(form);
    const staat = form.querySelector('.staat'), herstel = form.querySelector('.herstel'), opslaan = form.querySelector('[type="submit"]');
    const zeg = (tekst, soort = '') => { staat.textContent = tekst; staat.className = 'staat ' + soort; };
    let begin;
    const gewijzigd = (naam) => stand(form)[naam] !== begin[naam];
    const kijk = () => {
      const vuil = Object.keys(begin).some(gewijzigd);
      herstel.disabled = opslaan.disabled = !vuil;
      if (vuil) { open.add(id); zeg('Nog niet opgeslagen', 'open'); } else { open.delete(id); zeg(''); }
    };
    if (def.na) def.na(form, () => kijk());
    begin = stand(form);
    open.delete(id);
    if (melding) zeg(melding.fout || melding, melding.fout ? 'fout' : 'goed');
    form.addEventListener('input', kijk);
    form.addEventListener('change', kijk);
    herstel.addEventListener('click', () => sectie(id, def));
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      if (opslaan.disabled) return;
      const inhoud = form.querySelector('.inhoud');
      herstel.disabled = opslaan.disabled = true; zeg('Opslaan…');
      try {
        const uit = await def.bewaar(form, data, gewijzigd);
        inhoud.disabled = true;
        await sectie(id, def, uit || 'Opgeslagen');
      } catch (err) {
        herstel.disabled = opslaan.disabled = false;
        zeg(`Niet (alles) opgeslagen: ${err.message}`, 'fout');
      }
    });
  }
  addEventListener('beforeunload', (e) => { if (open.size) { e.preventDefault(); e.returnValue = ''; } });

  const DEF = { schijven };
  const alle = Object.entries(DEF).map(([id, def]) => sectie(id, def));
  // pas na het laden staat de gevraagde sectie op haar uiteindelijke plek
  Promise.allSettled(alle).then(() => { const doel = location.hash && $(location.hash.slice(1)); if (doel) doel.scrollIntoView(); });

  /* ---------- back-up: downloaden en terugzetten, zonder wachtwoorden en tokens ---------- */
  const NAMEN = { schijven: 'Schijven' };
  const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
  const aantal = (n, een, meer) => `${n} ${n === 1 ? een : meer}`;
  const lees = {
    async schijven() { const i = (await vraag('/schijven/api/status')).instellingen; return { frequentie: i.frequentie, bewaren: i.bewaren, nietWekken: i.nietWekken, namen: i.namen }; },
  };
  const omschrijf = {
    schijven: (d) => `uitleesschema en ${aantal(Object.keys(d.namen || {}).length, 'eigen naam', 'eigen namen')}`,
  };
  // elke functie geeft eventueel een opmerking terug
  const zet = {
    schijven: async (d) => { await vraag('/schijven/api/instellingen', { frequentie: d.frequentie, bewaren: d.bewaren, nietWekken: d.nietWekken, namen: d.namen || {} }); },
  };
  const bzeg = (t, kleur = '') => { $('bstaat').textContent = t; $('bstaat').style.color = kleur; };
  $('exporteer').addEventListener('click', async () => {
    $('exporteer').disabled = true; bzeg('Instellingen verzamelen…');
    const uit = { soort: 'cockpit-instellingen', formaat: 1, gemaakt: new Date().toISOString() }, mist = [];
    for (const id of Object.keys(NAMEN)) { try { uit[id] = await lees[id](); } catch { mist.push(NAMEN[id]); } }
    $('exporteer').disabled = false;
    if (mist.length === Object.keys(NAMEN).length) return bzeg('Downloaden is niet gelukt: geen enkel onderdeel is bereikbaar.', 'var(--bad)');
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([JSON.stringify(uit, null, 2)], { type: 'application/json' }));
    a.download = `cockpit-instellingen-${new Date().toLocaleDateString('sv-SE')}.json`;
    document.body.append(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 60000);
    bzeg(mist.length ? `Gedownload, maar zonder: ${mist.join(', ')} (niet bereikbaar).` : 'Gedownload.', mist.length ? 'var(--warn)' : 'var(--ok)');
  });
  $('kies').addEventListener('click', () => $('bestand').click());
  $('bestand').addEventListener('change', async () => {
    const f = $('bestand').files[0]; $('bestand').value = '';
    if (!f) return;
    const vak = $('terug'); vak.hidden = true; bzeg('');
    let d, delen;
    try {
      if (f.size > 5e6) throw new Error('te groot');
      d = JSON.parse(await f.text());
      if (!isObj(d) || d.soort !== 'cockpit-instellingen' || d.formaat !== 1) throw new Error('onbekend');
      delen = Object.keys(NAMEN).filter((id) => isObj(d[id])).map((id) => [id, omschrijf[id](d[id])]);
      if (!delen.length) throw new Error('leeg');
    } catch { return bzeg('Dit is geen bruikbaar back-upbestand van Cockpit.', 'var(--bad)'); }
    const gemaakt = new Date(d.gemaakt);
    vak.innerHTML = `<h3>Wat wil je terugzetten?</h3><p class="c3-sub">${esc(f.name)}${isNaN(gemaakt) ? '' : ', gemaakt op ' + gemaakt.toLocaleString('nl-NL', { dateStyle: 'long', timeStyle: 'short' })}</p>
      ${delen.map(([id, t]) => vink('terug:' + id, true, `<b>${NAMEN[id]}</b>: ${esc(t)}`, `data-deel="${id}"`)).join('')}
      <div class="acties"><button type="button" class="c3-knop" id="annuleer">Annuleren</button><button type="button" class="c3-knop prim" id="doe">Terugzetten</button></div>`;
    vak.hidden = false;
    const kozen = () => [...vak.querySelectorAll('[data-deel]:checked')].map((x) => x.dataset.deel);
    vak.onchange = () => { $('doe').disabled = !kozen().length; };
    $('annuleer').onclick = () => { vak.hidden = true; };
    $('doe').onclick = async () => {
      const lijst = kozen();
      if (!confirm(`De huidige instellingen van ${lijst.map((id) => NAMEN[id]).join(', ')} worden overschreven${lijst.some((id) => open.has(id)) ? ', ook wat je nog niet had opgeslagen' : ''}. Doorgaan?`)) return;
      vak.hidden = true; $('kies').disabled = true; bzeg('Terugzetten…');
      const goed = [], mis = [];
      for (const id of lijst) {
        // terugzetten kan veilig twee keer: een korte hapering van een onderdeel vangen we zo op
        const keer = () => zet[id](d[id]).catch(async () => { await new Promise((r) => setTimeout(r, 1500)); return zet[id](d[id]); });
        try { const opm = await keer(); goed.push(NAMEN[id] + (opm ? ` (${opm})` : '')); }
        catch (e) { mis.push(`${NAMEN[id]}: ${e.message.replace(/\.$/, '')}`); }
        await sectie(id, DEF[id]);
      }
      $('kies').disabled = false;
      bzeg([goed.length ? `Teruggezet: ${goed.join(', ')}.` : '', mis.length ? `Niet (helemaal) gelukt: ${mis.join('; ')}.` : ''].join(' '), mis.length ? 'var(--bad)' : 'var(--ok)');
    };
  });

  /* ---------- meldingen op dit apparaat ---------- */
  fetch('/api/versie').then((r) => r.json()).then((j) => { $('versie').textContent = 'Cockpit ' + j.versie; }).catch(() => {});
  const kan = window.isSecureContext && 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
  let publiek = null, sub = null, tekst = '';
  async function toon() {
    if (!kan) { $('uitleg').textContent = !window.isSecureContext ? 'Meldingen werken alleen via https. Open Cockpit via je eigen interne domeinnaam in plaats van via het IP-adres.' : 'Deze browser ondersteunt hier geen meldingen. Op een iPhone: zet Cockpit eerst op het beginscherm en open hem daar.'; return; }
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
        if ((await Notification.requestPermission()) !== 'granted') throw new Error('Meldingen zijn niet toegestaan. Zet ze aan in de instellingen van je browser of telefoon.');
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
