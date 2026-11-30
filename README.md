# Cockpit 3.0

Eén dashboard voor de thuisserver, met Gebruik (live statistieken), Schijven (SMART en ruimte), Containers (beheer en updates), Toegang (Cloudflare-tunnel en Nginx Proxy Manager, voorheen Gate) en Lokaal (links naar je diensten). **Alleen voor thuis:** verzoeken van buiten het eigen netwerk worden geweigerd.

## Opbouw

Eén image, vier containers:

| Container | Taak | Rechten |
|---|---|---|
| `cockpit3` | scherm, inloggen, meldingen (poort 5599) | geen rechten op schijven of Docker |
| `cockpit3-metingen` | Gebruik, Schijven en Lokaal | privileged, host-netwerk, schijven alleen-lezen |
| `cockpit3-docker` | Containers | Docker-socket |
| `cockpit3-gate` | Toegang | bewaart het Cloudflare-token en NPM-wachtwoord |

Alleen `cockpit3` heeft een netwerkpoort. De andere drie zijn uitsluitend bereikbaar via sockets in de map `run`.

## Installeren

Gebruik `deploy/docker-compose.yml` en vul bij `C3_USER` en `C3_PASS` een eigen gebruikersnaam en wachtwoord in. Zonder eigen waarden start het dashboard niet.

Meldingen zet je aan bij Instellingen. Dat werkt alleen via https (bijvoorbeeld een intern domein in Nginx Proxy Manager); op een iPhone moet Cockpit op het beginscherm staan.

Gegevens van de losse apps worden niet automatisch overgenomen. Gate en Local kun je meenemen door de bestanden uit `/DATA/AppData/gate` naar `/DATA/AppData/cockpit3/gate` te kopiëren, en `config.json` plus `logos` uit `/DATA/AppData/local/data` naar `/DATA/AppData/cockpit3/metingen/local`. Herstart daarna de betreffende containers. Laat niet tegelijk Dock en Cockpit 3.0 automatisch bijwerken of herstellen.

Bij Instellingen download je een back-up van je keuzes en zet je die later terug. Wachtwoorden en tokens zitten er niet in. De laatste 200 meldingen staan achter het belletje rechtsboven.

## Testen

`node test/push.test.js` en in `gate/`: `python3 -m unittest discover -s tests`. De GitHub-workflow bouwt het image en test de vier containers samen.
