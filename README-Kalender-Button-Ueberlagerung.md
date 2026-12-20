# Kalenderanfang: mögliche Überlagerung des Buttons beseitigen

## Befund

Die bisherige Funktion `calendarJumpButton(direction)` erzeugt beide Buttons; die eigentliche Sprungbehandlung liegt separat in `bindCalendarJumps`. Eine Aufteilung des erzeugenden Codes allein ändert deshalb nicht, ob der untere Button einen Tipp erhält.

Das Zeitraster hat bei den derzeitigen Einstellungen (07:00–23:00, 48 Pixel je Stunde) eine Höhe von 16 Stunden, erzeugte aber 17 jeweils 48 Pixel hohe Rasterzeilen. Die letzte Zeile ragte über das Raster hinaus. Da der Rasterkörper relativ positioniert ist und der Button unmittelbar darunter liegt, kann die überstehende Zeile den unteren Button überlagern und Touch-Eingaben abfangen. Dies ist eine gut begründete mögliche Ursache; ein Nachweis auf dem betroffenen iPhone steht noch aus.

## Änderung

- Raumkalender und Gesamtbelegungsplan zeichnen nur noch die tatsächlich vorhandenen Stundenintervalle; die letzte Uhrzeitbeschriftung bleibt erhalten, ohne eine weitere volle Stunde Höhe zu belegen.
- Beide Sprungflächen erhalten zusätzlich eine Positionierung über dem Raster, damit überstehende Elemente sie nicht verdecken.
- Die zuletzt veröffentlichte Funktion zum Springen selbst bleibt ansonsten unverändert.

## Einspielen

Aus diesem ZIP die zwei Dateien an denselben Pfaden im Repository aktualisieren:

- `assets/js/app.js`
- `assets/css/style.css`

Die vollständigen Dateien basieren auf dem am Ende dieser Unterhaltung gelesenen öffentlichen GitHub-Stand. Eigene zwischenzeitliche Änderungen sichern und gegebenenfalls zusammenführen. Alternativ `git apply --check Kalender-Button-Ueberlagerung.patch` und bei Erfolg `git apply Kalender-Button-Ueberlagerung.patch` ausführen; nicht zusätzlich die vollständigen Dateien ersetzen. Keine Datenbankmigration und keine Änderung von `mobile-input-optimization.css` oder `index.html` erforderlich.

Anschließend committen, veröffentlichen und die Website auf dem Handy vollständig neu laden; falls nötig Cache aktualisieren oder Web-App neu starten.

## Tests und Einschränkung

Die automatisch erzeugten Raster beider Kalender wurden auf 16 Stundenzeilen und 17 Uhrzeitbeschriftungen getestet. Ein vereinfachter visueller Layouttest zeigt die Überlagerung ohne und die höhere Schaltflächenebene mit der CSS-Korrektur. Außerdem bestanden 99 bestehende und 10 mobile JavaScript-Tests, 55 bestehende Python-Tests sowie 4 CSS-Kaskadentests. Die Dateien unter `tests/` sind nur für die Entwicklungsprüfung; der Layoutmodell-Test benötigt `weasyprint`, `pymupdf` und `tinycss2`.

Ein echter Touch- und Safari-Test auf dem betroffenen iPhone war hier nicht möglich. Bitte nach Veröffentlichung im Raumkalender und Gesamtbelegungsplan, jeweils im Hoch- und Querformat, zunächst „Zum Tagesende“ und danach „Zum Kalenderanfang“ antippen und prüfen, ob der Rücksprung zuverlässig funktioniert.
