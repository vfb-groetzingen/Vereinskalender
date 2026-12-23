# iPhone: Mehr Platz bei der Termineingabe

## Änderung

Die Ansicht zum Anlegen und Bearbeiten von Terminen nutzt auf schmalen Bildschirmen den sichtbaren Browserbereich. Der Kopf wird kompakter; Abbrechen und Speichern scrollen mit dem Formular, statt dauerhaft Platz zu belegen. Falls verfügbar, wird die `VisualViewport`-Schnittstelle berücksichtigt, damit der Dialog auf Änderungen des sichtbaren Bereichs beim Ein- und Ausblenden der Tastatur reagieren kann. Das aktuell fokussierte Eingabefeld wird bei Bedarf innerhalb des Formulars sichtbar gemacht.

Die Änderung betrifft die Terminmaske, nicht andere Dialoge. Sie ändert keine Buchungs-, Mail- oder Datenbanklogik. Einen tatsächlich nutzbaren Tastaturbereich bestimmt iOS; Browser- und Tastaturleisten selbst lassen sich nicht entfernen.

## Ausgangsstand und Einbau

Der Patch wurde auf Basis folgender zum Erstellungszeitpunkt öffentlich verfügbaren GitHub-Dateien erstellt:

- `assets/js/app.js`: Git-Blob `bc8ac94919d2f2ac28495d7d35b27967449eedaa`
- `assets/css/mobile-input-optimization.css`: Git-Blob `d6f8c7cb6e18125ed23769f44d6f35d07f059ac3`

Vor dem Einspielen den aktuellen Repository-Stand vergleichen. Bei Abweichungen nicht blind überschreiben, sondern Änderungen zusammenführen. Im vollständigen Repository auf einem neuen Branch:

```bash
git apply --check /PFAD/ZUM/PAKET/iphone-termineingabe.patch
git apply /PFAD/ZUM/PAKET/iphone-termineingabe.patch
node --test tests/booking-viewport.test.mjs
```

Die vollständigen Dateien sind alternativ unter ihren ursprünglichen Pfaden enthalten. Patch und vollständige Dateien nicht doppelt anwenden. **Wichtig:** `app.js`, die CSS-Datei und die neue Datei `assets/js/booking-viewport.js` zusammen veröffentlichen. Ohne die neue JavaScript-Datei kann das Laden der Anwendung fehlschlagen. Keine Datenbankmigration nötig. Nach dem Deployment gegebenenfalls Seite neu laden bzw. Browsercache berücksichtigen.

## Prüfung auf dem iPhone

Die fünf automatisierten Tests simulieren Viewport-Änderungen und prüfen Listener-Bereinigung und Rückfallverhalten. JavaScript-Syntax und CSS wurden geprüft. Ein echter iPhone-/Safari-Test und eine Live-Veröffentlichung wurden nicht durchgeführt.

Nach Einbau auf einem geeigneten iPhone in Safari prüfen:

1. „Neuer Termin“ öffnen. Kopfzeile und Schließen-Schaltfläche müssen sichtbar und bedienbar sein.
2. Titel antippen: Tastatur öffnen, Text eingeben und prüfen, dass das Eingabefeld sichtbar bleibt. Zu weiteren Feldern scrollen und insbesondere Notiz sowie Kontakt-E-Mail antippen.
3. Tastatur ausblenden und wieder öffnen. Prüfen, dass der gesamte Formularinhalt sowie „Abbrechen“ und „Termin anlegen“ durch Scrollen erreichbar sind und keine Eingaben verschwinden.
4. Bearbeiten eines vorhandenen Termins, Abbrechen und erneutes Öffnen prüfen. Ohne Freigabe keinen produktiven Termin speichern oder verändern.
5. Zusätzlich ein schmales iPhone und falls verfügbar Android und Desktop prüfen. Bei Problemen Screenshot, iOS-Version, Browser und genaue Schritte dokumentieren; keine vertraulichen Inhalte aufnehmen.

Die Darstellung bei iOS-Tastaturen und Browserleisten kann je nach iOS-Version variieren. Die Lösung vor produktiver Nutzung auf einem echten Gerät verifizieren.
