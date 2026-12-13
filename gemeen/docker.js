// Kleine Docker-client over de unix-socket (zonder pakketten), gedeeld door de onderdelen die iets met Docker doen.
'use strict';
const http = require('http');

function make(SOCK) {
  return function docker(method, p, { raw = false, body = null } = {}) {
    return new Promise((resolve, reject) => {
      const payload = body ? Buffer.from(JSON.stringify(body)) : null;
      const headers = { Host: 'docker' };
      if (payload) { headers['Content-Type'] = 'application/json'; headers['Content-Length'] = payload.length; }
      const r = http.request({ socketPath: SOCK, method, path: p, headers }, (resp) => {
        if (raw) return resolve(resp);
        const chunks = [];
        resp.on('data', (c) => chunks.push(c));
        resp.on('end', () => {
          const body = Buffer.concat(chunks).toString('utf8');
          if (resp.statusCode >= 400) {
            let msg = body;
            try { msg = JSON.parse(body).message; } catch (_) { /* geen JSON */ }
            return reject(Object.assign(new Error(msg || 'Docker-fout'), { status: resp.statusCode }));
          }
          try { resolve(body ? JSON.parse(body) : {}); } catch (_) { resolve(body); }
        });
      });
      if (!raw) r.setTimeout(60000, () => r.destroy(new Error('Docker reageert niet')));
      r.on('error', reject);
      r.end(payload || undefined);
    });
  }
}

module.exports = { make };
