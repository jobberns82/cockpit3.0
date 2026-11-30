// Web Push zonder extra pakketten: VAPID (RFC 8292) en berichtversleuteling (RFC 8291, aes128gcm).
'use strict';
const crypto = require('crypto');
const https = require('https');
const http = require('http');

const b64u = b => Buffer.from(b).toString('base64url');
const ub64 = s => Buffer.from(String(s), 'base64url');

/* ---------- VAPID-sleutels ---------- */
function nieuweSleutels() {
  const { privateKey, publicKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  return { prive: privateKey.export({ format: 'jwk' }), publiek: publicKey.export({ format: 'jwk' }) };
}
// uitgepakt punt (0x04 || x || y), zo vraagt de browser om de applicationServerKey
function publiekPunt(jwk) { return Buffer.concat([Buffer.from([4]), ub64(jwk.x), ub64(jwk.y)]); }

function vapidKop(endpoint, sleutels, onderwerp) {
  const aud = new URL(endpoint).origin;
  const kop = b64u(JSON.stringify({ typ: 'JWT', alg: 'ES256' }));
  const claims = b64u(JSON.stringify({ aud, exp: Math.floor(Date.now() / 1000) + 12 * 3600, sub: onderwerp }));
  const sleutel = crypto.createPrivateKey({ key: sleutels.prive, format: 'jwk' });
  const handtekening = crypto.sign('sha256', Buffer.from(`${kop}.${claims}`), { key: sleutel, dsaEncoding: 'ieee-p1363' });
  return `vapid t=${kop}.${claims}.${b64u(handtekening)}, k=${b64u(publiekPunt(sleutels.publiek))}`;
}

/* ---------- versleutelen (RFC 8291, aes128gcm) ---------- */
// opties.salt en opties.ecdh alleen voor tests met de voorbeeldwaarden uit de RFC
function versleutel(tekst, uaPubliek, authGeheim, opties = {}) {
  const ua = Buffer.isBuffer(uaPubliek) ? uaPubliek : ub64(uaPubliek), auth = Buffer.isBuffer(authGeheim) ? authGeheim : ub64(authGeheim);
  if (ua.length !== 65 || ua[0] !== 4) throw new Error('Ongeldige p256dh-sleutel');
  if (auth.length !== 16) throw new Error('Ongeldig auth-geheim');
  const ecdh = opties.ecdh || (() => { const e = crypto.createECDH('prime256v1'); e.generateKeys(); return e; })();
  const asPubliek = ecdh.getPublicKey(), salt = opties.salt || crypto.randomBytes(16);
  const gedeeld = ecdh.computeSecret(ua);
  const ikm = Buffer.from(crypto.hkdfSync('sha256', gedeeld, auth, Buffer.concat([Buffer.from('WebPush: info\0'), ua, asPubliek]), 32));
  const cek = Buffer.from(crypto.hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: aes128gcm\0'), 16));
  const nonce = Buffer.from(crypto.hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: nonce\0'), 12));
  const cijfer = crypto.createCipheriv('aes-128-gcm', cek, nonce);
  const data = Buffer.concat([cijfer.update(Buffer.concat([Buffer.from(tekst), Buffer.from([2])])), cijfer.final(), cijfer.getAuthTag()]);   // 0x02: laatste (enige) blok
  const rs = Buffer.alloc(4); rs.writeUInt32BE(4096);
  return Buffer.concat([salt, rs, Buffer.from([asPubliek.length]), asPubliek, data]);
}

/* ---------- verzenden ---------- */
// Alleen de bekende pushdiensten van de browsers: de server doet nooit een verzoek naar een willekeurig adres.
const DIENSTEN_EXACT = ['fcm.googleapis.com', 'android.googleapis.com'];
const DIENSTEN_ACHTERVOEGSEL = ['.push.services.mozilla.com', '.push.apple.com', '.notify.windows.com'];
function endpointToegestaan(endpoint, testToegestaan) {
  let u; try { u = new URL(endpoint); } catch { return false; }
  if (testToegestaan && u.hostname === '127.0.0.1') return true;   // alleen voor tests
  return u.protocol === 'https:' && !u.port && (DIENSTEN_EXACT.includes(u.hostname) || DIENSTEN_ACHTERVOEGSEL.some(d => u.hostname.endsWith(d)));
}

// geeft { ok, status } terug; status 404 of 410 betekent dat de aanmelding niet meer geldig is
function verstuur(abonnement, bericht, { sleutels, onderwerp, ttl = 86400, urgentie = 'normal' }) {
  return new Promise(klaar => {
    try {
      const body = versleutel(JSON.stringify(bericht), abonnement.keys.p256dh, abonnement.keys.auth);
      const u = new URL(abonnement.endpoint), client = u.protocol === 'http:' ? http : https;
      const req = client.request(u, {
        method: 'POST', timeout: 15000,
        headers: { 'Content-Encoding': 'aes128gcm', 'Content-Type': 'application/octet-stream', 'Content-Length': body.length, TTL: String(ttl), Urgency: urgentie, Authorization: vapidKop(abonnement.endpoint, sleutels, onderwerp) },
      }, res => { res.resume(); res.on('end', () => klaar({ ok: res.statusCode >= 200 && res.statusCode < 300, status: res.statusCode })); });
      req.on('timeout', () => req.destroy(new Error('Time-out')));
      req.on('error', e => klaar({ ok: false, status: 0, fout: e.message }));
      req.end(body);
    } catch (e) { klaar({ ok: false, status: 0, fout: e.message }); }   // nooit een fout doorgeven: een mislukte push mag de app niet raken
  });
}

module.exports = { nieuweSleutels, publiekPunt, vapidKop, versleutel, verstuur, endpointToegestaan, b64u, ub64 };
