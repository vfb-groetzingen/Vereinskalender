# Wochenansicht im Handy-Hochformat: Korrektur

## Ursache und Lösung

Im älteren Paket „Handy-Ansichten“ blendet `assets/css/mobile-input-optimization.css` die Kalender mit `display: none !important` aus, um sie durch eine Terminliste zu ersetzen. Der vorherige Wochenansicht-Patch hat diese Regel nicht berücksichtigt. Die neue Regel in `style.css` übersteuert sie gezielt für den Raumkalender und Gesamtbelegungsplan – auch dann, wenn die ältere Datei nach `style.css` geladen wird. Die Eingabeoptimierung für Dialoge bleibt unangetastet.

Die Gesamtansicht erhält eine kompakte Kopfzeile mit „Rubriken“, „+“ (für berechtigte Nutzer) und weiteren Aktionen. Die Rubrikenauswahl enthält die Farben; die separate Farblegende benötigt auf dem Handy keinen zusätzlichen Platz. Datumsnavigation und Tag/Woche/Monat sind auf zwei Zeilen verdichtet. Das siebenspaltige Zeitraster steht direkt darunter. Tagesköpfe öffnen die Tagesansicht; Buchungen bleiben antippbar.

## Installation: eine der beiden Varianten

**Voraussetzung:** Der vorherige Patch „Handy-Wochenansicht“ ist installiert. Bei eigenen zwischenzeitlichen Änderungen an `app.js` oder `style.css` Dateien sichern und Änderungen zusammenführen.

### Variante A – vollständige Dateien ersetzen

Die folgenden zwei Dateien aus diesem ZIP im Repository an denselben Pfaden ersetzen:

- `assets/js/app.js`
- `assets/css/style.css`

Die Datei `assets/css/mobile-input-optimization.css` und ihre Einbindung in `index.html` bleiben unverändert. Keine Supabase- oder Datenbankmigration nötig.

### Variante B – Änderungspatch anwenden

Im Repository-Hauptverzeichnis den mitgelieferten `Handy-Wochenansicht-Fix.patch` zuerst mit `git apply --check Handy-Wochenansicht-Fix.patch` prüfen, anschließend mit `git apply Handy-Wochenansicht-Fix.patch` anwenden. Bei Konflikten nicht erzwingen; die Änderungen mit dem eigenen Stand zusammenführen. Variante A und B nicht beide anwenden.

Danach committen, veröffentlichen und die Seite auf dem Handy neu laden. Falls weiterhin die alte Darstellung erscheint: Browser-Cache aktualisieren bzw. die Web-App vollständig schließen und neu öffnen.

## Prüfung und Grenzen

99 bestehende und 5 zusätzliche JavaScript-Tests, 55 bestehende Python-Tests sowie 3 CSS-Kaskadentests bestanden. Letztere berücksichtigen die ältere Mobile-CSS-Datei in beiden Lade-Reihenfolgen bei 320, 390 und 640 Pixeln. Eine echte visuelle Safari-/Handy-Prüfung war in der Testumgebung nicht möglich. Bitte nach Veröffentlichung prüfen: sieben Tage und Stundenraster sichtbar, Termine antippbar, Tageskopf öffnet den Tag, Woche vor/zurück, Rubrikenfilter, Neuer Termin, Menü sowie Desktop und Druck. Bei sehr vielen parallelen Terminen ist die Tagesansicht übersichtlicher.

Die Dateien im `tests`-Ordner sind nur für die Entwicklungsprüfung. Die Kaskadentests benötigen Python-Pakete `tinycss2`, `cssselect2` und `lxml`; die CSS-Datei im Test-Fixture ist keine zu installierende Produktivdatei.
