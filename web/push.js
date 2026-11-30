// Web push voor Cockpit, zonder extra pakketten: VAPID (RFC 8292), versleuteling (RFC 8291, aes128gcm) en de regels die voorkomen dat je overspoeld wordt.
'use strict';
const crypto = require('crypto');
const fs = require('fs');
const http = require('http');
const https = require('https');

const b64u = b => Buffer.from(b).toString('base64url');
const vanB64u = s => Buffer.from(String(s), 'base64url');

/* ---------- sleutels (VAPID): één keer gemaakt en bewaard in de datamap, nooit in de repository ---------- */
function laadSleutels(bestand) {
  let jwk = null;
  try { jwk = JSON.parse(fs.readFileSync(bestand, 'utf8')); } catch {}
  if (!jwk || !jwk.d || !jwk.x || !jwk.y) {
    const { privateKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
    const e = privateKey.export({ format: 'jwk' });
    jwk = { d: e.d, x: e.x, y: e.y };
    try { fs.writeFileSync(bestand, JSON.stringify(jwk), { mode: 0o600 }); } catch (er) { console.error('VAPID-sleutel bewaren mislukt:', er.message); }
  }
  const privaat = crypto.createPrivateKey({ key: { kty: 'EC', crv: 'P-256', ...jwk }, format: 'jwk' });
  const publiek = b64u(Buffer.concat([Buffer.from([4]), vanB64u(jwk.x), vanB64u(jwk.y)]));   // 65 bytes, zoals de browser het wil
  return { privaat, publiek };
}

function vapidKop(endpoint, sleutels, contact) {
  const kop = b64u(JSON.stringify({ typ: 'JWT', alg: 'ES256' }));
  const claims = b64u(JSON.stringify({ aud: new URL(endpoint).origin, exp: Math.floor(Date.now() / 1000) + 12 * 3600, sub: contact }));
  const sig = crypto.sign('sha256', Buffer.from(kop + '.' + claims), { key: sleutels.privaat, dsaEncoding: 'ieee-p1363' });
  return `vapid t=${kop}.${claims}.${b64u(sig)}, k=${sleutels.publiek}`;
}

/* ---------- versleutelen van de inhoud (RFC 8291) ---------- */
// opt.salt en opt.ephemeral (privésleutel) zijn alleen voor de test met het voorbeeld uit de RFC.
function versleutel(inhoud, p256dh, auth, opt = {}) {
  const ua = vanB64u(p256dh), authGeheim = vanB64u(auth);
  const ecdh = crypto.createECDH('prime256v1');
  if (opt.ephemeral) ecdh.setPrivateKey(vanB64u(opt.ephemeral)); else ecdh.generateKeys();
  const mijnPubliek = ecdh.getPublicKey();
  const geheim = ecdh.computeSecret(ua);
  const salt = opt.salt ? vanB64u(opt.salt) : crypto.randomBytes(16);
  const hkdf = (ikm, s, info, n) => Buffer.from(crypto.hkdfSync('sha256', ikm, s, info, n));
  const prk = hkdf(geheim, authGeheim, Buffer.concat([Buffer.from('WebPush: info\0'), ua, mijnPubliek]), 32);
  const cek = hkdf(prk, salt, Buffer.from('Content-Encoding: aes128gcm\0'), 16);
  const nonce = hkdf(prk, salt, Buffer.from('Content-Encoding: nonce\0'), 12);
  const c = crypto.createCipheriv('aes-128-gcm', cek, nonce);
  const ct = Buffer.concat([c.update(Buffer.concat([Buffer.from(inhoud), Buffer.from([2])])), c.final(), c.getAuthTag()]);
  const kop = Buffer.alloc(21); salt.copy(kop, 0); kop.writeUInt32BE(4096, 16); kop[20] = mijnPubliek.length;
  return Buffer.concat([kop, mijnPubliek, ct]);
}

/* ---------- versturen naar de pushdienst van de browser (Apple, Google, Mozilla) ---------- */
function verstuur(abonnement, bericht, sleutels, contact, opt = {}) {
  return new Promise((ok, mis) => {
    const url = new URL(abonnement.endpoint);
    if (url.protocol !== 'https:' && !(opt.toestaanHttp && url.protocol === 'http:')) return mis(new Error('Alleen https-adressen zijn toegestaan'));
    const body = versleutel(JSON.stringify(bericht), abonnement.keys.p256dh, abonnement.keys.auth);
    const r = (url.protocol === 'http:' ? http : https).request(url, { method: 'POST', timeout: 15000, headers: {
      Authorization: vapidKop(abonnement.endpoint, sleutels, contact), 'Content-Encoding': 'aes128gcm', 'Content-Type': 'application/octet-stream',
      'Content-Length': body.length, TTL: String(opt.ttl || 3600), Urgency: opt.urgentie || 'normal' } }, res => { res.resume(); res.on('end', () => ok({ status: res.statusCode })); });
    r.on('timeout', () => r.destroy(new Error('Pushdienst reageert niet'))); r.on('error', mis); r.end(body);
  });
}

/* ---------- de regels: wanneer wordt er echt een melding gestuurd ---------- */
// Doel: nooit 25 meldingen. Een probleem moet eerst een tijd aanhouden, meldingen worden gebundeld in één bericht,
// er is hooguit één bericht per kwartier, dezelfde melding komt hooguit eens per 6 uur terug en 's nachts is het stil.
const GAP = 15 * 60000, HERHAAL = 6 * 3600000, HERSTEL_NA = 10 * 60000;
const nieuweStaat = (opgeslagen = {}) => ({ actief: new Map(), opgelost: [], laatst: opgeslagen.laatst || 0, lastSent: { ...(opgeslagen.lastSent || {}) } });
function bewaar(s) { const grens = Date.now() - 7 * 86400000, l = {}; for (const [k, t] of Object.entries(s.lastSent)) if (t > grens) l[k] = t; return { laatst: s.laatst, lastSent: l }; }
const regels = lijst => lijst.length <= 4 ? lijst.join('\n') : lijst.slice(0, 3).join('\n') + `\n+${lijst.length - 3} meer`;
function isStil(datum, tz, van, tot) {
  const u = +new Intl.DateTimeFormat('en-GB', { timeZone: tz, hour: 'numeric', hourCycle: 'h23' }).format(datum);
  return van > tot ? u >= van || u < tot : u >= van && u < tot;
}
// lijst: [{ key, tekst, min }] met min = hoe lang (ms) het probleem moet aanhouden voor het gemeld wordt. Geeft een bericht of null.
function stap(s, lijst, nuT, o = {}) {
  const { stil = false, mag = true } = o, bestaand = new Set(lijst.map(x => x.key));
  for (const x of lijst) {
    const a = s.actief.get(x.key);
    if (a) { a.tekst = x.tekst; a.min = x.min; } else { s.actief.set(x.key, { sinds: nuT, tekst: x.tekst, min: x.min, gemeld: null }); s.opgelost = s.opgelost.filter(y => y.key !== x.key); }
  }
  for (const [k, a] of [...s.actief]) if (!bestaand.has(k)) { s.actief.delete(k); if (a.gemeld) s.opgelost.push({ key: k, tekst: a.tekst, t: nuT }); }
  s.opgelost = s.opgelost.filter(x => nuT - x.t < 24 * 3600000);
  if (!mag || stil || nuT - s.laatst < GAP) return null;
  const nieuw = [...s.actief].filter(([k, a]) => !a.gemeld && nuT - a.sinds >= a.min && nuT - (s.lastSent[k] || 0) >= HERHAAL);
  if (nieuw.length) {
    for (const [k, a] of nieuw) { a.gemeld = nuT; s.lastSent[k] = nuT; }
    s.laatst = nuT;
    return { titel: 'Cockpit vraagt aandacht', tekst: regels(nieuw.map(([, a]) => a.tekst)), tag: 'cockpit' };
  }
  const klaar = s.opgelost.filter(x => nuT - x.t >= HERSTEL_NA);
  if (klaar.length && ![...s.actief.values()].some(a => a.gemeld)) {   // pas als alles wat gemeld was weer rustig is
    s.opgelost = s.opgelost.filter(x => !klaar.includes(x)); s.laatst = nuT;
    return { titel: 'Cockpit: weer in orde', tekst: regels(['Opgelost:', ...klaar.map(x => x.tekst)]), tag: 'cockpit' };
  }
  return null;
}

module.exports = { laadSleutels, vapidKop, versleutel, verstuur, nieuweStaat, bewaar, stap, isStil, regels, GAP, HERHAAL };
