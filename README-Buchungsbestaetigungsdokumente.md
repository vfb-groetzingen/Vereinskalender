# Patch: Dokumente an Buchungsbestätigungen

Der kumulative Patch enthält den aktuellen Auditprotokoll-Patch sowie die Erweiterung der Buchungsmaske und des Mailversands.

## Installation

1. Das Vereinskalender-Komplettpaket in das Projektverzeichnis entpacken.
2. Den Inhalt dieses ZIP-Patches aus dem Projektstamm darüberlegen. Die enthaltenen Auditprotokoll-Dateien sind bereits mit enthalten.
3. Im Supabase SQL Editor `supabase/migration-booking-confirmation-documents.sql` ausführen. Die Migration setzt die vorhandenen Migrationen für Dokumentenablage, Buchungs-Mail-Outbox, fortlaufende Serien und `migration-multiday-calendar-entries.sql` voraus.
4. Den aktualisierten Projektstand deployen. Der bestehende Buchungs-Mailworkflow verwendet weiterhin die vorhandenen Supabase- und SMTP-Secrets; es werden keine neuen Secrets benötigt.

## Verwendung

- Im Buchungsformular zuerst eine Kontakt-E-Mail eintragen. Danach erscheinen aktive Dokumente aus der Dokumentenablage zur Auswahl.
- Für bereits ausgewählte, inzwischen archivierte Dokumente bleibt die Auswahl beim Bearbeiten sichtbar.
- Pro Buchung oder Serie sind höchstens fünf Dokumente mit zusammen maximal 5 MB erlaubt.
- Dokumente werden ausschließlich an die automatische Buchungsbestätigung angehängt. Änderungsmitteilungen, Absagen und Erinnerungen enthalten sie nicht.
- Die bestehende Erinnerungsauswahl „Keine“, „1 Tag“, „2 Tage“ oder „7 Tage vorher“ bleibt erhalten.
- Ein ausgewähltes Dokument kann erst gelöscht werden, nachdem es aus den zugehörigen Buchungen und Serien entfernt wurde. Archivieren bleibt möglich.

## Prüfung

Die Tests lokal mit `npm test` ausführen. Bei der Erstellung dieses Patches waren 80 JavaScript-Tests sowie 40 Python-Tests erfolgreich. Die SQL-Migration muss vor dem Produktiveinsatz noch in der eigenen Supabase-Umgebung ausgeführt werden.
