# Mobile Ansichten: Belegungsplan und Ereignisse/Erinnerungen

## Was geändert wird

Die mobile Bedienung orientiert sich am vorhandenen Gesamtplan, ohne den separaten Belegungsplan durch diesen zu ersetzen:

- **Belegungsplan:** kompakter Kopf; „+“ zum Anlegen für Berechtigte, „Rubriken“ zum Öffnen der Ressourcen- und Kategorienfilter und „…“ für weitere Aktionen. Die Filterauswahl bleibt beim Navigieren erhalten. Tag, Woche und Monat, Datumswahl, Druck, Export, Import und rollenabhängige Aktionen bleiben bestehen.
- **Ereignisse/Erinnerungen:** Ein „+“ öffnet auf dem Handy die beiden vorhandenen Aktionen „Erinnerung anlegen“ und „Ereignis anlegen“. Kalendernavigation, Auswahl von Tag/Woche/Monat, Ereignisliste und Fehlerprotokoll bleiben bestehen.
- Das Wochenraster des Belegungsplans sowie Wochen- und Monatsraster für Ereignisse erhalten auf schmalen Bildschirmen eine lesbare Mindestbreite. Sie werden bei Bedarf **innerhalb des jeweiligen Kalenders seitlich gewischt**. Die Tagesansicht der Ereignisse benötigt diese Mindestbreite nicht. Hinweise machen auf das seitliche Wischen aufmerksam.
- Desktopansichten und die vorhandene iPhone-Termineingabe-Anpassung bleiben grundsätzlich erhalten. Es gibt keine Änderung an Datenbank, Mailversand oder Zugriffsrechten.

## Ausgangsstand und Einbau

Die drei geänderten Dateien basieren auf dem öffentlich geprüften Repository-Stand mit diesen Git-Blob-Hashes:

- `assets/js/app.js`: `6f7a717e3c9be2808d2d1224dbe0d1a2f4b2f292`
- `assets/js/annual-events.js`: `c848737e2bdc0bcf575f3a1f86ebbe0ad7f63d61`
- `assets/css/style.css`: `82e07b0b819553ef4c26f559e621ce4e06a16962`

Die bereits veröffentlichte `assets/css/mobile-input-optimization.css` wurde bei den Kaskadentests berücksichtigt und bleibt unverändert. Sie enthält auch die vorherige iPhone-Termineingabe-Anpassung. Zwischenzeitliche Änderungen am Repository vor dem Einspielen vergleichen und gegebenenfalls zusammenführen.

Im vollständigen Repository auf einem neuen Branch die Patchdatei anwenden:

```bash
git apply --check /PFAD/ZUM/PAKET/mobile-plaene.patch
git apply /PFAD/ZUM/PAKET/mobile-plaene.patch
```

Schlägt die Prüfung fehl, nicht erzwingen. Alternativ die drei vollständigen Dateien aus dem Paket unter ihren jeweiligen Pfaden übernehmen, aber nur nach Vergleich mit dem aktuellen Stand. Nicht beide Varianten gleichzeitig anwenden. Anschließend die Änderungen prüfen, nach eurer Freigabe veröffentlichen und die Seite auf dem Mobilgerät neu laden. Falls die alte Ansicht erscheint, Browsercache berücksichtigen.

## Tests

Lokal bestanden Syntaxprüfungen, zehn Node-Tests und fünf CSS-Kaskadentests. Die neuen Tests sind im Paket enthalten. Der CSS-Test setzt `tinycss2` und `cssselect2` sowie den bestehenden Repository-Test `tests/test_annual_mobile_cascade.py` voraus. Im vollständigen Repository:

```bash
node --test tests/mobile-plan-actions.test.mjs tests/annual-mobile.test.mjs
python3 tests/test_mobile_plan_cascade.py
python3 tests/test_annual_mobile_cascade.py
```

Diese Tests simulieren Interaktionen beziehungsweise berechnen CSS-Kaskaden; sie sind **kein tatsächlicher Browser- oder iPhone-Test**. Die Seite wurde nicht live geändert.

## Prüfung auf dem iPhone nach Einbau

1. Belegungsplan in Tag, Woche und Monat öffnen. Datum, Vor/Zurück und „Heute“ prüfen. Im Wochenraster zur Seite wischen und einen vorhandenen Eintrag öffnen.
2. „Rubriken“ öffnen, eine Ressource oder Kategorie filtern und die Ansicht wechseln: Die Filterauswahl und der geöffnete Filterbereich sollen erhalten bleiben. Danach die ursprüngliche Auswahl wiederherstellen.
3. „…“ öffnen und prüfen, dass Gesamtplan, Export und Druck sowie berechtigte Aktionen erreichbar sind. Als berechtigter Nutzer „+“ öffnen und **abbrechen**, ohne einen produktiven Termin anzulegen.
4. Ereignisse öffnen: „+“ und beide Anlegeaktionen prüfen, jeweils ohne zu speichern. Tag, Woche, Monat, Datumswahl, seitliches Wischen und Bearbeiten eines bestehenden Ereignisses testen, ohne Änderungen zu speichern. Liste und Fehlerprotokoll müssen erreichbar bleiben.
5. Hoch- und Querformat, einen schmalen Bildschirm und nach Möglichkeit auch Desktop kontrollieren. Bei Auffälligkeiten Screenshot und iOS-/Browser-Version dokumentieren; keine vertraulichen Daten aufnehmen.
