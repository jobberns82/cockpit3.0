# Cockpit 3.0: werkafspraken voor Claude

- Eigenaar: Job. Altijd Nederlands. Rustig, één kleine genummerde stap tegelijk bij handelingen op de server; wacht op "done"/"check".
- Job werkt zelf niet in deze repository: Claude doet alle wijzigingen, commits en versies.
- Nooit wachtwoorden, tokens of gebruikersdata in de repository. In `deploy/docker-compose.yml` staan alleen voorbeeldwaarden.
- Wat het is: Cockpit, Disks en Dock samengevoegd (tabbladen Dashboard, Gebruik, Schijven, Containers, Instellingen). Gate en Local zitten er (nog) niet in. Gate zou later als tabblad kunnen, met een eigen motorcontainer.
- Alleen lokaal: de controle op privé-adressen en Cloudflare-headers in `web/server.js` blijft.
- Opbouw: `web/` (hub, enige poort, 5598 in de container, geen rechten), `metingen/cockpit` en `metingen/schijven`, `docker/`, `gemeen/` (sockets). Motoren krijgen nooit een netwerkpoort in de compose.
- Eén menu en stijl via `web/public/schil.js` en `schil.css` (nachtblauw van Cockpit, licht en donker). Geen iframes.
- Meldingen lopen allemaal via de hub (`meldingen.sock`).
- Schijven: alleen lezen, nooit iets op de schijven schrijven, slapende schijven niet wekken.
- Node zonder extra pakketten.
- Na elke wijziging: versie ophogen (`VERSIE`, `web/server.js`, de serverbestanden van de motoren, `docker/package.json`, versies in de html en `?v=`), sectie `## X.Y.Z (datum)` bovenaan CHANGELOG.md, testen, commit + push, de GitHub-run controleren.
- Zichtbare wijzigingen eerst met een screenshot laten zien (licht en donker). Testen kan met `COCKPIT_DEMO=1`.
- Image: `ghcr.io/jobberns82/cockpit3` (`latest` en versie) bij elke push naar main en elke 1e van de maand.
- Op de server: containers `cockpit3`, `cockpit3-metingen`, `cockpit3-docker`, map `/DATA/AppData/cockpit3`, poort 5599 (5598 is bezet door Watch).
