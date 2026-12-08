# Auditprotokoll und Buchungsmail-Typen

## Aenderungen
- Kalenderereignisse werden bei Erstellung, Aenderung und Loeschung im Termin-Aenderungsprotokoll erfasst.
- Statuswechsel von Buchungsmails werden mit Typ, Empfaenger, Titel, Kalender-/Ressourcen- und Termindaten protokolliert.
- Die Typen erscheinen lesbar als Buchungsbestaetigung, Aenderungsmitteilung, Absage oder Erinnerung.
- Bereits erfolgreich versendete Buchungsmails werden aus den noch vorhandenen Outbox-Daten einmalig nachgetragen.
- Die Tagesmarkierung aus dem vorherigen Update bleibt enthalten.

## Installation
1. Vor dem Einspielen eine Sicherung des Projektstands und der Datenbank erstellen.
2. Die Datei `supabase/migration-audit-events-and-booking-mail-types.sql` im Supabase SQL Editor ausfuehren. Sie setzt voraus, dass `admin_audit_log`, `annual_email_events` und `booking_email_outbox` bereits durch die bestehenden Migrationen angelegt wurden.
3. Den Inhalt des Archivs im Stammverzeichnis des Vereinskalender-Projekts entpacken und vorhandene Dateien ueberschreiben.
4. Aenderungen wie gewohnt pruefen und veroeffentlichen.

## Hinweise
- Der neue Ereignis-Trigger protokolliert Aenderungen ab Ausfuehrung dieser Migration; fruehere Ereignis-Aenderungen lassen sich aus dem aktuellen Datensatz nicht rekonstruieren.
- Bereits gesendete Buchungsmails werden nur dann nachgetragen, wenn die zugehoerigen Outbox-Datensaetze noch vorhanden sind.
- Die Migration ist wiederholbar; vorhandene Mail-Erfolgseintraege werden nicht doppelt nachgetragen.
- Die npm-Test-Suite enthaelt Regressionstests fuer Ereignisprotokolle, Mailtypen und Tagesmarkierungen.
