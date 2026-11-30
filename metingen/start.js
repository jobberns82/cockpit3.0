// Start de onderdelen die de server uitlezen (metingen, schijven en Local), elk als eigen proces.
// Stopt er één, dan stopt de container en start Docker hem opnieuw.
'use strict';
const { spawn } = require('child_process');
const path = require('path');
const basis = (n) => path.join(process.env.C3_DATA || '/data', n);
const delen = [
  ['cockpit', { COCKPIT_DATA: basis('cockpit') }],
  ['schijven', { DISKS_DATA: basis('schijven') }],
  ['local', { DATA_DIR: basis('local') }],
];
let stoppen = false;
const kinderen = delen.map(([naam, env]) => {
  const k = spawn(process.execPath, [path.join(__dirname, naam, 'server.js')], { stdio: 'inherit', env: { ...process.env, ...env } });
  k.on('exit', (code) => { if (!stoppen) { console.error(`Onderdeel ${naam} is gestopt (code ${code}).`); stop(1); } });
  return k;
});
function stop(code) {
  if (stoppen) return;
  stoppen = true;
  for (const k of kinderen) k.kill('SIGTERM');
  const wacht = () => kinderen.every((k) => k.exitCode !== null || k.signalCode !== null) ? process.exit(code) : setTimeout(wacht, 100);
  setTimeout(() => process.exit(code), 8000).unref();
  wacht();
}
for (const s of ['SIGTERM', 'SIGINT']) process.on(s, () => stop(0));
