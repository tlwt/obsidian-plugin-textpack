# Checkliste: TextPack bei den Obsidian Community Plugins einreichen

Quellen: [Submit your plugin](https://docs.obsidian.md/Plugins/Releasing/Submit+your+plugin), [Plugin guidelines](https://docs.obsidian.md/Plugins/Releasing/Plugin+guidelines). Wie „Health“ und „Review“ im Verzeichnis berechnet werden, ist nicht veröffentlicht – die Punkte unten richten sich nach den offiziellen Richtlinien.

## Im Code erledigt

- [x] Alle Styles in `styles.css` (keine `<style>`-Elemente aus dem Code, keine Inline-Styles; dynamische Größen über CSS-Variablen per `setCssProps`)
  - Farbe im Dateiexplorer: `src/status.ts` setzt Klassen an den Einträgen und zieht sie per MutationObserver nach, wenn Obsidian die (virtualisierte) Liste neu zeichnet; die Farben stehen in `styles.css`
- [x] Kein `innerHTML`/`outerHTML`/`insertAdjacentHTML` mit Inhalten; DOM über `createEl`/`createDiv`/`setText`
- [x] Keine `console.log`-Ausgaben, nur Fehler
- [x] Einstellungen ohne Top-Level-Überschrift, Abschnitte über `setHeading()`, Sentence case
- [x] Oberfläche Englisch, Deutsch automatisch bei deutscher Obsidian-Sprache (`src/i18n/`)
- [x] Node/Electron nur hinter `Platform.isDesktopApp` (Exportieren, Mit Standard-App öffnen); läuft auf Mobil
- [x] Keine Standard-Tastenkürzel für Befehle
- [x] `manifest.json`: id `textpack` (frei, ohne „obsidian“), Name `TextPack` (frei), Beschreibung, `minAppVersion` 1.8.7 (wegen `getLanguage`), `isDesktopOnly: false`
- [x] `versions.json`, `version-bump.mjs`, `.npmrc` (Tags ohne „v“)
- [x] `LICENSE` (MIT), `README.md` (Englisch)
- [x] GitHub-Workflow `.github/workflows/release.yml`: baut bei jedem Tag und legt einen Release-Entwurf mit `main.js`, `manifest.json`, `styles.css` an
- [x] `package-lock.json` wird mit eingecheckt (für `npm ci` im Workflow)

## Bewusst so gelassen (bei Rückfragen begründen)

- Interne, nicht dokumentierte APIs, jeweils abgesichert:
  - `app.dragManager.draggable` – Dateien aus Obsidians Dateiexplorer ins Archiv ziehen
  - `vault.getConfig("readableLineLength")` – Breite wie im Editor
  - `setEphemeralState({ rename: "start" })` – Archiv per Klick auf den Titel umbenennen
- `vault.adapter.stat` – echte mtime auf der Platte für den Sync-Konfliktschutz (die `TFile.stat` kann veraltet sein)
- `vault.modify`/`modifyBinary` – Archive werden als Ganzes neu geschrieben (Binärdatei, `Vault.process` passt nicht)

## Noch zu tun (Till)

1. **Screenshots** für die README aufnehmen (Archiv-Ansicht, Bearbeiten, Suche, Dateiexplorer-Farben) und unter `docs/` ablegen, in der README verlinken
2. **GitHub-Repo** anlegen (z. B. `tlwt/textpack`, öffentlich) und pushen
3. Version festlegen (`npm version minor` o. ä.), Tag pushen → Workflow erzeugt den Release-Entwurf → prüfen und veröffentlichen
4. Auf [community.obsidian.md](https://community.obsidian.md) anmelden, GitHub-Konto verknüpfen, „Add your plugin“
5. Hinweise der automatischen Prüfung abarbeiten, neue Version veröffentlichen
6. Für eine gute Bewertung vermutlich wichtig (nicht offiziell belegt): Issues zeitnah beantworten, regelmäßige Updates, README aktuell halten
