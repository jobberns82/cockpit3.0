# Cockpit 3.0

Eén dashboard voor de thuisserver, met Gebruik (live statistieken, ook per container) en Schijven (SMART en ruimte). Daarnaast een webterminal naar de server zelf (SSH). Verder alleen inkijken: containers beheer je in Dock. **Alleen voor thuis:** verzoeken van buiten het eigen netwerk worden geweigerd.

## Opbouw

Eén image, twee containers:

| Container | Taak | Rechten |
|---|---|---|
| `cockpit3` | scherm, inloggen, meldingen (poort 5599) | geen rechten op schijven of Docker |
| `cockpit3-metingen` | Gebruik, Schijven en Terminal | privileged, host-netwerk, schijven alleen-lezen; de Docker-socket wordt gelezen voor de cijfers en gebruikt om één ssh-sessie te starten voor de Terminal |

Alleen `cockpit3` heeft een netwerkpoort. De andere is uitsluitend bereikbaar via sockets in de map `run`.

## Installeren

Gebruik `deploy/docker-compose.yml` en vul bij `C3_USER` en `C3_PASS` een eigen gebruikersnaam en wachtwoord in. Zonder eigen waarden start het dashboard niet.

Meldingen zet je aan bij Instellingen. Dat werkt alleen via https (bijvoorbeeld een intern domein in Nginx Proxy Manager); op een iPhone moet Cockpit op het beginscherm staan.

Bij Instellingen download je een back-up van je keuzes en zet je die later terug. Wachtwoorden en tokens zitten er niet in. De laatste 200 meldingen staan achter het belletje rechtsboven.

## Testen

`node test/push.test.js`. De GitHub-workflow bouwt het image en test de twee containers samen.
