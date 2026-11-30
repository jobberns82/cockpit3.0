# Cockpit 3.0

Eén dashboard voor de thuisserver, met Gebruik (live statistieken), Schijven (SMART en ruimte) en Containers (beheer en updates). **Alleen voor thuis:** verzoeken van buiten het eigen netwerk worden geweigerd.

## Opbouw

Eén image, drie containers:

| Container | Taak | Rechten |
|---|---|---|
| `cockpit3` | scherm, inloggen, meldingen (poort 5599) | geen rechten op schijven of Docker |
| `cockpit3-metingen` | Gebruik en Schijven | privileged, host-netwerk, schijven alleen-lezen |
| `cockpit3-docker` | Containers | Docker-socket |

Alleen `cockpit3` heeft een netwerkpoort. De andere twee zijn uitsluitend bereikbaar via sockets in de map `run`.

## Installeren

Gebruik `deploy/docker-compose.yml` en vul bij `C3_USER` en `C3_PASS` een eigen gebruikersnaam en wachtwoord in. Zonder eigen waarden start het dashboard niet.

Meldingen zet je aan bij Instellingen. Dat werkt alleen via https (bijvoorbeeld een intern domein in Nginx Proxy Manager); op een iPhone moet Cockpit op het beginscherm staan.

Gegevens van de losse apps (geschiedenis, schijfnamen, instellingen) worden niet overgenomen. Laat niet tegelijk Dock en Cockpit 3.0 automatisch bijwerken of herstellen.

## Testen

`node test/push.test.js`. De GitHub-workflow bouwt het image en test de drie containers samen.
