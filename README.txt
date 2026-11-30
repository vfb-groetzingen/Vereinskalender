Vereinskalender - mobile Eingabeoptimierung

Enthaltene Datei:
  assets/css/mobile-input-optimization.css

Einbau:
1. Die CSS-Datei nach assets/css/mobile-input-optimization.css im Repository kopieren.
2. In der Datei index.html direkt nach dem bestehenden Stylesheet-Link fuer
   assets/css/style.css diese Zeile ergaenzen:
   <link rel="stylesheet" href="assets/css/mobile-input-optimization.css">
3. Beide Aenderungen committen und auf main veroeffentlichen.

Wirkung:
- Buchungs- und Ereignisdialoge werden auf kleinen Bildschirmen zu einer
  gut erreichbaren unteren Eingabeflaeche.
- Speichern/Abbrechen bleiben beim Scrollen erreichbar.
- Datums- und Zeitfelder, Auswahlfelder, Checkboxen und Schaltflaechen erhalten
  groessere Touch-Flaechen; native Datum-/Zeitwaehler bleiben erhalten.
- Die Anpassungen greifen nur bis 640 px Bildschirmbreite; Desktop bleibt gleich.
- Es sind keine Datenbank- oder Supabase-Aenderungen erforderlich.

Die Dateien sind ein Patchpaket und wurden nicht direkt in GitHub eingespielt.
