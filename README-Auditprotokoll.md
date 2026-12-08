# Auditprotokoll: Kalendername und Ereignislink

## Aenderungen
- Protokollzeilen ermitteln die Kalenderressourcen aus dem Audit-Snapshot oder ersatzweise aus dem aktuellen Ereignisdatensatz. Ereignisse ohne Ressourcen erscheinen als "Ereigniskalender".
- Einmalige, jaehrliche und mehrtaegige Ereignisdaten werden angezeigt.
- Die Ereignis-ID wird aus dem Protokollfeld oder dem Snapshot genommen. Der Link oeffnet vorhandene Ereignisse direkt im Bearbeitungsdialog; geloeschte oder nicht mehr auffindbare Eintraege fuehren zum Ereigniskalender.
- Die Datenbankmigration speichert die Ressourcennamen kuenftig direkt im Ereignis-Snapshot.
- Mailtypen und Tagesmarkierung aus den vorherigen Aenderungen bleiben enthalten.

## Installation
1. Vor dem Einspielen eine Sicherung des Projektstands und der Datenbank erstellen.
2. Die Datei `supabase/migration-audit-events-and-booking-mail-types.sql` im Supabase SQL Editor erneut ausfuehren. Damit wird die bestehende Triggerfunktion um gespeicherte Kalendernamen erweitert. Die Migration kann wiederholt ausgefuehrt werden; erfolgreiche Mailprotokolle werden nicht doppelt nachgetragen.
3. Den Inhalt des Archivs im Stammverzeichnis des Vereinskalender-Projekts entpacken und vorhandene Dateien ueberschreiben.
4. Aenderungen wie gewohnt pruefen und veroeffentlichen.

## Hinweise
- Die Ereignisprotokollierung gilt ab der urspruenglichen Migration. Fruehere Aenderungshistorien lassen sich nicht rekonstruieren.
- Die Kalenderzuordnung alter, noch vorhandener Ereignisse wird ersatzweise aus dem aktuellen Ereignisdatensatz gelesen. Bei geloeschten Eintraegen steht die gespeicherte Snapshot-Zuordnung zur Verfuegung.
- Die Regressionstests fuer Kontext, Direktlink, Mailtypen und Tagesmarkierung sind in `npm test` enthalten.
