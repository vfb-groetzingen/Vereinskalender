# Patch: interne Notiz für Ereignisse und Erinnerungen

## Enthaltene Änderungen
- `assets/js/annual-events.js`: optionales, beim Bearbeiten vorausgefülltes Notizfeld im gemeinsamen Formular für Ereignisse und separate jährliche Erinnerungen.
- `supabase/migration-annual-email-event-notes.sql`: idempotente Ergänzung der Spalte `notes` mit einer Begrenzung auf 1000 Zeichen.
- Die Notiz wird als separates Datenbankfeld gespeichert, nicht in `body_html` übernommen und nicht in E-Mail-Vorlagen eingefügt.
- Es werden keine RLS-Regeln erweitert oder geändert.

## Einspielen
1. Die SQL-Datei einmal im Supabase SQL Editor ausführen (sie kann gefahrlos erneut ausgeführt werden).
2. `assets/js/annual-events.js` im Projekt durch die enthaltene Datei ersetzen.
3. Beide Formulare testen: „Erinnerung anlegen“ sowie „Ereignis anlegen“; außerdem eine bestehende Erinnerung/ein bestehendes Ereignis bearbeiten und die Notiz erneut öffnen.

Ein Unified Diff der JavaScript-Änderung liegt als `annual-events-notes.patch` bei. Die enthaltene JS-Datei basiert auf der bereitgestellten aktuellen Datei.
