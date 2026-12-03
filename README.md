# Besucherseiten / Gesamtbelegungsplan

## Vollständige Dateien
- `assets/js/admin-config.js`
- `assets/js/data.js`
- `assets/js/app.js`
- `supabase/migration-visitor-site-combined-plan-texts.sql`

Die JavaScript-Dateien basieren auf den vom Nutzer bereitgestellten aktuellen Dateien. Im Administrationsbereich „Besucherseiten“ sind die Texte jetzt in vier Abschnitte gegliedert. Für den Gesamtbelegungsplan sind Überschrift und Einführung konfigurierbar; auf der öffentlichen Seite werden sie mit sicheren Standardwerten ausgegeben.

## Manuell in GitHub
Die drei JavaScript-Dateien jeweils am gleichen Repository-Pfad durch die gleichnamige Datei aus diesem Paket ersetzen. Die SQL-Datei im Repository unter `supabase/migration-visitor-site-combined-plan-texts.sql` hinzufügen.

## Manuell in Supabase
Den Inhalt von `supabase/migration-visitor-site-combined-plan-texts.sql` im Supabase SQL Editor ausführen. Die Migration fügt nur die zwei Textspalten hinzu und vergibt dafür dieselben spaltenbezogenen Rechte wie für die vorhandenen Besucherseiten-Texte. Sie verändert keine RLS-Policies und erweitert keine Rollen.
