# Mobile Safari: Kalenderansichten

## Änderungen
- Tag-/Wochenraster im Gesamtbelegungsplan stehen auf schmalen Displays vor der langen Farblegende.
- Die Mindestbreite des Gesamtzeitgitters richtet sich nach der Anzahl angezeigter Tage; die Woche bleibt horizontal wischbar.
- Kalender-Scroller erhalten iOS-Touch-Scrolling; eine CSS-Kalkulation mit Multiplikation wurde durch intrinsische Breite ersetzt.
- Jahresereignis-Tag-/Wochenraster erhalten ihre Spaltenzahl explizit, statt sie in Safari aus einer CSS-Variable in `repeat()` abzuleiten.
- Die bereits ergänzte interne Notiz für Ereignisse und Erinnerungen bleibt enthalten.

## Einspielen
Die enthaltenen Dateien ersetzen die entsprechenden Dateien unter `assets/js/` und `assets/css/`. Danach GitHub Pages neu veröffentlichen und auf dem iPhone Tag, Woche und Ereigniskalender testen.

Die JavaScript-Syntax und CSS-Struktur sind geprüft; eine physische iPhone-/Safari-Ausführung war hier nicht möglich.
