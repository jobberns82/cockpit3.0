// Gedeeld door de motoren: luisteren op een unix-socket (geen netwerkpoort) en meldingen doorgeven aan het dashboard.
'use strict';
const fs = require('fs');
const path = require('path');
const http = require('http');

const SOCKET = process.env.C3_SOCKET_DIR || '';     // leeg = los draaien op een poort (alleen voor testen)

// naam van de socket volgt uit de map waarin de motor staat: cockpit, schijven of docker
function socketVan(server) {
  const naam = server.c3naam || path.basename(path.dirname(require.main.filename));
  return path.join(SOCKET, naam + '.sock');
}
function luister(server, poort, klaar) {
  if (!SOCKET) return server.listen(poort, klaar);
  const pad = socketVan(server);
  fs.mkdirSync(SOCKET, { recursive: true });
  try { fs.unlinkSync(pad); } catch { /* bestond nog niet */ }
  server.listen(pad, () => { try { fs.chmodSync(pad, 0o600); } catch { /* niet erg */ } klaar(); });
}
function meld(bericht) {
  return new Promise((ok) => {
    const data = Buffer.from(JSON.stringify(bericht));
    const r = http.request({ socketPath: path.join(SOCKET, 'meldingen.sock'), path: '/melding', method: 'POST', headers: { 'Content-Type': 'application/json', 'Content-Length': data.length } },
      (a) => { a.resume(); a.on('end', () => ok(a.statusCode === 200)); });
    r.setTimeout(10000, () => r.destroy(new Error('Time-out')));
    r.on('error', (e) => { console.error('Melding doorgeven mislukt:', e.message); ok(false); });
    r.end(data);
  });
}
module.exports = { SOCKET, luister, meld };
