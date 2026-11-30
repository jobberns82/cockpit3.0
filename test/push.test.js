// Test voor de meldingen: `node app/push.test.js`. Controleert de versleuteling met het voorbeeld uit RFC 8291 en de regels tegen te veel meldingen.
'use strict';
const assert = require('assert');
const crypto = require('crypto');
const p = require('../web/push');

/* 1. versleuteling: het voorbeeld uit RFC 8291, bijlage A */
const rfc = p.versleutel('When I grow up, I want to be a watermelon', 'BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4', 'BTBZMqHH6r4Tts7J_aSIgg',
  { salt: 'DGv6ra1nlYgDCS1FRnbzlw', ephemeral: 'yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw' });
assert.strictEqual(rfc.toString('base64url'), 'DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_yl95bQpu6cVPTpK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN');

/* 2. heen en terug met een eigen "browser" (ontvangerskant van de RFC) */
{
  const ua = crypto.createECDH('prime256v1'); ua.generateKeys(); const auth = crypto.randomBytes(16);
  const body = p.versleutel('{"titel":"Test","tekst":"é ü ✓"}', ua.getPublicKey().toString('base64url'), auth.toString('base64url'));
  const salt = body.subarray(0, 16), idlen = body[20], asPub = body.subarray(21, 21 + idlen), ct = body.subarray(21 + idlen);
  const hkdf = (ikm, s, info, n) => Buffer.from(crypto.hkdfSync('sha256', ikm, s, info, n));
  const prk = hkdf(ua.computeSecret(asPub), auth, Buffer.concat([Buffer.from('WebPush: info\0'), ua.getPublicKey(), asPub]), 32);
  const d = crypto.createDecipheriv('aes-128-gcm', hkdf(prk, salt, Buffer.from('Content-Encoding: aes128gcm\0'), 16), hkdf(prk, salt, Buffer.from('Content-Encoding: nonce\0'), 12));
  d.setAuthTag(ct.subarray(ct.length - 16));
  const klaar = Buffer.concat([d.update(ct.subarray(0, ct.length - 16)), d.final()]);
  assert.strictEqual(klaar[klaar.length - 1], 2);
  assert.strictEqual(klaar.subarray(0, -1).toString(), '{"titel":"Test","tekst":"é ü ✓"}');
}

/* 3. VAPID-kop: de handtekening klopt met de publieke sleutel */
{
  const s = p.laadSleutels(require('os').tmpdir() + '/cockpit-vapid-test-' + process.pid + '.json');
  const kop = p.vapidKop('https://web.push.apple.com/abc', s, 'mailto:test@example.com');
  const m = /^vapid t=([^.]+)\.([^.]+)\.([^,]+), k=(.+)$/.exec(kop); assert.ok(m);
  assert.strictEqual(m[4], s.publiek);
  assert.strictEqual(JSON.parse(Buffer.from(m[2], 'base64url')).aud, 'https://web.push.apple.com');
  const pub = crypto.createPublicKey({ key: { kty: 'EC', crv: 'P-256', x: Buffer.from(s.publiek, 'base64url').subarray(1, 33).toString('base64url'), y: Buffer.from(s.publiek, 'base64url').subarray(33).toString('base64url') }, format: 'jwk' });
  assert.ok(crypto.verify('sha256', Buffer.from(m[1] + '.' + m[2]), { key: pub, dsaEncoding: 'ieee-p1363' }, Buffer.from(m[3], 'base64url')));
  require('fs').unlinkSync(require('os').tmpdir() + '/cockpit-vapid-test-' + process.pid + '.json');
}

/* 4. de regels */
const MIN = 60000, UUR = 60 * MIN;
const T0 = 1000 * UUR;   // de tijden hieronder tellen vanaf een willekeurig beginpunt, net als de echte klok
const aantal = (s, lijst, t, o) => p.stap(s, lijst, T0 + t, o);

{ // een probleem meldt pas na zijn wachttijd, en maar één keer
  const s = p.nieuweStaat(), x = [{ key: 'cpu', tekst: 'Processor zwaar belast', min: 10 * MIN }];
  assert.strictEqual(aantal(s, x, 0), null);
  assert.strictEqual(aantal(s, x, 5 * MIN), null);
  assert.ok(aantal(s, x, 10 * MIN));
  for (let t = 11; t < 600; t++) assert.strictEqual(aantal(s, x, t * MIN), null, 'geen herhaling zolang het probleem blijft');
}
{ // 25 problemen tegelijk: één gebundeld bericht
  const s = p.nieuweStaat(), x = Array.from({ length: 25 }, (_, i) => ({ key: 'app:' + i, tekst: 'app ' + i + ' gestopt', min: 0 }));
  const b = aantal(s, x, 0); assert.ok(b); assert.strictEqual(b.tekst.split('\n').length, 4); assert.ok(/\+22 meer/.test(b.tekst));
  assert.strictEqual(aantal(s, x, 1 * MIN), null);
}
{ // 's nachts stil: niets, 's ochtends één bericht met wat nog speelt; wat 's nachts weer over was komt er niet in
  const s = p.nieuweStaat(), x = [{ key: 'a', tekst: 'A kapot', min: 0 }, { key: 'b', tekst: 'B kapot', min: 0 }];
  for (let t = 0; t < 8 * 60; t += 10) assert.strictEqual(aantal(s, t < 120 ? x : [x[0]], t * MIN, { stil: true }), null);
  const b = aantal(s, [x[0]], 8 * 60 * MIN, { stil: false }); assert.ok(b); assert.ok(/A kapot/.test(b.tekst) && !/B kapot/.test(b.tekst));
}
{ // hooguit één bericht per kwartier en dezelfde melding hooguit eens per 6 uur, ook als het probleem heen en weer springt
  const s = p.nieuweStaat(), a = { key: 'a', tekst: 'A kapot', min: 0 }, b2 = { key: 'b', tekst: 'B kapot', min: 0 };
  assert.ok(aantal(s, [a], 0));
  assert.strictEqual(aantal(s, [a, b2], 5 * MIN), null, 'binnen een kwartier niets');
  assert.ok(aantal(s, [a, b2], 15 * MIN), 'na een kwartier wel, voor het nieuwe probleem');
  let n = 0; for (let t = 30; t < 5 * 60; t += 10) { if (aantal(s, (t / 10) % 2 ? [a, b2] : [b2], t * MIN)) n++; }
  assert.strictEqual(n, 0, 'springend probleem binnen 6 uur geeft niets');
}
{ // herstelbericht: pas als alles weer rustig is, na 10 minuten, en één keer
  const s = p.nieuweStaat(), a = { key: 'a', tekst: 'A kapot', min: 0 };
  assert.ok(aantal(s, [a], 0));
  assert.strictEqual(aantal(s, [], 20 * MIN), null, 'net opgelost: even wachten');
  const b = aantal(s, [], 31 * MIN); assert.ok(b && /weer in orde/.test(b.titel) && /A kapot/.test(b.tekst));
  assert.strictEqual(aantal(s, [], 60 * MIN), null);
}
{ // zonder abonnees wordt niets verbruikt: iemand die zich later aanmeldt hoort wat er nu speelt
  const s = p.nieuweStaat(), a = { key: 'a', tekst: 'A kapot', min: 0 };
  assert.strictEqual(aantal(s, [a], 0, { mag: false }), null);
  assert.ok(aantal(s, [a], 30 * MIN, { mag: true }));
}
{ // stille uren in de juiste tijdzone
  assert.strictEqual(p.isStil(new Date('2026-11-18T22:30:00Z'), 'Europe/Amsterdam', 23, 7), true);    // 23:30 lokaal
  assert.strictEqual(p.isStil(new Date('2026-11-18T05:59:00Z'), 'Europe/Amsterdam', 23, 7), true);    // 06:59
  assert.strictEqual(p.isStil(new Date('2026-11-18T06:00:00Z'), 'Europe/Amsterdam', 23, 7), false);   // 07:00
  assert.strictEqual(p.isStil(new Date('2026-11-18T12:00:00Z'), 'Europe/Amsterdam', 23, 7), false);
}
console.log('Alle meldingstesten geslaagd');
