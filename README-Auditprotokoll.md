# Auditprotokoll: Ereigniskontext und Direktlink

## Aenderungen
- Kalenderereignisse zeigen im Termin-Aenderungsprotokoll den zugeordneten Kalender bzw. die Ressourcennamen. Ereignisse ohne Raum-/Platzzuordnung werden als "Ereigniskalender" angezeigt.
- Einmalige, jaehrliche und mehrtaegige Ereignisdaten werden in der Termin-Spalte angezeigt.
- "Ereignis oeffnen" fuehrt bei noch vorhandenen Ereignissen direkt zum Bearbeitungsdialog. Geloeschte Ereignisse verweisen auf den Ereigniskalender.
- Mailstatus von Buchungsmails bleibt mit Typ, Empfaenger und Status nachvollziehbar.
- Die Tagesmarkierung aus dem vorherigen Update bleibt enthalten.

## Installation
1. Vor dem Einspielen eine Sicherung des Projektstands und der Datenbank erstellen.
2. Falls noch nicht geschehen, `supabase/migration-audit-events-and-booking-mail-types.sql` im Supabase SQL Editor ausfuehren. Die Migration setzt voraus, dass `admin_audit_log`, `annual_email_events` und `booking_email_outbox` bereits existieren; sie kann wiederholt ausgefuehrt werden.
3. Den Inhalt des Archivs im Stammverzeichnis des Vereinskalender-Projekts entpacken und vorhandene Dateien ueberschreiben.
4. Aenderungen wie gewohnt pruefen und veroeffentlichen.

## Hinweise
- Die Ereignisprotokollierung gilt ab Ausfuehrung der Datenbankmigration. Fruehere Ereignis-Aenderungen lassen sich aus dem aktuellen Datensatz nicht rekonstruieren.
- Direktlinks oeffnen vorhandene Ereignisse im Bearbeitungsdialog. Bei geloeschten Ereignissen bleibt der Link zum Ereigniskalender.
- Die Regressionstests fuer Protokollkontext, Direktlinks, Mailtypen und Tagesmarkierungen sind in `npm test` enthalten.
