'use strict';
// Tijdelijk hulpje: vervangt de containermotor door de nieuwste versie en verdwijnt daarna vanzelf.
const U = require('./updates');
const docker = require('./docker').make(process.env.DOCKER_SOCKET || '/var/run/docker.sock');

const [, , oldId, ref] = process.argv;
if (!oldId || !ref) { console.error('Gebruik: node updater.js <container-id> <image>'); process.exit(2); }
U.useDocker(docker);
// even wachten zodat de pagina (ververst elke 4 s) nog ziet dat het ophalen klaar is
const wait = new Promise((r) => setTimeout(r, 6000));
wait.then(() => U.recreate(oldId, ref))
  .then(() => { console.log('De containermotor is bijgewerkt'); process.exit(0); })
  .catch((e) => { console.error(e.message); process.exit(1); });
