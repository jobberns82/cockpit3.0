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

  const containers = {
    knop: 'Opslaan',
    laad: () => vraag('/containers/api/containers?stil=1'),
    teken({ containers: lijst, meta }) {
      const w = meta.autoWindow || { on: false, from: '03:00', to: '05:00' };
      const kanAuto = (c) => !c.self && c.update && ['update', 'actueel', 'fout', 'overgeslagen'].includes(c.update.status);
      const kanHeel = (c) => !c.self && ((c.state === 'running' && /\((healthy|unhealthy|health: starting)\)/.test(c.status || '')) || c.heal);
      const rijen = lijst.filter((c) => !c.self).sort((a, b) => a.name.localeCompare(b.name)).map((c) => {
        const a = kanAuto(c) || c.auto, h = kanHeel(c);
        if (!a && !h) return '';
        return `<div class="regel"><span title="${esc(c.name)}">${esc(c.name)}</span><span>${a ? vink('auto:' + c.name, c.auto, 'Auto', `data-soort="auto" data-naam="${esc(c.name)}" aria-label="${esc(c.name)} automatisch bijwerken"`) : ''}</span><span>${h ? vink('heal:' + c.name, c.heal, 'Herstellen', `data-soort="heal" data-naam="${esc(c.name)}" aria-label="${esc(c.name)} herstellen bij ongezond"`) : ''}</span></div>`;
      }).join('');
      return `${meta.persistent === false ? '<p style="color:var(--warn)">Er is geen map gekoppeld voor opslag: deze instellingen gaan verloren bij een herstart van de containermotor.</p>' : ''}
        <h3>Updates</h3><div class="velden">
        <label class="veld">Zoeken naar updates${keuze('interval', meta.intervalMin ?? 60, [[0, 'Uit (alleen handmatig)'], [15, 'Elke 15 minuten'], [30, 'Elke 30 minuten'], [60, 'Elk uur'], [180, 'Elke 3 uur'], [360, 'Elke 6 uur'], [1440, 'Elke dag']])}</label>
        <label class="veld">Nieuwe updates melden${keuze('melden', meta.notifyUpdates || 'uit', [['uit', 'Uit'], ['direct', 'Direct'], ['dagelijks', 'Eén keer per dag']])}</label>
        ${vink('venster', w.on, 'Automatisch bijwerken alleen binnen een tijdvenster')}
        <label class="veld">Van<input type="time" name="van" required value="${esc(w.from)}"></label>
        <label class="veld">Tot<input type="time" name="tot" required value="${esc(w.to)}"></label></div>
        <h3>Per container</h3>
        <p class="c3-sub"><b>Auto</b> werkt de container bij zodra er een update is. <b>Herstellen</b> herstart hem als hij na 90 seconden nog ongezond is, hooguit 3 keer per uur.</p>
        ${rijen ? `<div class="tabel">${rijen}</div>` : '<p class="c3-sub">Nog niets te kiezen. Zoek eerst naar updates op de pagina Containers.</p>'}
        <p class="c3-sub" style="margin-top:12px">Bijwerken, geschiedenis en opruimen vind je op <a href="/containers/">Containers</a>, knop Beheer.</p>`;
    },
    na(f) {
      const v = () => { f.elements.van.disabled = f.elements.tot.disabled = !aan(f, 'venster'); };
      f.elements.venster.addEventListener('change', v); v();
    },
    async bewaar(f, data, gewijzigd) {
      const algemeen = {};
      if (gewijzigd('interval')) algemeen.intervalMin = +waarde(f, 'interval');
      if (gewijzigd('melden')) algemeen.notifyUpdates = waarde(f, 'melden');
      if (['venster', 'van', 'tot'].some(gewijzigd)) algemeen.autoWindow = { on: aan(f, 'venster'), from: waarde(f, 'van'), to: waarde(f, 'tot'), tz: Intl.DateTimeFormat().resolvedOptions().timeZone || '' };
      if (Object.keys(algemeen).length) await vraag('/containers/api/settings', algemeen);
      for (const x of f.querySelectorAll('[data-soort]')) {
        if (gewijzigd(x.name)) await vraag('/containers/api/' + x.dataset.soort, { name: x.dataset.naam, enabled: x.checked });
      }
    },
  };

  const SOORTEN = [['denied', 'Geweigerde inlogpoging'], ['tunnel', 'Tunnel niet verbonden'], ['open', 'Dienst extern zonder beveiliging'], ['cert', 'Certificaat verloopt binnenkort'], ['success', 'Geslaagde inlog']];
  const toegang = {
    knop: 'Opslaan en testen',
    async laad() {
      const [s, p] = await Promise.all([vraag('/gate/api/settings'), vraag('/gate/api/push').catch(() => null)]);
      return { s, p };
    },
    teken({ s, p }) {
      const tekst = (naam, label, extra) => `<label class="veld">${label}<input name="${naam}" ${extra}></label>`;
      const geheim = (naam, label) => tekst(naam, label, `type="password" autocomplete="new-password" placeholder="${s[naam + '_set'] ? 'Opgeslagen (leeg laten om te houden)' : 'Nog niet ingevuld'}"`);
      return `<h3>Koppelingen</h3><div class="velden">
        ${tekst('domain', 'Domein', `value="${esc(s.domain)}" placeholder="voorbeeld.nl" autocapitalize="none" autocomplete="off"`)}
        ${geheim('cf_token', 'Cloudflare API-token')}
        ${tekst('npm_url', 'Adres van NPM (zelfde IP-adres als in je tunnelroutes)', `value="${esc(s.npm_url)}" placeholder="http://192.168.1.10:81" autocapitalize="none" autocomplete="off"`)}
        ${tekst('npm_email', 'E-mailadres van het NPM-account', `type="email" value="${esc(s.npm_email)}" autocomplete="off"`)}
        ${geheim('npm_password', 'Wachtwoord van het NPM-account')}
        ${vink('demo', s.demo, 'Demomodus (voorbeeldgegevens)')}</div>
        <p class="c3-sub" style="margin-top:10px">Nodige rechten van het Cloudflare-token: Cloudflare Tunnel (Edit), Access Apps and Policies (Edit), Access Audit Logs (Read), Access Organizations (Revoke), Zone (Read), DNS (Edit). NPM-account: Proxy Hosts (Manage), Certificates (View Only).</p>
        <h3>Meldingen</h3>${p ? `<div class="vinken">${SOORTEN.map(([k, t]) => vink('soort:' + k, p.types[k], t)).join('')}</div><p class="c3-sub">De keuze geldt voor alle apparaten. Cockpit controleert elke twee minuten.</p>` : '<p class="c3-sub">De keuzes konden niet worden geladen.</p>'}`;
    },
    async bewaar(f, { p }, gewijzigd) {
      if (p && SOORTEN.some(([k]) => gewijzigd('soort:' + k))) await vraag('/gate/api/push/types', { types: Object.fromEntries(SOORTEN.map(([k]) => [k, aan(f, 'soort:' + k)])) });
      const velden = ['domain', 'cf_token', 'npm_url', 'npm_email', 'npm_password'];
      if (![...velden, 'demo'].some(gewijzigd)) return;
      await vraag('/gate/api/settings', { demo: aan(f, 'demo'), ...Object.fromEntries(velden.map((n) => [n, waarde(f, n)])) });
      try {
        let d = await vraag('/gate/api/overview?refresh=1');
        for (let i = 0; d.updating && i < 20; i++) { await new Promise((r) => setTimeout(r, 1500)); d = await vraag('/gate/api/overview'); }
        if (d.updating) return 'Opgeslagen. Het uitlezen loopt nog.';
        if (d.complete) return 'Opgeslagen. Alles is uitgelezen.';
        return { fout: [d.missing.length ? `Opgeslagen. Nog invullen: ${d.missing.join(', ')}.` : 'Opgeslagen.', ...d.errors].join(' ') };
      } catch (e) { return { fout: `Opgeslagen, maar testen lukte niet: ${e.message}` }; }
    },
  };

  // diensten per stack; een stack met één container telt als los
  function groepen(diensten) {
    const docker = diensten.filter((s) => s.source === 'docker'), n = {}, g = new Map();
    for (const s of docker) if (s.stack) n[s.stack] = (n[s.stack] || 0) + 1;
    for (const s of docker) { const k = s.stack && n[s.stack] > 1 ? s.stack : ''; if (!g.has(k)) g.set(k, []); g.get(k).push(s); }
    return [...g].sort((a, b) => (!a[0]) - (!b[0]) || a[0].localeCompare(b[0])).map(([stack, lijst]) => ({ stack, lijst: lijst.sort((a, b) => a.name.localeCompare(b.name)) }));
  }
  const lokaal = {
    knop: 'Opslaan',
    laad: () => vraag('/local/api/services'),
    teken(s) {
      return `<h3>Adres</h3><div class="velden"><label class="veld">Lokaal IP-adres<input name="ip" value="${esc(s.ip)}" placeholder="leeg = adres van deze pagina" autocapitalize="none" autocomplete="off"></label></div>
        <h3>Zichtbare diensten</h3><p class="c3-sub">Vink uit wat je niet in het overzicht wilt zien. De containers zelf blijven gewoon draaien.</p>
        ${groepen(s.services).map((g) => `<fieldset><div class="groepkop"><b>${g.stack ? 'Stack ' + esc(g.stack) : 'Losse diensten'}</b>${g.stack ? '<button type="button" class="c3-knop klein" data-alles="1">Alles tonen</button><button type="button" class="c3-knop klein" data-alles="">Alles verbergen</button>' : ''}</div><div class="vinken">${g.lijst.map((d) => vink('dienst:' + d.name, !d.hidden, esc(d.name), `data-dienst="${esc(d.name)}"`)).join('')}</div></fieldset>`).join('') || '<p class="c3-sub">Nog geen diensten gevonden.</p>'}
        <p class="c3-sub" style="margin-top:12px">Eigen links, poorten, logo's en de volgorde pas je aan op <a href="/local/">Lokaal</a>.</p>`;
    },
    na(f, klaar) {
      f.addEventListener('click', (e) => {
        const b = e.target.closest('[data-alles]'); if (!b) return;
        b.closest('fieldset').querySelectorAll('[data-dienst]').forEach((x) => { x.checked = !!b.dataset.alles; });
        klaar();
      });
    },
    async bewaar(f, data, gewijzigd) {
      // eerst de actuele stand ophalen, zodat links en volgorde die intussen zijn aangepast blijven staan
      const nu = await vraag('/local/api/services');
      if (nu.dockerOk === false) throw new Error('Docker is niet bereikbaar. Probeer het zo opnieuw.');
      const verborgen = new Set(nu.hidden);
      for (const x of f.querySelectorAll('[data-dienst]')) if (gewijzigd(x.name)) { if (x.checked) verborgen.delete(x.dataset.dienst); else verborgen.add(x.dataset.dienst); }
      await vraag('/local/api/config', { ip: gewijzigd('ip') ? waarde(f, 'ip').trim() : nu.ip, manual: nu.manual, hidden: [...verborgen], overrides: nu.overrides, logoMap: nu.logoMap, order: nu.order || [], links: nu.links || [] });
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

  const alle = [sectie('schijven', schijven), sectie('containers', containers), sectie('toegang', toegang), sectie('lokaal', lokaal)];
  // pas na het laden staat de gevraagde sectie op haar uiteindelijke plek
  Promise.allSettled(alle).then(() => { const doel = location.hash && $(location.hash.slice(1)); if (doel) doel.scrollIntoView(); });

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
