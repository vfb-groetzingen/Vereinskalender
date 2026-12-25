# Ereignisse: Wiederholung standardmäßig einmalig

Bei einem neu angelegten Ereignis ist „Einmalig“ vorausgewählt. „Jährliche Wiederholung“ kann weiterhin manuell ausgewählt werden. Bestehende Ereignisse behalten ihre gespeicherte Einstellung; separate jährliche Erinnerungen bleiben unverändert jährlich. Ohne zuvor ausgewähltes Kalenderdatum wird das heutige Datum vorbelegt; bei Auswahl eines Kalendertages wird dieser Tag einschließlich des Jahres übernommen. Der Hinweistext zur Standardeinstellung wurde angepasst.

## Einbau

Die Änderung basiert auf `assets/js/annual-events.js` mit Git-Blob `31f36663fd7ef46780dd9a3db83c497f5d8dad45`. Im aktuellen Repository auf einem Branch prüfen und anwenden:

```bash
git apply --check /PFAD/ZUM/PAKET/ereignis-einmalig.patch
git apply /PFAD/ZUM/PAKET/ereignis-einmalig.patch
node --test tests/annual-event-default.test.mjs
```

Falls die Prüfung fehlschlägt, Abweichungen manuell vergleichen und nicht erzwingen. Alternativ die enthaltene vollständige Datei `assets/js/annual-events.js` nach Vergleich mit dem aktuellen Stand übernehmen. Nicht beide Varianten gleichzeitig anwenden. Keine Datenbankmigration nötig. Nach Veröffentlichung die Seite gegebenenfalls neu laden.

## Prüfung

Lokal bestanden 15 automatisierte Node-Tests einschließlich bestehender Tests für Ereigniskalender und mobile Planaktionen. Ein echter Browser- und Live-Test wurde nicht durchgeführt. Nach Einbau ohne Speichern prüfen: „Ereignis anlegen“ öffnet „Einmalig“, ein gewählter Kalendertag bleibt vorbelegt, „Jährliche Wiederholung“ lässt sich auswählen und ein bestehendes jährliches Ereignis zeigt weiterhin seine gespeicherte Einstellung. Den separaten Dialog „Erinnerung anlegen“ ebenfalls auf unverändertes Verhalten prüfen.
