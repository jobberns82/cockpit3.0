# Cockpit 3.0: werkafspraken voor Claude

- Eigenaar: Job. Altijd Nederlands. Rustig, één kleine genummerde stap tegelijk bij handelingen op de server; wacht op "done"/"check".
- Job werkt zelf niet in deze repository: Claude doet alle wijzigingen, commits en versies.
- Nooit wachtwoorden, tokens of gebruikersdata in de repository. In `deploy/docker-compose.yml` staan alleen voorbeeldwaarden.
- Wat het is: Cockpit, Disks, Dock, Local en Gate samengevoegd (tabbladen Dashboard, Gebruik, Schijven, Containers, Toegang, Lokaal; Instellingen sinds 3.1.4 als tandwiel rechtsboven). Local en Gate sinds 3.1.0; Gate heet in het scherm sinds 3.1.1 Toegang (map, adres `/gate/` en containernaam bleven `gate`). Local heet sinds 3.1.2 in het scherm Lokaal (map en adres bleven `local`); met de knop kiezen zet je per stack diensten uit het overzicht.
- Dashboard (sinds 3.1.5): zes tegels en zes vakken die op een groot scherm samen in één venster passen, niets scrolt; wat niet past staat achter "nog … meer" (testen met 8 schijven, veel meldingen, updates en diensten, ook 1366×690).
- Alle pagina's even breed (`--c3-breed` in `schil.css`), zelfde lettertype en de titel op dezelfde plek. Zo houden.
- Tot 960 px breed (sinds 3.1.7): hamburgermenu rechtsboven.
- Alleen lokaal: de controle op privé-adressen en Cloudflare-headers in `web/server.js` blijft.
- Opbouw: `web/` (hub, enige poort, 5598 in de container, geen rechten), `metingen/cockpit`, `metingen/schijven` en `metingen/local`, `docker/`, `gate/` (Python, enige uitzondering op Node; tests in `gate/tests`), `gemeen/` (sockets). Motoren krijgen nooit een netwerkpoort in de compose.
- Eén menu en stijl via `web/public/schil.js` en `schil.css` (nachtblauw van Cockpit, licht en donker). Geen iframes.
- Meldingen lopen allemaal via de hub (`meldingen.sock`).
- Schijven: alleen lezen, nooit iets op de schijven schrijven, slapende schijven niet wekken.
- Node zonder extra pakketten. Gate: Python met alleen `cryptography`.
- Gate: wijzigingen alleen via `gate/app/actions.py` na bevestiging; nooit andere DNS-records, routes of proxy hosts overschrijven. De repository is openbaar: geen tokens, eigen domein of IP-adressen van thuis.
- Na elke wijziging: versie ophogen (`VERSIE`, `web/server.js`, de serverbestanden van de motoren, `docker/package.json`, versies in de html en `?v=`), sectie `## X.Y.Z (datum)` bovenaan CHANGELOG.md, testen, commit + push, de GitHub-run controleren.
- Zichtbare wijzigingen eerst met een screenshot laten zien (licht en donker). Testen kan met `COCKPIT_DEMO=1`.
- Image: `ghcr.io/jobberns82/cockpit3` (`latest` en versie) bij elke push naar main en elke 1e van de maand.
- Op de server: containers `cockpit3`, `cockpit3-metingen`, `cockpit3-docker`, `cockpit3-gate`, map `/DATA/AppData/cockpit3`, poort 5599 (5598 is bezet door Watch).
