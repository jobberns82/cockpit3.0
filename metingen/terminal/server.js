// Terminal naar de server zelf. Aan de ene kant een WebSocket (de hub geeft die door), aan de andere kant `ssh` naar de server,
// gestart in een eigen terminal via `docker exec` in deze container (die op het host-netwerk draait). Je typt zelf je gebruikersnaam en
// wachtwoord van de server; hier wordt niets van bewaard. Geen pakketten: de WebSocket (RFC 6455) staat hier zelf.
'use strict';
const http = require('http');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { luister } = require('../../gemeen/motor');
const docker = require('../../gemeen/docker').make(process.env.COCKPIT_DOCKER || '/var/run/docker.sock');

const VERSIE = '3.6.0';
const SOCK = process.env.COCKPIT_DOCKER || '/var/run/docker.sock';
const ZELF = process.env.C3_SELF || 'cockpit3-metingen';          // de container waarin ssh draait
const SSH_HOST = process.env.C3_SSH_HOST || '127.0.0.1';          // deze container deelt het netwerk van de server
const SSH_USER = process.env.C3_SSH_USER || '';                    // leeg: de gebruikersnaam wordt gevraagd
const DATA = process.env.TERMINAL_DATA || '/data';
const GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';
const MAX_TERMINALS = 3;
const MAX_BERICHT = 1024 * 1024;
const SCRIPT = [
  'printf "Inloggen op de server via SSH\\r\\n"',
  '[ -n "$C3_SSH_USER" ] || { printf "Gebruikersnaam: "; read -r C3_SSH_USER; }',
  'exec ssh -o StrictHostKeyChecking=accept-new -o UserKnownHostsFile="$C3_KNOWN" -o ServerAliveInterval=30 -o ServerAliveCountMax=4 "$C3_SSH_USER@$C3_SSH_HOST"',
].join('\n');
try { fs.mkdirSync(DATA, { recursive: true }); } catch { /* geen map: ssh onthoudt de sleutel van de server dan niet */ }

let open = 0;

function frame(opcode, payload) {
  const len = payload.length;
  let head;
  if (len < 126) head = Buffer.from([0x80 | opcode, len]);
  else if (len < 65536) { head = Buffer.alloc(4); head[0] = 0x80 | opcode; head[1] = 126; head.writeUInt16BE(len, 2); }
  else { head = Buffer.alloc(10); head[0] = 0x80 | opcode; head[1] = 127; head.writeBigUInt64BE(BigInt(len), 2); }
  return Buffer.concat([head, payload]);
}

// Leest frames van de browser. Roept onMessage(opcode, data) aan, onClose(code) bij een sluitframe of fout.
function reader(socket, onMessage, onClose) {
  let buf = Buffer.alloc(0);
  let parts = [], partsOp = 0, partsLen = 0;
  return (chunk) => {
    buf = Buffer.concat([buf, chunk]);
    for (;;) {
      if (buf.length < 2) return;
      const fin = (buf[0] & 0x80) !== 0, op = buf[0] & 0x0f, masked = (buf[1] & 0x80) !== 0;
      let len = buf[1] & 0x7f, off = 2;
      if (len === 126) { if (buf.length < 4) return; len = buf.readUInt16BE(2); off = 4; }
      else if (len === 127) { if (buf.length < 10) return; const big = buf.readBigUInt64BE(2); if (big > BigInt(MAX_BERICHT)) return onClose(1009); len = Number(big); off = 10; }
      if (!masked) return onClose(1002);                       // een browser maskeert altijd
      if (len > MAX_BERICHT) return onClose(1009);
      if (buf.length < off + 4 + len) return;
      const mask = buf.subarray(off, off + 4);
      const data = Buffer.from(buf.subarray(off + 4, off + 4 + len));
      for (let i = 0; i < data.length; i++) data[i] ^= mask[i & 3];
      buf = buf.subarray(off + 4 + len);
      if (op >= 8) {                                           // controleframes
        if (op === 8) return onClose(1000);
        if (op === 9) socket.write(frame(10, data));
        continue;
      }
      if (op !== 0) { parts = []; partsOp = op; partsLen = 0; }
      parts.push(data); partsLen += data.length;
      if (partsLen > MAX_BERICHT) return onClose(1009);
      if (fin) { const all = Buffer.concat(parts); parts = []; partsLen = 0; onMessage(partsOp, all); }
    }
  };
}

const server = http.createServer((req, res) => {
  if (req.url === '/gezond') { res.writeHead(200); return res.end('ok'); }
  res.writeHead(404); res.end('Niet gevonden');
});
server.c3naam = 'terminal';

server.on('upgrade', (req, socket, head) => {
  const weiger = (code, tekst) => { socket.end(`HTTP/1.1 ${code} ${tekst}\r\nConnection: close\r\n\r\n`); };
  const key = req.headers['sec-websocket-key'];
  if (req.url !== '/ws' || String(req.headers.upgrade).toLowerCase() !== 'websocket' || !key) return weiger(400, 'Bad Request');
  if (open >= MAX_TERMINALS) return weiger(429, 'Too Many Requests');
  const accept = crypto.createHash('sha1').update(key + GUID).digest('base64');
  socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
  open++;

  let sessie = null, execId = null, gesloten = false, wachtMaat = null;
  const tekst = (s) => { if (!socket.destroyed) socket.write(frame(2, Buffer.from(s))); };
  const stop = (code) => {
    if (gesloten) return;
    gesloten = true; open--; clearInterval(ping);
    if (sessie && !sessie.destroyed) sessie.destroy();
    if (!socket.destroyed) { const c = Buffer.alloc(2); c.writeUInt16BE(code || 1000); socket.end(frame(8, c)); }
  };
  const ping = setInterval(() => { if (!socket.destroyed) socket.write(frame(9, Buffer.alloc(0))); }, 30000);
  socket.on('close', () => stop(1000));
  socket.on('error', () => stop(1011));

  const maat = (cols, rows) => {
    const c = Math.min(Math.max(Math.floor(cols) || 80, 2), 500), r = Math.min(Math.max(Math.floor(rows) || 24, 1), 200);
    if (!execId) { wachtMaat = [c, r]; return; }
    docker('POST', `/exec/${execId}/resize?h=${r}&w=${c}`).catch(() => {});
  };
  const bericht = (op, data) => {
    if (op !== 1 && op !== 2) return;
    let msg; try { msg = JSON.parse(data.toString('utf8')); } catch { return; }
    if (msg.t === 'i' && typeof msg.d === 'string') { if (sessie && !sessie.destroyed) sessie.write(msg.d); }
    else if (msg.t === 'r') maat(msg.c, msg.r);
  };
  socket.on('data', reader(socket, bericht, stop));
  if (head && head.length) socket.emit('data', head);

  (async () => {
    try {
      const info = await docker('GET', `/containers/${encodeURIComponent(ZELF)}/json`);
      if (!info.State || !info.State.Running) throw new Error('De container draait niet.');
      const ex = await docker('POST', `/containers/${encodeURIComponent(ZELF)}/exec`, { body: {
        AttachStdin: true, AttachStdout: true, AttachStderr: true, Tty: true,
        Env: ['TERM=xterm-256color', `C3_SSH_HOST=${SSH_HOST}`, `C3_SSH_USER=${SSH_USER}`, `C3_KNOWN=${path.join(DATA, 'known_hosts')}`],
        Cmd: ['sh', '-c', SCRIPT],
      } });
      execId = ex.Id;
      const body = Buffer.from(JSON.stringify({ Detach: false, Tty: true }));
      const r = http.request({ socketPath: SOCK, method: 'POST', path: `/exec/${execId}/start`, headers: { Host: 'docker', 'Content-Type': 'application/json', 'Content-Length': body.length, Connection: 'Upgrade', Upgrade: 'tcp' } });
      r.on('upgrade', (res, sock, rest) => {
        if (gesloten) return sock.destroy();
        sessie = sock;
        if (rest && rest.length) tekst(rest);
        sock.on('data', (c) => tekst(c));
        sock.on('close', () => { tekst('\r\n[Sessie beëindigd]\r\n'); stop(1000); });
        sock.on('error', () => stop(1011));
        if (wachtMaat) { maat(...wachtMaat); wachtMaat = null; }
        console.log('Serverterminal geopend');
      });
      r.on('response', (res) => {                              // geen upgrade: Docker weigert het starten
        const chunks = []; res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          let msg = Buffer.concat(chunks).toString('utf8'); try { msg = JSON.parse(msg).message; } catch { /* geen JSON */ }
          tekst(`\r\nKan geen terminal starten: ${msg || 'onbekende fout'}\r\n`); stop(1000);
        });
      });
      r.on('error', (e) => { tekst(`\r\nKan geen terminal starten: ${e.message}\r\n`); stop(1011); });
      r.end(body);
    } catch (e) {
      tekst(`\r\nKan geen terminal openen: ${e.message}\r\n`); stop(1000);
    }
  })();
});

luister(server, Number(process.env.TERMINAL_POORT || 5703), () => console.log(`Terminal ${VERSIE} gereed`));
