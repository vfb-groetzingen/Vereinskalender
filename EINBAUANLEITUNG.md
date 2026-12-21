# Mobile Kalenderansichten – Einbauanleitung

## Inhalt und Änderungen

- Erinnerungs- und Ereigniskalender in Tag, Woche und Monat werden auch bei der nachgeladenen Datei `mobile-input-optimization.css` angezeigt. Kopf, Steuerung und Raster sind für Smartphones und flache Querformate verdichtet. Die vollständige Ereignisliste bleibt erhalten.
- Ein Tippen auf ein Datum im Monats- oder Wochenraster öffnet die Tagesansicht. Dort übernehmen die Schaltflächen zum Erstellen den gewählten Tag und Monat. Bestehende Ereignisse bleiben über ihre Einträge bearbeitbar. Doppelklick und Rechtsklick auf ein freies Monatsfeld bleiben verfügbar.
- Der Ereignis-/Erinnerungsdialog erhält eine für niedrige Querformat-Höhen scrollbare Formularfläche.
- Im separaten Belegungsplan waren Tag-, Wochen- und Monatsansicht durch das ältere Mobil-CSS ausgeblendet. Diese Ansichten werden wieder dargestellt. Breite Zeit- und Wochenraster sind horizontal wischbar. Die Monatsraster des separaten und des Gesamtbelegungsplans sind auf kleinen Bildschirmen innerhalb der Rasterfläche horizontal wischbar.
- Die Datei `mobile-input-optimization.css` bleibt unverändert. Die bereits bestehenden Sichtbarkeitskorrekturen für Raumkalender und Gesamtbelegungsplan bleiben bestehen.

## Installation: eine von zwei Varianten

**Variante A: Dateien ersetzen.** Die folgenden zwei vollständigen Dateien aus dem Paket an dieselben Pfade im Repository kopieren:

- `assets/css/style.css`
- `assets/js/annual-events.js`

Die Dateien basieren auf dem geprüften öffentlichen GitHub-Stand. Eigene zwischenzeitliche Änderungen vorher sichern und gegebenenfalls zusammenführen.

**Variante B: Patch anwenden.** Im Wurzelverzeichnis des Repositorys ausführen:

```sh
git apply --check Mobilansichten-Erinnerungen-Ereignisse.patch
git apply Mobilansichten-Erinnerungen-Ereignisse.patch
```

Dazu die Patchdatei vorher in das Wurzelverzeichnis legen. Bei Fehlern nicht blind anwenden, sondern Abweichungen prüfen. Nicht beide Varianten kombinieren. Die Patchdatei ändert ausschließlich die beiden oben genannten Produktionsdateien.

Es ist keine Änderung an `index.html` oder der älteren Mobil-CSS und keine Supabase-Migration erforderlich. Anschließend committen, veröffentlichen und die Seite auf dem Gerät vollständig neu laden; gegebenenfalls Browser-Cache bzw. Web-App aktualisieren.

## Tests

Die Tests im Paket sind optional. Für die zusätzlichen Prüfungen die beiden enthaltenen Dateien unter `tests/` in das Repository kopieren. Dann ausführen:

```sh
npm test
node --test tests/annual-mobile.test.mjs
python3 tests/test_annual_mobile_cascade.py
```

Der CSS-Kaskadentest benötigt die Python-Pakete `tinycss2`, `cssselect2` und `lxml`. Er prüft Regelgewichte und die tatsächliche Lade-Reihenfolge beider CSS-Dateien, simuliert aber keinen Browser und keine Bildschirmdarstellung.

Im vorbereiteten Projekt bestanden 99 vorhandene JavaScript- und 55 vorhandene Python-Tests sowie 13 zusätzliche mobile JavaScript- und 3 CSS-Kaskadentests. Die Funktions- und Darstellungsprüfung auf einem echten iPhone, insbesondere Safari in Hoch- und Querformat mit geöffneter Tastatur, steht noch aus. Bitte nach Veröffentlichung prüfen, einschließlich Datumsauswahl, Anlegen und Bearbeiten sowie horizontalem Wischen im Belegungsplan. Andere Seiten wurden nicht vollständig visuell geprüft.
