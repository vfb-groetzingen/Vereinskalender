# Links für Mehrfachressourcen im Termin-Änderungsprotokoll

## Geänderte Datei
Nur `assets/js/app.js`. Es sind keine SQL- oder CSS-Änderungen erforderlich.

Buchungen mit einer Ressource behalten den bisherigen Link „Kalenderwoche öffnen“. Bei Buchungen mit mehreren Ressourcen wird für jede Ressource ein eigener, beschrifteter Link zur jeweiligen Kalenderwoche angezeigt. Gelöschte Buchungen verwenden weiterhin den letzten gespeicherten Stand; Einträge ohne gültiges Datum oder verfügbaren Kalender erhalten keinen Link.

## Anwenden
Im Projekt `assets/js/app.js` mit der enthaltenen Datei aktualisieren. Wenn die Datei bereits lokal geändert wurde, stattdessen den Unified Diff aus `patch/` auf diese Datei anwenden, damit andere Änderungen erhalten bleiben.
