# Checkliste: TextPack bei den Obsidian Community Plugins einreichen

Quellen: [Submit your plugin](https://docs.obsidian.md/Plugins/Releasing/Submit+your+plugin), [Plugin guidelines](https://docs.obsidian.md/Plugins/Releasing/Plugin+guidelines). Wie „Health“ und „Review“ im Verzeichnis berechnet werden, ist nicht veröffentlicht – die Punkte unten richten sich nach den offiziellen Richtlinien.

## Im Code erledigt

- [x] Alle Styles in `styles.css` (keine `<style>`-Elemente aus dem Code, keine Inline-Styles; dynamische Größen über CSS-Variablen per `setCssProps`)
  - Farbe im Dateiexplorer: `src/status.ts` setzt Klassen an den Einträgen und zieht sie per MutationObserver nach, wenn Obsidian die (virtualisierte) Liste neu zeichnet; die Farben stehen in `styles.css`
- [x] Kein `innerHTML`/`outerHTML`/`insertAdjacentHTML` mit Inhalten; DOM über `createEl`/`createDiv`/`setText`
- [x] Keine `console.log`-Ausgaben, nur Fehler
- [x] Einstellungen ohne Top-Level-Überschrift, Sentence case; deklarativ über `getSettingDefinitions()` (ab Obsidian 1.13), `display()` als Rückfall für ältere Versionen
- [x] Oberfläche Englisch, Deutsch automatisch bei deutscher Obsidian-Sprache (`src/i18n/`)
- [x] Node/Electron nur hinter `Platform.isDesktopApp` (Exportieren, Mit Standard-App öffnen); läuft auf Mobil
- [x] Keine Standard-Tastenkürzel für Befehle
- [x] `manifest.json`: id `textpack` (frei, ohne „obsidian“), Name `TextPack` (frei), Beschreibung, `minAppVersion` 1.8.7 (wegen `getLanguage`), `isDesktopOnly: false`
- [x] `versions.json`, `version-bump.mjs`, `.npmrc` (Tags ohne „v“)
- [x] `LICENSE` (MIT), `README.md` (Englisch)
- [x] GitHub-Workflow `.github/workflows/release.yml`: baut bei jedem Tag und testet, erzeugt Attestations und legt einen Release-Entwurf mit `main.js`, `manifest.json`, `styles.css` an
- [x] `package-lock.json` wird mit eingecheckt (für `npm ci` im Workflow)

## Bewusst so gelassen (bei Rückfragen begründen)

- Interne, nicht dokumentierte APIs, jeweils abgesichert:
  - `app.dragManager.draggable` – Dateien aus Obsidians Dateiexplorer ins Archiv ziehen
  - `vault.getConfig("readableLineLength")` – Breite wie im Editor
  - `setEphemeralState({ rename: "start" })` – Archiv per Klick auf den Titel umbenennen
- `vault.adapter.stat` – echte mtime auf der Platte für den Sync-Konfliktschutz (die `TFile.stat` kann veraltet sein)
- `vault.modify`/`modifyBinary` – Archive werden als Ganzes neu geschrieben (Binärdatei, `Vault.process` passt nicht)

## Erledigt

- [x] Screenshots unter `screenshots/` (aus dem Demo-Tresor mit erfundener Lissabon-Reise), in der README verlinkt
- [x] GitHub-Repo `tlwt/obsidian-plugin-textpack` (öffentlich), ein Commit ohne alten Verlauf
- [x] README: Hinweis auf Dateien außerhalb des Tresors (Export, Standard-App), keine Telemetrie/Werbung, Fremdcode (Developer policies)
- [x] Tag `1.7.2` gepusht → Workflow hat den Release-Entwurf mit `main.js`, `manifest.json`, `styles.css` angelegt

- [x] Release 1.7.2 veröffentlicht; Hinweise der automatischen Prüfung in 1.7.3 bearbeitet (kein `<script>`/`new Function` mehr im Build, CSS ohne `!important`, README zu Tresor-Zugriff und Zwischenablage, Befehls-ID `restore-archive`, Attestations und Release-Notizen im Workflow)
- [x] 1.7.4: deklarative Einstellungen für Obsidian 1.13+ (`getSettingDefinitions`), `display()` nur noch als Rückfall
- [x] 1.7.5: `refreshDomState()` hinter `requireApiVersion("1.13.0")` (Fehler „APIs newer than minAppVersion“)
- [x] 1.7.6: PDF-Textebene ohne „marked content“, `styles.css` ohne `display: contents`
- [x] Auf community.obsidian.md angemeldet und Plugin eingereicht; Prüfung zu 1.7.6 zeigt nur noch die beiden Empfehlungen unten
- [x] 1.7.7: Binärdateien und große Dateien werden nicht mehr als Text angezeigt (Klick auf eine Zip fror Obsidian ein), stattdessen Infokarte mit Knöpfen; nicht einzeln veröffentlicht
- [x] 1.7.8: „Index-Datei erstellen“ standardmäßig aus; veröffentlicht am 27.11.2026

## Releases

- Version in `manifest.json`, `package.json`, `versions.json` hochzählen, committen
- Annotierten Tag mit den Release-Notizen als Nachricht anlegen: `git tag -a 1.7.3 -m "…"` (ohne „v“), Tag pushen
- Workflow baut, testet, erzeugt Attestations und einen Release-Entwurf mit der Tag-Nachricht als Beschreibung → prüfen und veröffentlichen
- Kein `display: contents` in `styles.css`: die PDF-Textebene kommt ohne Hüllen-Elemente aus
- Bleibende Empfehlungen der Prüfung (keine Fehler, in der README begründet): „Vault Enumeration“ (Suche über alle Archive braucht die Liste der `.textpack`-Dateien) und „Clipboard Access“ („Text kopieren“, Einfügen im Editor)

## Noch zu tun (Till)

1. Aufnahme ins Verzeichnis abwarten; kommen neue Hinweise der Prüfung, abarbeiten und neue Version veröffentlichen (siehe „Releases“)
2. Für eine gute Bewertung vermutlich wichtig (nicht offiziell belegt): Issues zeitnah beantworten, regelmäßige Updates, README aktuell halten
