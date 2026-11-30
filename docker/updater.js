'use strict';
// Tijdelijk hulpje: vervangt de containermotor door de nieuwste versie en verdwijnt daarna vanzelf.
const U = require('./updates');
const docker = require('./docker').make(process.env.DOCKER_SOCKET || '/var/run/docker.sock');

const [, , oldId, ref] = process.argv;
if (!oldId || !ref) { console.error('Gebruik: node updater.js <container-id> <image>'); process.exit(2); }
U.useDocker(docker);
const wait = new Promise((r) => setTimeout(r, 3000)); // even wachten zodat de motor het verzoek nog kan afronden
wait.then(() => U.recreate(oldId, ref))
  .then(() => { console.log('De containermotor is bijgewerkt'); process.exit(0); })
  .catch((e) => { console.error(e.message); process.exit(1); });
