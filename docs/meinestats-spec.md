# Meine Stats – Spezifikation (Stand 17.11.2026)

## Ziel
Marcs persönliche Statistik (bisher OneNote): eigene Spiele **als Trainer**, **als Spieler (Goalie)** und **als Fan**, mit Rangtabellen und Auswertungen. Unabhängig von den Teams/Kadern der App.

## Zugang
- Kachel **🏅 Meine Stats** oben auf der Hauptseite (`admin.js`), Route `#/meinestats` (in `TOOLS` mit `persoenlich: true` → nicht auf der Team-Startseite).
- Lesen: Admin + Zuschauer:in (`sieht_alles()`), Schreiben: nur voller Admin (`ist_admin()`). Staff sieht nichts.
- Ausnahme zur Regel «neue Tabellen mit Bezug zu kaderlisten/einsaetze»: die Daten sind persönlich, nicht teambezogen.

## Datenmodell (SQL 09)
- `ms_vereine` (name unique, land) – jeder Verein nur einmal, **ein Name** (Spiele/Tabellen zeigen auf die id → Umbenennen wirkt überall). Suche ohne Akzente/Gross-klein. Spalte `aliase` seit SQL 11 leer und unbenutzt (Wunsch Marc 17.11.).
- **Fusionen** (SQL 18): `ms_vereine.nachfolger_id` (→ heutiger Verein, kein Selbstbezug) + `fusion_ab` (Saison). Spiele/Tabellen behalten den damaligen Namen (Hinweis «→ heute …»); Gegner-Bilanz fasst unter dem heutigen Verein zusammen (Schalter «Fusionen zusammenfassen», Aufteilung «davon als … (bis 2024/25)», Suche findet auch alte Namen); Verwaltung zeigt «→ fusioniert in …» / «entstanden aus …»; Verein-Dialog: Felder «Fusioniert in» + «ab Saison». Erste Fusion: UHT Eggiwil + Unihockey Schüpbach → Unihockey Emme ab 2025/26.
- `ms_hallen` (ort, name; unique) – «Ort, Halle».
- `ms_abschnitte` = eine Saison/ein Turnierjahr (Sortierung: Turnierjahr 2026 = Saison 2026/27) mit einem Team: bereich (trainer|spieler|fan), saison (frei: «2023/24» oder «2025»), kategorie (Meisterschaft, Prague Games …), verein_id, team, gruppe, staff (Text), notiz, geloescht_am (Papierkorb).
- `ms_spiele`: teil (Unterabschnitt, z.B. «La Saga Tenero»), datum, zeit, halle_id, livestream, eigene Spiele: gegner_id + gegner_zusatz (z.B. «U17»), Fan: heim_id/gast_id + liga; tore1/tore2 (= wir/Gegner bzw. Heim/Gast), entscheid (nv|np), spielart (meisterschaft, cup, test, turnier, playoff, abstieg, laenderspiel; «ko» seit SQL 20 nicht mehr verwendet – Gruppe/K.o. steht als «Gruppenspiel» / «K.o.-Spiel» in der Notiz), ich (Trainer: dabei|nicht; Spieler: tor|ersatz|nicht), abgesagt, notiz.
- `ms_werdegang.turnier` (SQL 19): Häkchen 🏆 Turnier (Name im Feld «Liga / Turnier»), erscheint im Saison-Kasten unter dem Team und oben als «🏆 Turniere: Prague Games 2017, …»; Abzeichen z.B. «Team + Turnier». Turnierjahr = Saison, die im Sommer beginnt.
- `ms_werdegang` (SQL 13): Junioren-Werdegang, **ungefähr und isoliert** (fliesst in keine andere Zahl ein): saison, verein_id, team, liga, ohne_meisterschaft, spiele (ca., optional), notiz (Skorerpunkte, Position usw. als Text). Fehlt die Tabelle, wird das Kapitel ausgeblendet.
- `ms_tabellen`: Rangtabellen-Zeilen pro Abschnitt (titel trennt mehrere Tabellen), rang, verein_id, team (Zusatz), eigenes, sp, s, u, snv, nnv, n, tore, gegentore, punkte (leere Spalten werden nicht angezeigt).
- In der 💾 Sicherung enthalten. Realtime aktiv.

## Ansichten
- **Übersicht:** grosse Zahl = «Spiele als Trainer oder Spieler (Aktiv-Bereich)» = Trainer dabei + Spieler auf dem Matchblatt ohne Testspiele, darunter Aufteilung + Hallen, Fan-Spiele nur klein «dazu X als Fan geschaut»; Trainer (Spiele dabei, S/U/N, Siegquote, Tore), Goalie (Hinweis «im Aktiv-Bereich, nicht Junioren · Testspiele nicht eingerechnet» – Testspiele werden hier und in der grossen Zahl auch wirklich weggelassen, Matchblatt, im Tor, Ersatz, Bilanz im Tor, Gegentore + Ø, erstes Spiel), **🏑 Mein Unihockey** (unter der grossen Zahl: «seit 2012/13» = früheste Saison aus Werdegang + Spieler-Saisons, «16. Saison · läuft aktuell (2026/27)» = aktuelle Saison ab Beginn gezählt, die Einstiegs-Saison zählt nicht (war nicht komplett; Saisonwechsel 1. Juli), Saisons gespielt = Anzahl verschiedener Saisons ohne Einstiegs-Saison, inkl. laufende (passt zur «x. Saison»), Junioren/Aktiv getrennt, beides zählt einmal; reine Trainer-Saisons zählen nicht; `laufbahn()`), **🧒 Junioren-Werdegang** (zugeklappt, unter Goalie: Warnhinweis «ungefähre Angaben», «X Saisons · ca. Y Spiele», Liste pro Saison/Team neueste oben, **gleiche Saison in einem blauen Kasten mit «2 Teams»**, Admin: ＋ Eintrag / antippen zum Ändern), Fan (Hinweis «ab Saison 26/27» = früheste Fan-Saison, Spiele, Halle/Livestream, meistgesehenes Team, Tore); zuletzt gespielte Spiele.
- **Spiele:** Trainer/Spieler/Fan, **ein Dropdown pro Team + Saison** (`gruppiereBloecke`: gleicher Bereich, Verein, Team und `saisonName`; z.B. 2025 ZPGD B14 White = La Saga + Prague Games). Darin jeder Block als Unterabschnitt mit eigenem Kopf (Kategorie, Bilanz), Gruppe, Knöpfen, Spielen, Tabellen – neuestes Turnier oben; Gesamtbilanz im Kopf, Staff nur einmal wenn gleich. Nur Anzeige, DB unverändert. Sonst wie bisher: (Gruppe, Staff, Knöpfe, Notiz, Spiele **neueste oben**, ohne Datum unten, Rangtabellen). Admin-Knöpfe oben im Block: ＋ Spiel, ＋ Rangtabelle, ✏️ Saison/Team (🗑 → Papierkorb), runder ＋ = neue Saison/Team.
- **Auswertung** (eigener Tab) am 30.11. entfernt – alles ist jetzt unter Analysen (alter Link `#/meinestats/auswertung` öffnet Analysen). Die **Auswahl-Leiste** (`filterLeiste`) von dort gilt für alle Analysen: Bereich (Alle · 🎽+🥅 · Trainer · Spieler · Fan), Saison (Turnierjahr → Saison, `saisonName()`), Kategorie, Team (einzeln oder «Verein (alle Teams)»), «Zählen» (alle / dabei / gespielt), Spielart-Knöpfe; die Listen schränken sich gegenseitig ein.
- **Analysen** (Tab, Auswahl-Leiste über `filterLeiste()`):
  - Unter-Tabs (gemerkt): 🗺️ Karte · 🥅 Goalie · 🏆 Rekorde · 📈 Saisons · 🏅 Meilensteine · ⚔️ Duell · 🗓️ Kalender · 👀 Fan («Wann» und «Laufbahn» am 30.11. auf Wunsch entfernt)
  - **🗺️ Karte** (`meinestats-karte.js`): Leaflet 1.9.4 (jsDelivr, erst bei Bedarf geladen) + OpenStreetMap-Kacheln. Punkt pro Halle in Vereinsfarbe, **Grösse = Anzahl Spiele** (keine Farb-Legende, Wunsch Marc). Startansicht = Hallen in der Schweiz, Knopf «🌍 Alle (x im Ausland)». Punkt antippen → Halle mit Bilanz, Aufteilung 🎽🥅👀 und allen Spielen. Darunter Liste **«Alle Hallen & Orte»** (Umschalter Hallen/Orte, Suche, inkl. 📺 Livestream) – antippen zeigt die Spiele unter der Karte.
    Standorte (SQL 21: `ms_hallen.lat/lon/geo`): Admin-Knopf «📍 Standorte suchen» → OpenStreetMap Nominatim (nur «Halle, Ort», 1 Anfrage/Sek.), sonst Ortsmitte (`geo = 'ort'`); «📍 Punkt setzen» → Tipp auf die Karte (`geo = 'hand'`). Ort/Name geändert → Standort zurückgesetzt (ausser von Hand).
    **Neue Hallen** (Spiel-Dialog oder Verwaltung) und Hallen mit geändertem Ort/Namen werden **automatisch platziert** (`autoStandort`, im Hintergrund, nacheinander). Liste **«📍 Noch genau platzieren»** unter der Karte (unabhängig von der Auswahl): alle Hallen in der Ortsmitte oder ohne Standort, mit Knopf «📍 Setzen». Verwaltung zeigt dafür das Abzeichen «📍 Ortsmitte» / «📍 ohne Standort».
  - **🥅 Goalie** (Bereich fix Spieler, alle Teamspiele): Umschalter «Nur meine Spiele» (Kennzahlen, Ø Gegentore pro Saison als Linie + Tabelle, Gegentore pro Spiel in Gruppen 0–2/3–4/…, beste Spiele, meiste Gegentore) / «Ganze Saison (Vergleich)» = Ich vs. «andere Goalies» (alle Spiele, in denen ich nicht im Tor war; nur mit Resultat), zwei Linien + Tabelle pro Saison.
  - **🏆 Rekorde**: höchster Sieg/Niederlage, torreichstes Spiel, meiste eigene Tore; Serien (Siege, Niederlagen, ungeschlagen, ohne Sieg, aktuelle) chronologisch über die Auswahl; knappe Spiele (≤ 1 Tor bzw. n.V./n.P.); Lieblings-/Angstgegner (ab 3 Spielen, Fusionen gemäss Schalter); Fan-Rekorde.
  - **Fan nur im Unter-Tab 👀 Fan**: alle anderen Analysen zeigen nur 🎽+🥅 / Trainer / Spieler (`filterLeiste(…, { ohneFan: true })`), keine Fan-Rekorde mehr; der Fan-Tab hat den Bereich fix (`{ bereich: 'fan' }`).
  - **📈 Saisons**: Siegquote pro Saison (Linie 0–100 %, beste Saison ab 3 Spielen), Ø Tore vs. Ø Gegentore (2 Linien), Schlussrang in der Meisterschaft (Trainer/Spieler, 1 oben, nur Kategorie Meisterschaft – Turnier-Gruppen nicht vergleichbar), Tabelle «Alle Saisons & Teams» (fett = Saison, darunter jedes Team/Turnier mit Bilanz und Schlussrang).
  - **🏅 Meilensteine**: 1./10./25./50./75./100./150. … Spiel (chronologisch, gemäss Auswahl und «Zählen»), je Bereich + «Gesamt» wenn mehrere; nächster Meilenstein mit Fortschrittsbalken; Premieren = erstes Spiel pro Team.
  - **⚔️ Duell**: oben Liste **«Alle Gegner»** (Suche – findet auch frühere Namen –, Sortierung meiste Spiele / beste / schlechteste Bilanz / A–Z, Schalter «Fusionen zusammenfassen»), Gegner antippen → Bilanz, Tore, aktuelle Serie, letzte Begegnung, Tordifferenz pro Spiel als Balken (antippbar), höchster Sieg/Niederlage, alle Spiele.
  - **🗓️ Kalender**: Saison wählen (oder Saison aus der Auswahl oben) → Monatskalender, Spieltage farbig **nach Bereich** (🎽 Trainer rot, 🥅 Spieler grün, 👀 Fan blau, zwei Bereiche am selben Tag = zweifarbig), Zahl bei mehreren Spielen; Spieltage, Doppel-Tage, längste Pause; Tag antippen → Spiele.
  - **👀 Fan** (Bereich fix Fan): Halle vs. Livestream, Ligen, Tore gesehen (Ø pro Spiel), Heimsiege-Quote; Listen **Ligen/Wettbewerbe** und **Teams** (mit Balken) zum Antippen → alle Spiele der Liga bzw. des Teams (beim Team mit Bilanz aus Sicht des Teams), ✕ schliesst.
  - Logik in `meinestats-logik.js`: `serien`, `rekorde`, `knapp`, `verlaengerung`, `gegnerRangliste`, `wochentag`, `saisonVon`, `meilensteine`, `proTag`, `laengstePause`. Diagramm: eigenes kleines SVG (`linienChart`).
- Tab Verwaltung heisst jetzt «⚙️» (Platz für 5 Tabs auf dem Handy).
- **Verwaltung:** Vereine & Hallen bearbeiten, **zusammenführen** (alles geht an den Ziel-Eintrag, alter Eintrag wird gelöscht), Papierkorb (wiederherstellen / endgültig mit Eintippen).
- Resultatfarben: Sieg grün, Niederlage rot, Unentschieden orange; n.V./n.P. zählen als Sieg/Niederlage (separat ausgewiesen).

## Eingabe-Hilfen
- Esc schliesst zuerst nur ein offenes Dropdown, nicht den Dialog.
- **Ein Dropdown-Typ für alle Felder** (wie Heim/Gast, `machePicker` / `textAuswahl`): antippen → ganze Liste scrollbar (passende Vorschläge oben, Trenner «Alle»), tippen → Treffer, neuer Wert mit «＋ … neu». Gilt für Verein/Halle sowie Liga, Teil, Saison, Kategorie, Team, Gruppe, Tabellen-Titel, Land, Ort, Hallenname, Werdegang (Saison, Team, Liga). Nur die Vereine im Rangtabellen-Editor nutzen noch eine Datalist.
- Spiel-Dialog: Feld Gegner/Heim/Gast bzw. Halle antippen ohne zu tippen → Vorschläge aus diesem Block (häufigste zuerst), dann aus anderen Saisons desselben Teams.
- Saison/Team-Dialog: «Mein Verein» schlägt bisherige eigene Vereine vor; Team und Gruppe schlagen Werte vor, die zum gewählten Verein (und Team) passen.

## Dateien
`meinestats.js` (Oberfläche), `meinestats.css`, `meinestats-logik.js` (Rechnen, Suche; ohne Oberfläche).

## Startdaten
SQL 12: «2025 ZPGD – B14 White» getrennt in **La Saga** (Tenero, Kategorie «La Saga») und **Prague Games** (je eigener Block mit Spielen + Rangtabelle). Grundsatz: jedes Turnier = eigener Block, nicht als «Teil» im selben Block.

## Startdaten (Import)
Einmaliger Import aus dem OneNote-PDF (13 Saisons/Teams, 187 Spiele, 65 Tabellenzeilen) – bewusst **nicht im Repo** (öffentlich, enthält Staff-Namen); SQL wurde Marc direkt gegeben.
