// Gezondheidscontrole van een container: antwoorden de sockets? Gebruik: node gezond.js cockpit schijven
'use strict';
const net = require('net');
const path = require('path');
const dir = process.env.C3_SOCKET_DIR || '/run/c3';
Promise.all(process.argv.slice(2).map((n) => new Promise((ok, mis) => {
  const s = net.connect(path.join(dir, n + '.sock'), () => { s.end(); ok(); });
  s.on('error', mis); s.setTimeout(3000, () => mis(new Error('Time-out')));
}))).then(() => process.exit(0), () => process.exit(1));
