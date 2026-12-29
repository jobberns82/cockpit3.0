# Wijzigingen in Cockpit

## 3.8.1 (29 december 2026)

- Opschoning na controle: ongebruikte code verwijderd (een hulpfunctie in het dashboard en twee ongebruikte variabelen op de pagina Gebruik). Geen zichtbare wijzigingen.

## 3.8.0 (19 december 2026)

- Mobiel: het vlak Systeem is standaard ingeklapt; tikken klapt het open of dicht. Op de computer verandert er niets.

## 3.7.8 (19 december 2026)

- Bovenkant nagelopen op computer, tablet en telefoon: menuknop en info-icoon staan op de rand van de kaarten, op een middelbreed scherm staan status en weergave netjes rechts uitgelijnd, iets minder ruimte onder het menu.

## 3.7.7 (19 december 2026)

- Mobiel: bereikknoppen links en weergave rechts op één regel, op één lijn met de kaarten; menu iets compacter.

## 3.7.6 (19 december 2026)

- Onder elkaar: de balk met bereikknoppen en Alles uitklappen heeft nu dezelfde glasstijl in plaats van een vlak donker vlak.

## 3.7.5 (19 december 2026)

- Logo precies op de rand van de kolommen; op smallere schermen breekt de regel onder het menu netjes af in plaats van knoppen en servernaam te verkleinen.

## 3.7.4 (19 december 2026)

- Logo en naam in het menu iets groter.

## 3.7.3 (19 december 2026)

- Naam en menu staan op dezelfde lijn als de inhoud eronder.

## 3.7.2 (19 december 2026)

- Geen balk meer achter naam en menu.

## 3.7.1 (19 december 2026)

- Menubalk zonder rand eromheen; de regel onder het menu (servernaam, bereikknoppen, status, weergave) staat netjes op één lijn.

## 3.7.0 (19 december 2026)

- Nieuwe stijl in de lijn van glassOS: zachte kleurenachtergrond, doorzichtige vlakken met ronde hoeken (16 px), een zwevende menubalk zonder lijn eronder en rustiger labels. Geldt voor Gebruik, Instellingen, Meldingen en het inlogscherm, in licht en donker.
- Rustiger bovenkant: op Gebruik staat geen tweede kop meer onder het menu.
- Schijven is helemaal verwijderd: het tabblad, de meting van SMART en schijfgezondheid, het vak SMART op Gebruik (ook in Onder elkaar), de schijftemperaturen bij Sensoren, de melding bij een schijfprobleem en de sectie Schijven bij Instellingen. Disk I/O (lees- en schrijfsnelheid) blijft. Sensoren loopt nu over de volle breedte onder Netwerk en Disk I/O.
- Back-up van instellingen is vervallen: er waren geen instellingen meer om te bewaren.
- Meldingen over containers (gestopt met fout, niet gezond, herstart steeds) werden in deze opzet niet verstuurd; dat is hersteld.
- De compose heeft de koppelingen met `/media` en `/DATA` niet meer nodig. De map `/DATA/AppData/cockpit3/metingen` bevat nog oude SMART-gegevens die niet meer worden gebruikt.

## 3.6.0 (19 december 2026)

- Tabblad Terminal weggehaald, want de terminal zit nu in glassOS. Daarmee is ook `openssh-client` uit het image, `terminal` uit de healthcheck en de bijbehorende Docker-toegang voor de terminal verdwenen.
- Schijven: een attribuut dat uit meerdere delen bestaat ("23 23 23", zoals Time-outs van opdrachten bij Seagate) wordt nu goed gelezen. Eerder gaf dat ten onrechte "Probleem". Bij Time-outs telt alleen een stijging.
- De statusregel noemt nu de schijf en de controle waarom die aandacht vraagt.

## 3.5.2 (13 december 2026)

- Alle teksten nagelopen: korter, zakelijker en neutraal geformuleerd (geen aanspreekvorm), met behoud van de inhoud. Betreft meldingen, terugzetten van instellingen, foutmeldingen en uitleg bij Gebruik, Schijven, Instellingen en Meldingen.

## 3.5.1 (13 december 2026)

- Overbodige uitleg weggehaald of ingekort: Terminal, Instellingen, Schijven en de uitleg bij meldingen.

## 3.5.0 (13 december 2026)

- Nieuw tabblad Terminal: een terminal in de browser naar de server zelf, via SSH. Je typt zelf je gebruikersnaam en wachtwoord van de server; Cockpit bewaart niets. SSH moet aan staan op de server. Het blijft alleen thuis bereikbaar en vraagt om de gewone inlog.
- Nieuw onderdeel `metingen/terminal` in `cockpit3-metingen`; het image krijgt `openssh-client`. De hub geeft de verbinding alleen door en krijgt er geen rechten bij. Voor het starten van de ssh-sessie gebruikt het onderdeel de Docker-socket (`docker exec` in de eigen container), dus niet alleen lezen zoals bij de cijfers.

## 3.4.2 (13 december 2026)

- Gebruik: de knoppen 5 min, 1 uur en 24 uur staan nu in de kopregel, naast de titel, in plaats van op een eigen regel erboven. De vakken beginnen daardoor zo'n 44 px hoger. In de weergave Onder elkaar blijven de bereikknoppen in de vaste balk.

## 3.4.1 (12 december 2026)

- Een schijf aanklikken op Gebruik opent nu de pagina van die schijf bij Schijven, in plaats van een eigen venster. Daar staan alle gegevens, de zelftests en de geschiedenis, op één plek.

## 3.4.0 (12 december 2026)

- Het Dashboard is weggehaald: het dubbelde Gebruik en Schijven. Gebruik is nu de beginpagina (`/` stuurt erheen) en het menu heeft Gebruik en Schijven.
- De statusregel op Gebruik (bijvoorbeeld "2 containers met een probleem") is klikbaar en toont dan alle punten die aandacht vragen, ook op een telefoon.
- Weg: `web/public/index.html` en de API `/api/overzicht` met alles wat alleen daarvoor diende.

## 3.3.1 (12 december 2026)

- De tegel Containers staat weer op het dashboard (aantal actief en of er problemen zijn), en containerproblemen (niet gezond, herstart steeds, gestopt met een fout) staan weer bij Aandacht. Dit komt nu uit de metingen en verwijst naar Gebruik, waar je het verbruik per container ziet.
- Het tabblad Containers (beheer en updates) en Lokaal blijven weg.

## 3.3.0 (12 december 2026)

- Cockpit is nu puur inkijken: het tabblad Containers en het tabblad Lokaal zijn weggehaald, met alles wat eraan vastzat. Containers beheer je voortaan in Dock (bijwerken, herstarten, logs en terminal).
- Weg: de docker-motor en de container `cockpit3-docker`, de motor Local (`metingen/local`), de tegel Containers, de vakken Updates en Snel openen, het rode bolletje bij Containers, de secties Containers en Lokaal bij Instellingen en dat deel van de back-up.
- Het dashboard heeft nu vijf tegels (CPU, RAM, GPU, Netwerk, Disk I/O) en drie vakken (Aandacht, Grootste verbruikers, Schijven).
- Gebruik blijft de cijfers per container tonen; daarvoor leest `cockpit3-metingen` de Docker-socket nog steeds alleen-lezen.
- De compose heeft nog twee containers: `cockpit3` en `cockpit3-metingen`. Oude meldingen die naar Containers of Lokaal verwezen, openen nu het dashboard. Een oude back-up met Containers of Lokaal kun je nog terugzetten; die delen worden overgeslagen.

## 3.2.4 (12 december 2026)

- Logo: in het menu en op het inlogscherm heeft het logo nu vaste kleuren (blauwe C, groene hartslijn), dus gelijk in licht en donker, zoals het tabbladicoon.
- Apple touch icon en de iconen voor het manifest (192 en 512 px): opnieuw gemaakt met het logo op een heel licht vierkant, in plaats van transparant.

## 3.2.3 (11 december 2026)

- Containers op een smal scherm: de zoekbalk staat op een eigen regel en de knoppen Recent bijgewerkt, Beheer en Updates zoeken zijn even hoog en breken niet meer af.

## 3.2.2 (11 december 2026)

- Containers: nieuwe knop Recent bijgewerkt met datum en tijd, container, oude en nieuwe versie (het blok Geschiedenis bij Beheer is vervallen). De tekst 'x van y actief' staat nu onder de lijst.

## 3.2.1 (11 december 2026)

- Loginscherm: logo en naam staan naast elkaar bovenin het venster, het venster is even breed als bij de andere apps, en onder het venster staan het versienummer en de Auto/licht/donker-schakelaar. Dock kreeg dezelfde schakelaar.

## 3.2.0 (11 december 2026)

- Toegang (Cloudflare-tunnel en Nginx Proxy Manager, voorheen Gate) is helemaal verwijderd, op verzoek van Job. Weg zijn het tabblad, de container `cockpit3-gate` en alle code en koppelingen daarvan: de Python-motor, de API's onder `/gate/`, de tests, het vak Toegang op het dashboard, de sectie bij Instellingen en de back-up daarvan, de meldingen over tunnels en inlogpogingen, en de stijlen. Python en `cryptography` zitten niet meer in het image.
- Dashboard: Snel openen is nu dubbel breed, zodat de vijf vakken netjes een rechthoek vormen.
- Een oude back-up met een onderdeel Toegang kan nog steeds worden teruggezet; dat onderdeel wordt overgeslagen.
- Op de server: verwijder de container `cockpit3-gate`. De map `/DATA/AppData/cockpit3/gate` (met het Cloudflare-token en NPM-wachtwoord) wordt niet meer gebruikt en kun je zelf verwijderen.

## 3.1.22 (9 december 2026)

- Toegang, Dienst toevoegen: bovenaan staat een lijst met je containers. Kies je er een, dan worden naam en poort ingevuld, zodat je de poort niet hoeft te onthouden. De lijst komt uit Lokaal (containers met een gepubliceerde poort). Handmatig invullen blijft kunnen.

## 3.1.21 (7 december 2026)

- Toegang, doorverwijzingen: het doel mag nu ook een IP-adres met poort zijn (bijvoorbeeld http://192.168.1.10:8080), zoals NPM zelf ook toestaat. Een naam met http:// ervoor wordt gewoon geaccepteerd. Alleen een pad in het doel wordt nog geweigerd.

## 3.1.20 (7 december 2026)

- Toegang: doorverwijzingen (redirection hosts) in NPM. Onder Diensten staat een lijst met alle doorverwijzingen, je kunt er een aanmaken (naam, doel, soort 301/302/307/308, pad behouden, certificaat) en verwijderen. Alles loopt via de NPM-API en wordt teruggedraaid als het misgaat. Het NPM-account heeft Redirection Hosts nodig (View of Manage, voor aanmaken Manage); ontbreekt dat, dan blijft de rest van Toegang gewoon werken.

## 3.1.19 (6 december 2026)

- Containers bijwerken: per container loopt nu maar één actie tegelijk. Kwamen er twee tegelijk (een tweede klik, Alles bijwerken of de automatische update), dan hernoemde de tweede dezelfde container nog eens en gaf dat de melding "Renaming a container with the same name as its current name", terwijl de eerste update gewoon slaagde. De tweede wordt nu rustig geweigerd, zonder foutmelding.

## 3.1.18 (3 december 2026)

- Containers: het draaiende wieltje bij het bijwerken staat nu in het midden van de rij, op één lijn met de knoppen.

## 3.1.17 (2 december 2026)

- Containers bijwerken: de oude versie wordt eerst echt gestopt en gecontroleerd, ook als Docker of ZimaOS hem automatisch wil herstarten. Daardoor blijft een poort niet meer bezet door de oude container (de fout "Poort ... wordt al gebruikt door ...-dock-oud"). Bij een mislukte update komt de oude versie met zijn oorspronkelijke herstartregel terug.

## 3.1.16 (1 december 2026)

- Containers: bijwerken loopt niet meer vast op een restant van een eerdere update. Bleef er een container met de naam `naam-dock-oud` achter (bijvoorbeeld één die nooit is gestart), dan faalde elke volgende update met "container name is already in use". Cockpit ruimt zo'n gestopt restant nu eerst zelf op. Draait die container nog, dan krijg je een duidelijke melding en blijft hij ongemoeid.

## 3.1.15 (1 december 2026)

- Dashboard: de waarden staan op een computer rechts naast de ring, met de ringen op een vaste plek. Op een telefoon blijven ze eronder.

## 3.1.14 (1 december 2026)

- Dashboard: de bovenste rij toont ringen voor CPU, RAM, GPU, netwerk, schijfactiviteit en containers. Netwerk en schijf hebben een dubbele ring (binnenkomend en uitgaand, lezen en schrijven).

## 3.1.13 (30 november 2026)

- Donkere modus: heel donker blauwgrijs in plaats van zwartgrijs.

## 3.1.12 (30 november 2026)

- Meldingen: nieuw belletje rechtsboven met de laatste 200 meldingen. Een rood bolletje laat zien dat er iets nieuws is.
- Instellingen: back-up downloaden en terugzetten, per onderdeel te kiezen. Wachtwoorden en tokens zitten niet in het bestand.

## 3.1.11 (30 november 2026)

- Zakelijkere stijl: lichte modus met een lichtere, neutrale achtergrond; donkere modus zwartgrijs in plaats van nachtblauw.
- Hoeken minder afgerond, geen pilvormige knoppen en tabjes meer.
- Paginatitels zonder hoofdletters, rustiger blauw, zachtere schaduwen en vlakke knoppen.

## 3.1.10 (30 november 2026)

- Toegang: bij een dienst staat nu een kleine melding als een actieve proxy host of tunnelroute naar een poort of adres wijst dat niet reageert.

## 3.1.9 (30 november 2026)

- Alle instellingen staan nu bij elkaar onder het tandwiel, op de volle breedte, met een eigen sectie voor Schijven, Containers, Toegang en Lokaal.
- Er verandert pas iets als je op Opslaan klikt. Met Ongedaan maken zet je een sectie terug.
- De losse instellingen op Schijven, Toegang en Lokaal zijn weg. Op Containers heet de knop nu Beheer, met de updates, de geschiedenis en opruimen.
- Toegang: de namen van de diensten zijn minder dik en de diensten staan standaard uitgeklapt.
- Hersteld: Toegang kon heel af en toe "even niet bereikbaar" melden als er meerdere verzoeken tegelijk kwamen.

## 3.1.8 (30 november 2026)

- Nieuw logo: de C met hartslijn is dikker, de hartslijn staat verticaal precies in het midden en in de app volgen de kleuren licht en donker.
- Het tabbladicoon, app-icoon (ook op de iPhone) en het logo in Lokaal zijn nu doorzichtig, zonder achtergrond.

## 3.1.7 (30 november 2026)

- Op een telefoon (en elk smal scherm) staat het menu nu achter een menuknop rechtsboven, met Instellingen, Uitloggen en de dag/nachtkeuze erin.
- Op een telefoon past het netwerkcijfer op het Dashboard weer ruim in zijn tegel.

## 3.1.6 (30 november 2026)

- Hersteld: bij "Motor bijwerken" kon het venster blijven hangen terwijl de motor al was bijgewerkt. De pagina merkt de herstart nu op en laadt opnieuw.

## 3.1.5 (30 november 2026)

- Voller Dashboard dat op een groot scherm in één keer past: CPU, RAM, GPU, netwerk, Disk I/O en containers, daaronder aandachtspunten, grootste verbruikers, schijven, updates, Toegang en snel openen. Wat niet past staat achter "nog … meer".
- Het logo en de knoppen rechtsboven lijnen uit met de titel en de kolommen.
- Nieuwe aandachtspunten: een app die minstens 30 seconden veel CPU gebruikt (vanaf 50%) of veel geheugen gebruikt (vanaf 25%). Dit zie je op het Dashboard, het stuurt geen pushmelding.

## 3.1.4 (30 november 2026)

- Instellingen is nu een tandwiel rechtsboven in plaats van een tabblad.

## 3.1.3 (30 november 2026)

- Nieuw: een rood bolletje bij Containers in het menu zodra er een update klaarstaat.

## 3.1.2 (30 november 2026)

- Local heet nu Lokaal.
- Nieuw in Lokaal: met de knop kiezen vink je aan welke diensten in het overzicht staan, gegroepeerd per stack. Een hele stack verberg je in één keer. De containers blijven gewoon draaien.

## 3.1.1 (30 november 2026)

- Gate heet nu Toegang en staat in het menu vóór Local.
- Pagina's verspringen niet meer door de schuifbalk.

## 3.1.0 (30 november 2026)

- Nieuw: tabblad Local met links naar je diensten.
- Nieuw: tabblad Gate (Cloudflare-tunnel en Nginx Proxy Manager), met een eigen container zonder netwerkpoort. Meldingen van Gate lopen via Cockpit en wat aandacht vraagt staat op het Dashboard.
- Alle pagina's zijn even breed, met hetzelfde lettertype en de titel op dezelfde plek.
- Bijwerken: de compose is veranderd (nieuwe container `cockpit3-gate`), dus die moet opnieuw in ZimaOS worden gezet.

## 3.0.1 (30 november 2026)

- Op de server draait Cockpit nu op poort 5599, omdat 5598 al in gebruik is.

## 3.0.0 (30 november 2026)

- Cockpit, Disks en Dock samen in één tool, met één login en één menu: Dashboard, Gebruik, Schijven, Containers en Instellingen.
- Nieuw startscherm met wat aandacht vraagt.
- Meldingen van alle onderdelen via één schakelaar.
- Alleen thuis bereikbaar.
- De eigen containers van Cockpit kunnen niet vanuit het scherm worden gestopt of verwijderd.
