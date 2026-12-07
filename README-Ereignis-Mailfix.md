# Ereignis-Mailfix: individuelle Nachricht getrennt versenden

## Verhalten

- Buchungsbestätigung, Änderungsmitteilung und Absage verwenden nur ihre jeweiligen Vorlagen; der gespeicherte individuelle Nachrichtentext wird nicht mehr darunter angehängt.
- Die Erinnerung vor dem Starttag verwendet eine eigene Standardmail mit Ereignisname und Zeitraum, nicht den individuellen Nachrichtentext.
- Bei einem aktiven Ereignis wird die individuelle Nachricht beim Anlegen und nach einer inhaltlichen Änderung am Nachrichtentext einmalig separat eingereiht. Änderungen an anderen Feldern lösen diesen Einzelversand nicht aus.
- Die Schaltfläche „Individuelle Nachricht an alle senden“ bleibt als manueller erneuter Versand verfügbar.
- Separat angelegte jährliche Erinnerungen mit eigenem Fälligkeitstag behalten ihren eigenen Nachrichtentext.

## Einspielen

Die Dateien aus dem Patch mit den angegebenen Repository-Pfaden übernehmen. Danach die aktualisierten Mailer-Skripte im Repository bereitstellen, damit die GitHub-Workflows sie verwenden. Eine Datenbankmigration ist nicht erforderlich.

Vor dem nächsten Workflow-Lauf gegebenenfalls bereits ausstehende Einträge vom Typ `individual` in der Versandwarteschlange prüfen; der Patch löscht keine vorhandenen Einträge.

## Prüfung

Syntax- und Regressionstests bestanden: 65 JavaScript- und 41 Python-Tests. Die Tests erzeugen keinen echten SMTP-Versand.
