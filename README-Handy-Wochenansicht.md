# Handy-Wochenansicht – Installation

Dieser Patch basiert auf dem zuletzt gelieferten kumulativen Serienbrief-Patch für 1.000 Empfänger. Er ersetzt vollständige Dateien. Eigene zwischenzeitliche Änderungen an diesen Dateien bitte vorher sichern und gegebenenfalls zusammenführen.

## Aktualisieren

Die folgenden Dateien aus dem ZIP an denselben Speicherorten im Repository ersetzen:

- `assets/js/app.js`
- `assets/css/style.css`
- optional für die Entwicklungsprüfung: `tests/mobile-calendar.test.mjs`

Änderungen committen und veröffentlichen. Keine Supabase-Migration erforderlich. Anschließend die Seite auf dem Handy neu laden; falls alte Inhalte erscheinen, den Browser-Cache leeren bzw. die Web-App vollständig neu starten.

## Bedienung

- Raumkalender und Gesamtbelegungsplan zeigen im Hochformat Tag und Woche in einem an die Displaybreite angepassten Zeitraster; in der Woche stehen sieben Tage nebeneinander.
- Auf einen Tageskopf tippen, um die Tagesansicht mit breiteren Terminen zu öffnen. Auf Termine tippen, um ihre Details zu öffnen. Bei vielen parallelen Terminen ist die Tagesansicht übersichtlicher.
- Das Menü befindet sich auf dem Handy hinter der Menü-Schaltfläche und scrollt mit der Seite. Weitere Kalenderaktionen und die Auswahl der Rubriken lassen sich bei Bedarf aufklappen. Berechtigte können weiterhin über „Neuer Termin“ einen Termin erstellen.
- Die bestehende Monatsansicht und der separate Belegungsplan bleiben in ihrer bisherigen Form erhalten.

## Prüfung

Automatisiert erfolgreich: 99 bestehende JavaScript-Tests, 4 zusätzliche strukturelle Mobile-Tests und 55 Python-Tests. JavaScript-Syntax und CSS wurden geprüft. Ein visueller Test in einem echten Handy-Browser wurde in dieser Umgebung nicht durchgeführt. Bitte im Hoch- und Querformat testen: Menü öffnen/schließen, Woche und Tag wechseln, mehrere Termine und ganztägige Ereignisse anzeigen, Termin öffnen und als berechtigter Nutzer Termin anlegen, Rubriken ein-/ausblenden sowie Desktop- und Druckansicht überprüfen.
