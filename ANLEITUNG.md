# Ereignis-Mails: Installation und Umgang mit unklarem Versandstatus

## Umfang und Voraussetzungen

Das Paket ändert nur den Ereignis-Mailer und seine Tests. Es installiert sich nicht selbst und ändert weder GitHub noch Supabase. Der Ausgangsstand des Mailers entspricht Git-Blob `9b31bb6189201256ef1ce65b7c7a349025219163`, der Ausgangsstand des angepassten Tests dem Blob `0ef9d2351522ade784226ae71ec4c2dabba5099f`. Andere Projektdateien im lokalen Test stammten aus einem älteren Projektpaket. Vor Übernahme aktuellen Repository-Stand prüfen; bei Abweichungen Änderungen prüfen statt Dateien blind zu überschreiben.

Vorausgesetzt sind insbesondere die im aktuellen Projekt bereits verwendeten Migrationen für Testmail-Aufträge, Ereignis-Kontext und `delivery_kind` einschließlich `last_notified_at`. Dieses Paket enthält keine Migration. Geheimnisse bleiben ausschließlich in den bereits konfigurierten GitHub-Secrets.

## Installation

1. Einen separaten Branch vom aktuellen Repository-Stand erstellen. Dieses Paket entpacken; dessen Repository-Pfade sind `scripts/` und `tests/`. Optional die beigefügte Patchdatei nutzen. Im Repository zunächst ausführen:

   ```bash
   git apply --check /PFAD/ZUM/PAKET/mailfix.patch
   ```

   Falls die Prüfung fehlschlägt, Abweichungen manuell vergleichen und nicht erzwingen. Falls sie gelingt, den Patch mit `git apply /PFAD/ZUM/PAKET/mailfix.patch` anwenden. Alternativ die drei Dateien nach Prüfung ihrer Ausgangsversionen entsprechend ihren Verzeichnissen übernehmen; nicht beides tun.
2. Im vollständigen Repository `python3 -m unittest discover -s tests` ausführen. Die Tests verwenden Mocks und keine produktiven Zugänge. Den Pull Request überprüfen und nach den üblichen Freigaben zusammenführen.
3. In einer autorisierten Testumgebung eine Testmail sowie die Admin-Benachrichtigung prüfen. Danach die nächsten GitHub-Actions-Läufe und Supabase-/SMTP-Protokolle kontrollieren. Ein grüner Lauf allein beweist weder SMTP-Annahme noch Zustellung einer bestimmten Nachricht.

Der lokale Funktionstest umfasste 63 Python-Tests auf Basis des beschriebenen gemischten Projektstands; ein echter SMTP-/Supabase-Ende-zu-Ende-Test wurde nicht durchgeführt.

## Neues Verhalten

- Nur sichere Supabase-GET-Anfragen werden bei bestimmten temporären HTTP- oder Netzwerkfehlern bis zu zweimal wiederholt. Ein gültiges `Retry-After` oder numerisches JSON-`retry_after` wird eingehalten; über 180 Sekunden erfolgt im selben Lauf kein weiterer Versuch. POST, PATCH und die zustandsändernde Testmail-Claim-RPC werden nicht automatisch wiederholt.
- Bei einer ausdrücklichen SMTP-Ablehnung oder bei nachweislichem Fehler vor dem Sendeversuch kann der Eintrag `failed` werden. Bei unklarer SMTP-Antwort bleibt `sending` bestehen. Ist die SMTP-Annahme bekannt, aber die Speicherung von `sent` ungewiss, wird nicht nachträglich `failed` geschrieben: Der tatsächliche Status kann bereits `sent` oder noch `sending` sein.
- Ein ungeklärter Fall stoppt den aktuellen Stapel, damit nicht weitere Empfänger oder Testaufträge auf einer möglicherweise defekten Verbindung beansprucht werden. Eine Admin-Warnung wird über eine neue SMTP-Verbindung versucht. Sie kann selbst scheitern; deshalb auch Actions-Logs und wartende Einträge überwachen.
- `sending` wird nach 15 Minuten **nicht** mehr automatisch freigegeben. Alte Einträge werden beim nächsten jeweiligen Lauf gesucht und nach Möglichkeit gemeldet. Bei erfolgreicher Speicherung des Warnzeitpunkts werden Wiederholungswarnungen je Eintrag ungefähr eine Stunde gedrosselt; bei Fehlern beim Versand oder Speichern können sie ausbleiben oder häufiger auftreten. Warnungen sind keine Zustellgarantie.
- Vorteil: kein automatischer erneuter Versand allein wegen Zeitablauf oder unklarer Antwort. Nachteil: Nachrichten können bis zur manuellen Klärung blockiert bleiben. Erinnerungen werden regulär nur am berechneten Fälligkeitstag berücksichtigt; die Freigabe garantiert keinen automatischen Nachversand an späteren Tagen.
- Der Schutz setzt voraus, dass für reguläre Ereignis-Mails nicht mehrere unabhängige Instanzen gleichzeitig dieselben Einträge bearbeiten. Die bisherige reguläre Versandreservierung ist kein atomarer Claim. Keine zusätzlichen parallelen manuellen Skriptläufe starten. Ein absoluter Ausschluss von Dubletten durch externe Systeme oder bereits erfolgte frühere Versuche wird nicht garantiert.

## Blockierten Eintrag sicher bearbeiten

Nur berechtigte Administratoren; vorher aktuellen Datenbankstand sichern. Bei Änderungen zuerst **beide** relevanten Actions-Workflows und alle anderen Instanzen des Mailers pausieren und laufende Jobs vollständig beenden. Ohne diese Sperre kann parallel ein neuer Versuch starten oder eine Prüfung veralten.

1. In `annual_email_test_requests` bzw. `annual_email_deliveries` den konkreten Datensatz anhand seiner ID, Empfängeradresse, des Ereignisses, Jahres und gegebenenfalls `delivery_kind` eindeutig identifizieren. Status und Zeitstempel lesen. Achtung: Eine verlorene Schreibantwort kann bedeuten, dass der Status bereits `sent` ist; dann keine Freigabe vornehmen.
2. Die SMTP-Serverprotokolle zum betreffenden Empfänger und Zeitpunkt untersuchen. Nicht allein aus fehlender Warnung oder fehlendem `sent` auf Nichtversand schließen. Falls SMTP-Annahme nicht eindeutig feststellbar ist, `sending` unverändert lassen und eskalieren. SMTP-Annahme ist nicht gleich endgültige Zustellung.
3. **Annahme bestätigt:** nur den eindeutig identifizierten `sending`-Datensatz auf `sent` setzen. Bei Testaufträgen `processed_at` auf den Zeitpunkt der manuellen Klärung setzen; bei regulären Einträgen `sent_at` nur mit einem tatsächlich belegten Annahmezeitpunkt befüllen, sonst unverändert lassen. Die Entscheidung und Belege separat dokumentieren. Keinen neuen Testauftrag für eine bereits angenommene Mail anlegen, sofern nicht bewusst eine zusätzliche Testmail gewünscht ist.
4. **Nachweislich nicht angenommen und erneuter Versuch ausdrücklich gewünscht:** Nur diesen `sending`-Datensatz auf `failed` setzen und die manuelle Entscheidung im Feld `error` dokumentieren. Bei Testmails gibt `failed` den Unique-Index für einen neuen Auftrag frei; anschließend bei Bedarf über die Anwendung einen neuen Testauftrag erstellen. Bei regulären Mails kann `failed` im nächsten Lauf am Fälligkeitstag automatisch erneut versendet werden. Vor Aktivierung der Workflows Zeitpunkt, Empfänger und Inhalt nochmals kontrollieren; nach Ablauf des Fälligkeitstags erfolgt kein automatischer Nachholversand.
5. Änderungen und die Zahl der betroffenen Datensätze prüfen; nur bei genau einem erwarteten Treffer fortfahren. Danach Workflows wieder aktivieren und den nächsten Lauf sowie SMTP-Protokoll beobachten.

Die folgenden Beispiele sind bewusst auf eine eindeutige ID und den bisherigen Status begrenzt. Platzhalter im SQL-Editor durch den geprüften tatsächlichen Wert ersetzen; nicht unverändert ausführen. Zuerst jeweils die passende `SELECT`-Abfrage ausführen. Die `UPDATE`-Anweisungen nur nach obiger Prüfung und bei pausierten Jobs verwenden; `RETURNING` muss genau eine Zeile liefern. Falls nicht: anhalten und untersuchen. Einzelne Befehle je nach Ergebnis auswählen, nicht beide Varianten ausführen.

### Regulärer Versand

```sql
SELECT id, event_id, event_title, event_date, occurrence_year, recipient,
       delivery_kind, status, sent_at, updated_at, error
FROM public.annual_email_deliveries
WHERE id = 12345;

-- Nur bei belegter SMTP-Annahme. sent_at bleibt unverändert;
-- einen belegten Annahmezeitpunkt ggf. gesondert eintragen.
UPDATE public.annual_email_deliveries
SET status = 'sent', updated_at = now(), error = 'Manuell geklärt: SMTP-Annahme bestätigt'
WHERE id = 12345 AND status = 'sending'
RETURNING id, status, sent_at;

-- Alternative: nur bei belegter Nichtannahme UND gewolltem erneuten Versuch.
UPDATE public.annual_email_deliveries
SET status = 'failed', updated_at = now(), error = 'Manuell geklärt: SMTP hat nicht angenommen'
WHERE id = 12345 AND status = 'sending'
RETURNING id, status;
```

### Testmail

```sql
SELECT id, event_id, event_title, recipient, status, requested_at,
       processed_at, updated_at, error
FROM public.annual_email_test_requests
WHERE id = '00000000-0000-0000-0000-000000000000'::uuid;

-- Nur bei belegter SMTP-Annahme; processed_at ist der Klärzeitpunkt.
UPDATE public.annual_email_test_requests
SET status = 'sent', processed_at = now(), updated_at = now(),
    error = 'Manuell geklärt: SMTP-Annahme bestätigt'
WHERE id = '00000000-0000-0000-0000-000000000000'::uuid AND status = 'sending'
RETURNING id, status;

-- Alternative: nur bei belegter Nichtannahme UND gewollter Freigabe.
UPDATE public.annual_email_test_requests
SET status = 'failed', processed_at = now(), updated_at = now(),
    error = 'Manuell geklärt: SMTP hat nicht angenommen'
WHERE id = '00000000-0000-0000-0000-000000000000'::uuid AND status = 'sending'
RETURNING id, status;
```
