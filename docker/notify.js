'use strict';
// Browsermeldingen (Web Push, VAPID) zonder extra pakketten. Alleen voor echt belangrijke gebeurtenissen.
const fs = require('fs');
const path = require('path');
const https = require('https');
const crypto = require('crypto');

const DATA_DIR = process.env.DOCK_DATA || '/data';
const FILE = path.join(DATA_DIR, 'push.json');
const SUBJECT = process.env.DOCK_VAPID_SUBJECT || 'mailto:dock@example.com';

let store = { vapid: null, subs: [] };
let persistent = false;

const b64u = (b) => Buffer.from(b).toString('base64url');

function save() {
  if (!persistent) return;
  try { fs.writeFileSync(FILE + '.tmp', JSON.stringify(store), { mode: 0o600 }); fs.renameSync(FILE + '.tmp', FILE); } catch (e) { console.error('Meldingen opslaan mislukt:', e.message); }
}

function init() {
  try { store = { ...store, ...JSON.parse(fs.readFileSync(FILE, 'utf8')) }; persistent = true; } catch (_) {
    try { fs.mkdirSync(DATA_DIR, { recursive: true }); fs.accessSync(DATA_DIR, fs.constants.W_OK); persistent = true; } catch (_e) { persistent = false; }
  }
  if (!store.vapid) {
    const { publicKey, privateKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
    const jwk = publicKey.export({ format: 'jwk' });
    store.vapid = {
      pub: b64u(Buffer.concat([Buffer.from([4]), Buffer.from(jwk.x, 'base64url'), Buffer.from(jwk.y, 'base64url')])),
      priv: privateKey.export({ format: 'pem', type: 'pkcs8' }),
    };
    save();
  }
}

function vapidHeader(endpoint) {
  const aud = new URL(endpoint).origin;
  const head = b64u(JSON.stringify({ typ: 'JWT', alg: 'ES256' }));
  const body = b64u(JSON.stringify({ aud, exp: Math.floor(Date.now() / 1000) + 12 * 3600, sub: SUBJECT }));
  const sig = crypto.sign('sha256', Buffer.from(`${head}.${body}`), { key: store.vapid.priv, dsaEncoding: 'ieee-p1363' });
  return `vapid t=${head}.${body}.${b64u(sig)}, k=${store.vapid.pub}`;
}

// RFC 8291 (aes128gcm)
function encrypt(sub, payload) {
  const uaPub = Buffer.from(sub.keys.p256dh, 'base64url');
  const auth = Buffer.from(sub.keys.auth, 'base64url');
  const ecdh = crypto.createECDH('prime256v1');
  ecdh.generateKeys();
  const asPub = ecdh.getPublicKey();
  const secret = ecdh.computeSecret(uaPub);
  const hkdf = (salt, ikm, info, len) => Buffer.from(crypto.hkdfSync('sha256', ikm, salt, info, len));
  const ikm = hkdf(auth, secret, Buffer.concat([Buffer.from('WebPush: info\0'), uaPub, asPub]), 32);
  const salt = crypto.randomBytes(16);
  const cek = hkdf(salt, ikm, Buffer.from('Content-Encoding: aes128gcm\0'), 16);
  const nonce = hkdf(salt, ikm, Buffer.from('Content-Encoding: nonce\0'), 12);
  const cipher = crypto.createCipheriv('aes-128-gcm', cek, nonce);
  const data = Buffer.concat([cipher.update(Buffer.concat([Buffer.from(payload), Buffer.from([2])])), cipher.final(), cipher.getAuthTag()]);
  const rs = Buffer.alloc(4); rs.writeUInt32BE(4096);
  return Buffer.concat([salt, rs, Buffer.from([asPub.length]), asPub, data]);
}

function post(sub, payload) {
  return new Promise((resolve, reject) => {
    const body = encrypt(sub, payload);
    const u = new URL(sub.endpoint);
    const r = https.request({
      method: 'POST', hostname: u.hostname, port: u.port || 443, path: u.pathname + u.search,
      protocol: u.protocol, rejectUnauthorized: process.env.DOCK_PUSH_INSECURE !== '1',
      headers: { 'Content-Encoding': 'aes128gcm', 'Content-Type': 'application/octet-stream', 'Content-Length': body.length, TTL: '86400', Urgency: 'high', Authorization: vapidHeader(sub.endpoint) },
    }, (resp) => { resp.resume(); resp.on('end', () => resolve(resp.statusCode)); });
    r.setTimeout(15000, () => r.destroy(new Error('Time-out')));
    r.on('error', reject);
    r.end(body);
  });
}

async function send(title, text, tag) {
  const payload = JSON.stringify({ title, body: text, tag: tag || 'dock' });
  for (const sub of [...store.subs]) {
    try {
      const code = await post(sub, payload);
      if (code === 404 || code === 410) { store.subs = store.subs.filter((s) => s.endpoint !== sub.endpoint); save(); }
      else if (code >= 400) console.error('Melding niet bezorgd, status', code);
    } catch (e) { console.error('Melding niet bezorgd:', e.message); }
  }
  return store.subs.length;
}

function subscribe(sub) {
  if (!sub || typeof sub.endpoint !== 'string' || !sub.keys || !sub.keys.p256dh || !sub.keys.auth) throw new Error('Ongeldig abonnement');
  if (!/^https:\/\//.test(sub.endpoint)) throw new Error('Ongeldig adres');
  store.subs = store.subs.filter((s) => s.endpoint !== sub.endpoint);
  store.subs.push({ endpoint: sub.endpoint, keys: { p256dh: sub.keys.p256dh, auth: sub.keys.auth } });
  save();
}
function unsubscribe(endpoint) { store.subs = store.subs.filter((s) => s.endpoint !== endpoint); save(); }

module.exports = {
  init, send, subscribe, unsubscribe, encrypt,
  publicKey: () => store.vapid.pub,
  count: () => store.subs.length,
  has: (endpoint) => store.subs.some((s) => s.endpoint === endpoint),
  persistent: () => persistent,
};
