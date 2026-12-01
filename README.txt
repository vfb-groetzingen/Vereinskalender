Vereinskalender - weitere Handy-Optimierungen

Inhalt:
- assets/css/mobile-input-optimization.css
- assets/js/app.js.patch

Uebernahme:
1. Die CSS-Datei nach assets/css/mobile-input-optimization.css kopieren und die
   bisherige mobile CSS-Datei damit ersetzen.
2. Den App-Patch aus dem Repository-Hauptverzeichnis anwenden:
   git apply assets/js/app.js.patch
3. Die aktuelle index.html muss diesen Link enthalten:
   <link rel="stylesheet" href="assets/css/mobile-input-optimization.css">
   Ist er nicht vorhanden, direkt nach style.css einfuegen.
4. Aenderungen committen und auf main veroeffentlichen.

Was sich aendert:
- Navigation bricht auf Handys in gut antippbare Zeilen um.
- Raumkalender und Belegungsplan starten auf Handys in der Tagesansicht.
- Raumkalender, Belegungsplan und Gesamtbelegungsplan zeigen auf Handys eine
  nach Tagen gruppierte Terminliste statt breiter Raster; Termine bleiben
  anklickbar und oeffnen dieselben Details wie bisher.
- Die Ereignisverwaltung zeigt auf Handys die vorhandene Ereignisliste statt
  des engen Sieben-Spalten-Kalenders.
- Desktop-Raster und Desktop-Standardansichten bleiben unveraendert.

Der JavaScript-Patch wurde gegen die im Gespraech vorhandene vollstaendige
Projektversion erstellt. Falls assets/js/app.js seitdem staerker geaendert wurde,
Patch zuerst mit git apply --check pruefen und nicht durch eine alte app.js
ersetzen.
