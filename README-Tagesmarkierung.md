# Tagesmarkierung im Vereinskalender

## Inhalt
- Die heutige Spalte und die heutigen Tageszellen werden im Gesamtbelegungsplan hervorgehoben.
- Im Ereigniskalender wird der heutige Tag in Tag-, Wochen- und Monatsansicht markiert.
- Die Markierung verwendet eine hellblaue Hervorhebung.
- Die bestehende Ereignis-Mailfunktion in `assets/js/annual-events.js` bleibt erhalten.

## Installation
1. Vor dem Ersetzen eine Sicherung des aktuellen Projektstands erstellen.
2. Den Inhalt dieses Archivs im Stammverzeichnis des Vereinskalender-Projekts entpacken und vorhandene Dateien ueberschreiben.
3. Die Aenderungen wie gewohnt pruefen und veroeffentlichen.
4. Im Browser die Seite neu laden; falls noetig einen erzwungenen Neuaufruf ausfuehren.

Es ist keine Supabase- oder Datenbankmigration erforderlich.

## Tests
Der neue Regressionstest ist in `npm test` enthalten. Er prueft die Tagesmarkierungen im Gesamtbelegungsplan und Ereigniskalender sowie die zugehoerigen Styles.
