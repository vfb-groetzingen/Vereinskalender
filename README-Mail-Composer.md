# Mail-Composer installieren

Dieses kumulative Patch-Paket enthält den vorherigen Buchungsbestätigungs-/Audit-Patch und ergänzt den geschützten Mail-Composer inklusive personalisiertem Serienbrief.

## Installation

1. ZIP-Datei im Stammverzeichnis des Vereinskalender-Projekts entpacken und vorhandene Dateien überschreiben. Die darin enthaltenen vorherigen Buchungsbestätigungs- und Audit-Änderungen sind Teil dieses kumulativen Pakets.
2. In Supabase zuerst die bestehenden Projektmigrationen anwenden, insbesondere `migration-admin-configuration-communications.sql`, die Ereignis-Mail-Migrationen und `migration-continuous-booking-series.sql`. Danach `migration-booking-confirmation-documents.sql` und zuletzt `migration-mail-composer.sql` im SQL Editor ausführen. Die letzte Migration prüft zentrale Abhängigkeiten vor dem Ändern der Datenbank. Falls die frühere Composer-Migration bereits angewendet wurde, die aktualisierte Migration erneut ausführen; sie ergänzt die Serienbrief-Tabellen und Spalten.
3. Änderungen committen und deployen. Der bestehende Workflow `booking-notifications.yml` führt den Composer-Versand alle fünf Minuten aus. Er verwendet dieselben GitHub Secrets wie der bestehende SMTP-Versand: `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`, `STRATO_SMTP_USER` und `STRATO_SMTP_PASSWORD`. Es sind keine zusätzlichen Secrets erforderlich. `STRATO_SMTP_USER` muss dem authentifizierten Absender `vfb-app@vfb-groetzingen.de` entsprechen.
4. Workflow einmal über GitHub Actions manuell starten oder auf den nächsten Zeitplanlauf warten. Danach steht der Menüpunkt **E-Mail** angemeldeten Bearbeitern und Administratoren zur Verfügung.

## Verhalten und Grenzen

- Versand über das vorhandene SMTP-Konto; Antwortprofil aus der Mailkonfiguration.
- Globale Signatur wird im bearbeitbaren Nachrichtentext vorausgefüllt.
- Empfängerfelder An, CC und BCC akzeptieren Einzeladressen sowie Komma-/Semikolonlisten. BCC wird nicht als sichtbarer Nachrichtenheader versendet.
- Der Schalter **Serienbrief aktivieren** importiert eine CSV-Datei mit den Spalten `Anrede`, `Vorname`, `Nachname` und `E-Mail-Adresse` (alternativ eine Spalte `Name`). Unterstützt werden Semikolon- und Komma-CSV. Die Datei darf höchstens 1 MB und die Liste höchstens 100 Empfänger enthalten.
- Vor dem Einreihen wird eine Vorschau für den ersten Eintrag angezeigt. Verfügbare Platzhalter im Betreff und Nachrichtentext: `{{Anrede}}`, `{{Vorname}}`, `{{Nachname}}` und `{{Name}}`. Jede Person erhält eine eigene E-Mail; Empfänger werden nicht miteinander offengelegt. Der Workflow verarbeitet höchstens 20 Einzelmails pro Lauf (planmäßig alle fünf Minuten).
- Eine Beispieldatei liegt unter `assets/templates/serienbrief-empfaenger-beispiel.csv`.
- Anhänge aus der gemeinsamen Dokumentenablage oder manuelle Uploads werden jeweils jeder Serienbrief-Mail beigefügt. Unterstützt werden PDF, JPG, PNG und WebP; insgesamt höchstens fünf Dateien und 5 MB je Nachricht.
- Versandverlauf ist nur für den Ersteller und Administratoren einsehbar. Manuelle Dateien liegen privat und werden nach Versand oder Ablauf bereinigt; der Nachrichtenverlauf wird nach einem Jahr gelöscht.

## Tests

Im Projektstamm `npm test` ausführen. Zusätzlich sind `node --check` für geänderte JavaScript-Dateien und `python3 -m py_compile scripts/send_mail_composer.py` geeignet.
