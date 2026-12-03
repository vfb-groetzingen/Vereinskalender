# Vereinskalender: Hilfe-Seite und redaktioneller Editor

Dieses Paket ergänzt eine öffentliche Hilfe-Seite unter `/hilfe` und einen Markdown-Editor für Administratoren. Die bestehenden Änderungen an Besucherseiten und Gesamtbelegungsplan sind in den aktualisierten JavaScript-Dateien der Paketbasis enthalten.

## Dateien übernehmen

Die Paketpfade entsprechen dem Repository. Dateien aus dem ZIP in das Repository entpacken und vorhandene gleichnamige Dateien ersetzen:

- `assets/js/app.js`
- `assets/js/admin-config.js`
- `assets/js/data.js`
- `assets/js/help-content.js`
- `assets/help/media/image1.jpg` bis `image6.jpg`
- `supabase/migration-site-help-content.sql`

## Datenbankmigration

Die Migration nach `migration-admin-configuration-communications.sql` ausführen. Sie ergänzt `public_site_content.help_markdown`, erteilt die nötigen spaltenbasierten Leserechte an `anon` und `authenticated` sowie das Update-Recht an `authenticated`. Die vorhandene RLS-Policy beschränkt Änderungen auf Administratoren. Außerdem wird „Hilfe bearbeiten“ einmalig zur gespeicherten Konfigurationsnavigation hinzugefügt, ohne andere Einträge zu überschreiben.

Die Migration ist wiederholbar. Der Standardinhalt bleibt im Frontend gebündelt; ein leerer Datenbankwert zeigt automatisch wieder das mitgelieferte Handbuch an.

## Nutzung

- Besucher öffnen „Hilfe“ im Hauptmenü oder direkt `/hilfe`.
- Administratoren öffnen „Administration“ → „Konfiguration“ → „Hilfe bearbeiten“.
- Der Editor unterstützt Markdown-Überschriften, Absätze, nummerierte und ungeordnete Listen, Tabellen, Links, Bilder sowie Fett- und Kursivschrift.
- HTML wird als Text ausgegeben und nicht ausgeführt. Links mit unsicheren Protokollen werden nicht aktiviert; eingebundene Bilder sind auf `assets/help/media/` begrenzt.
- Für die mitgelieferten Screenshots die bestehenden Dateinamen `image1.jpg` bis `image6.jpg` verwenden.

## Prüfung

- JavaScript-Syntaxprüfung für `app.js`, `admin-config.js`, `data.js` und `help-content.js` bestanden.
- Renderer-Prüfung mit allen sechs Screenshots, Tabellen, Überschriften und Listen bestanden.
- Injektionstests für rohes HTML, `javascript:`-Links und externe Markdown-Bilder bestanden.
- Die vorhandenen 55 Node-Tests liefen erfolgreich.
