# Obsidian TextPack Plugin

Packt Markdown-Dateien und Ordner aus Obsidian in durchsuchbare `.textpack`-Archive (Zip im TextBundle-Format). Archive lassen sich in einer eigenen Ansicht lesen, durchsuchen, bearbeiten und wiederherstellen. Läuft auf Desktop und Mobil.

Aktuelle Version: siehe `manifest.json` (bei jedem Deploy in `manifest.json` **und** `package.json` hochzählen).

## Build, Test & Deploy

```bash
# Build (inkl. Typprüfung mit tsc)
npm run build

# Tests und Lint
npm test              # Tests ausführen
npx eslint src        # Obsidians offizielle Regeln (eslint-plugin-obsidianmd), wie bei der Plugin-Prüfung
npm run test:watch    # Watch-Mode
npm run test:coverage # Mit Coverage-Report

# Installieren in einen Tresor
cp main.js manifest.json styles.css "<Tresor>/.obsidian/plugins/textpack/"
```

- Nach Deploy: Obsidian neu starten (`Cmd+Q`, dann öffnen)
- Persönliche Angaben (eigener Tresor, Deploy-Regeln, Testdaten) stehen in `CLAUDE.local.md` (nicht im Repo)
- **`styles.css` enthält alle Styles und muss mit deployt werden** (kein CSS mehr im Code, Plugin-Richtlinien)
- Veröffentlichung: siehe `RELEASE-CHECKLIST.md` (GitHub-Repo, Release-Workflow `.github/workflows/release.yml`, `npm version …` aktualisiert `manifest.json` + `versions.json`, Tags ohne „v“)

## Projektstruktur

```
src/
├── main.ts           # Plugin-Einstiegspunkt, Commands, Protocol-Handler, Bulk-Operations, refreshIndexFile
├── archiver.ts       # Zip-Erstellung/Restore mit JSZip, Pfadkorrektur
├── indexer.ts        # .textpack.index.md erzeugen/aktualisieren
├── viewer.ts         # TextPackView (EditableFileView): Lesen, Bearbeiten, Dateien/Ordner verwalten, Vor/Zurück, Menüs
├── editor.ts         # CodeMirror-6-Markdown-Editor für Dateien im Archiv
├── search-modal.ts   # Archiv-Suche Modal (Omnisearch-Style)
├── confirm-modal.ts  # Bestätigungs-Dialog (ConfirmModal.ask → Promise<boolean>)
├── move-modal.ts     # „Verschieben nach …“: Zielordner im Archiv wählen
├── prompt-modal.ts   # Eingabe-Dialog (PromptModal.ask → Promise<string|null>)
├── info-modal.ts     # „Archiv-Infos“: Übersicht und info.json (nur lesen)
├── vault-folder-modal.ts # Zielordner im Tresor wählen („In den Tresor kopieren“)
├── bundle.ts         # Umwandeln .textpack ↔ .textbundle (BundleConverter)
├── status.ts         # Farbe des „TEXTPACK“-Schilds im Dateiexplorer (Standardformat ja/nein)
├── pdf.ts            # PDF über Obsidians eingebautes PDF.js (loadPdfJs): öffnen, Text auslesen, Seite mit Textebene rendern
├── i18n/             # Oberflächentexte: index.ts (t(), locale()), plugin.ts, viewer.ts, modals.ts – Englisch als Basis, Deutsch bei deutscher Obsidian-Sprache (getLanguage)
├── utils.ts          # Reine Hilfsfunktionen (Suche, Links, Restore, TextBundle-Umwandlung, Ordner, Anhänge, Konflikte, Index) – getestet
├── settings.ts       # Plugin-Einstellungen
└── types.ts          # TypeScript Interfaces

screenshots/           # Bilder für die README (Demo-Tresor)
shims/                 # Ersatz für JSZips Polyfills setimmediate/lie (siehe Plugin-Prüfung)

tests/
├── archive.test.ts   # Tests für das Archivformat (Fixture)
├── utils.test.ts     # Tests für src/utils.ts
├── bundle.test.ts    # Test für BundleConverter.standardizeTextpack (Fixture)
├── fixtures/
│   └── Test.textpack # Test-Archiv mit Beispieldaten
└── mocks/
    └── obsidian.ts   # Mock für Obsidian API
```

## Features

### Archivieren & Wiederherstellen
- **Ordner/Dateien archivieren**: Rechtsklick → „Archive to .textpack“ bzw. „Archive folder to .textpack“
- **Pfadkorrektur**: Interne Links (`![[...]]`, `[[...]]`) werden beim Archivieren von Ordnern auf Archiv-interne Pfade angepasst
- **Ordnerstruktur**: Ordner-Archive werden in der Voreinstellung gleich ins Standardformat gebracht (`standardizeNewArchives`), sonst bleibt ihre Struktur erhalten; Einzeldateien werden zu `text.md` + `assets/`
- **Anhänge**: Bei Einzeldateien werden eingebettete Dateien nach `assets/` kopiert (die Originale bleiben im Tresor)
- **Index-Dateien**: Optional `.textpack.index.md` für Obsidian-Suche und Omnisearch (siehe unten)
- **Wiederherstellen** („Restore archive“, Befehl oder Menü):
  - fragt vor dem Überschreiben vorhandener Dateien
  - `info.json` und `_search_index.json` werden nicht ausgepackt
  - Links ins Archiv zeigen danach auf die wiederhergestellten Dateien (voller Vault-Pfad)
  - Einzeldatei-Archive: `text.md` → `<Name>.md`, `assets/` landen neben der Notiz; Ordner-Archive behalten ihre Struktur (auch einen Ordner namens `assets`)

### .textpack oder .textbundle
- **Einstellung „Archivformat“** (`archiveFormat`, Standard `textpack`): „Archive to …“ erzeugt ein `.textpack` (Zip, Archiv-Ansicht) oder einen `.textbundle`-Ordner. Beim `.textbundle` wird intern erst das `.textpack` gebaut und dann umgewandelt (`finishArchive` in `main.ts`), eine Index-Datei entfällt
- **`.textbundle`** = normaler Ordner im Tresor (`Name.textbundle/` mit `text.md`, `assets/`, `info.json`). Obsidian, Suche, Omnisearch, Dataview sehen die Notizen direkt; eine eigene Ansicht gibt es nicht (Obsidian öffnet Ordner nicht in Plugin-Ansichten). Die Hauptnotiz heißt im Tresor „text“
- **Umwandeln** per Rechtsklick (oder Befehl „Convert current archive to .textbundle“), jeweils mit Rückfrage; die Quelle wandert in den Papierkorb (System):
  - `.textpack` → „In .textbundle umwandeln“: nicht standardkonforme Archive werden dabei standardisiert (`planStandardLayout` → `convertToTextBundle`), `_search_index.json` fällt weg, eine `.textpack.index.md` auch. Tabs mit dem Archiv zeigen danach `text.md`
  - `.textbundle`-Ordner → „In .textpack umwandeln“: alles wird gezippt, Suchindex (Markdown, Text, PDF) neu gebaut, `info.json` ergänzt falls nötig. Tabs mit einer Notiz aus dem Ordner zeigen danach das Archiv
- Bekannte Grenze: Notizen in `assets/` verlinken mit `[[assets/…]]`; liegen mehrere TextBundles im Tresor, kann Obsidian solche Links mehrdeutig auflösen. `text.md` nutzt relative Standard-Links und ist davon nicht betroffen

### TextBundle-Standardformat
- Standard (textbundle.org): genau eine Textdatei `text.md` oben im Archiv, alles andere in `assets/`, `info.json` mit `version`/`type`; eigene Daten des Plugins stehen in `info.json` unter `com.obsidian.textpack`
- Einzeldatei-Archive sind standardkonform. Ordner-Archive werden mit der Einstellung „Archive im TextBundle-Standardformat anlegen“ (`standardizeNewArchives`, Standard: an) gleich nach dem Packen umgewandelt (`BundleConverter.standardizeTextpack`, danach erst die Index-Datei); ist sie aus, behalten sie ihre Ordnerstruktur
- **Dateiexplorer**: Das „TEXTPACK“-Schild ist grün bei Archiven im Standardformat, gelb bei den anderen (`status.ts`: Klassen `textpack-status-standard`/`-nonstandard` an `.nav-file-title[data-path]`, per MutationObserver auf dem Dateiexplorer nachgezogen; Farben in `styles.css`). Geprüft wird nach dem Start und bei jeder Änderung eines Archivs, nacheinander; Ergebnis pro Gerät gecacht (mtime/Größe)
- **Knopf „Standardformat“** in der Archiv-Kopfzeile bzw. „In TextBundle-Standardformat umwandeln“ im Tab-Menü – nur sichtbar, wenn das Archiv nicht standardkonform ist (`isTextBundleCompliant`). Fragt vorher mit Liste der Verschiebungen.
- Umwandlung (`convertToTextBundle` in `utils.ts`):
  - erste Notiz der Dateiliste → `text.md` (ihr alter Name steht in `info.json` → `originalTextName`); ohne Notiz wird ein `text.md` mit Titel angelegt
  - alle anderen Dateien → `assets/` (Unterordner bleiben erhalten, Namenskonflikte bekommen „ (2)“)
  - Links in `text.md` werden zu Standard-Markdown-Links (`![](assets/bild.png)`, `[Notiz](assets/Notiz.md)`, Leerzeichen als `%20`), in den übrigen Notizen bleiben `[[…]]`-Links und zeigen auf die neuen Pfade
  - Am Ende unter „## Weitere Dateien“ stehen nur Dateien, die von `text.md` aus über Links nicht erreichbar sind – auch nicht über andere Notizen (ein PDF, das in einer verlinkten Notiz eingebettet ist, fehlt also). Notizen zuerst; eine aufgelistete Notiz macht ihre eigenen Links erreichbar
  - Suchindex wird mit umgezogen, leere Ordner wandern mit nach `assets/`
  - Standard-Links mit Klammern im Pfad (`…Mietwagen%20(Flughafen)/x.pdf`, schreibt Obsidian so) werden erkannt; Links mit altem Tresor-Pfad (`dates/…`) werden über den eindeutigen Dateinamen aufgelöst – auch in der Ansicht (`findFileByName`)
  - Links in Tabellen (`[[Ziel\|Text]]`, von Obsidian mit `\|` geschrieben) werden erkannt – überall, wo Links gelesen werden (`WIKI_LINK_REGEX`)
- **Auffrischen** bereits umgewandelter Archive: Tab-Menü → „Standardformat auffrischen (Links prüfen)“. Läuft dieselbe Umwandlung noch einmal (Dateien bleiben, wo sie sind; Links auf den alten Namen von `text.md` aus `info.json` zeigen dann auf `text.md`): übersehene Links in `text.md` werden zu Standard-Links, die Liste „## Weitere Dateien“ am Ende wird entfernt und neu aufgebaut (`stripGeneratedFileList`, nur wenn sie ausschließlich aus Links besteht). Zeigt vorher, welche Einträge aus der Liste verschwinden bzw. dazukommen; ist nichts zu tun, kommt nur ein Hinweis.
- Wiederherstellen danach: `text.md` bekommt wieder den alten Namen, `assets/` wird aufgelöst (ursprüngliche Struktur), Standard-Links zeigen auf die wiederhergestellten Dateien

### Archiv-Ansicht (Viewer)
- **Kopfzeile**: ☰-Knopf links (Dateileiste ein-/ausblenden), daneben der Archivname und der Pfad der angezeigten Datei, rechts der Knopf „Standardformat“ (nur bei nicht standardkonformen Archiven)
- **Pfad im Archiv** in der eigenen Kopfzeile (nicht in Obsidians Kopfzeile, die zeigt nur das Archiv): „<Archiv> / assets / Hotelbuchung.pdf“ (`updateInnerBreadcrumbs`). Klick auf einen Ordner im Pfad → Dateileiste geht auf, der Ordner wird aufgeklappt, hingescrollt und hervorgehoben (`revealFolder`, bleibt markiert bis zur nächsten Auswahl); das „/“ direkt nach dem Archivnamen springt an den Anfang der Liste. Der Archivname bleibt zum Umbenennen da. Die Überschrift über dem Inhalt zeigt nur den Dateinamen
- **Knöpfe über der Dateileiste**: Neue Notiz, Neuer Ordner, Dateien hinzufügen (oberste Ebene)
- **Dateileiste**: Baumansicht mit ein-/ausklappbaren Ordnern, Breite per Trennlinie verstellbar; Breite und ein-/ausgeblendet werden pro Gerät gemerkt
- **Dateizahl**: Kleine Zahl am ☰-Knopf mit der Anzahl der Dateien – nur solange die Dateileiste ausgeblendet ist
- **Startdatei**: Beim Öffnen wird die erste Datei angezeigt – zuerst die erste Markdown-Datei auf oberster Ebene, sonst die erste Markdown-Datei der Liste, sonst die erste Datei (`pickInitialFile` in `utils.ts`); die angezeigte Datei ist in der Dateileiste hervorgehoben
- **Breite wie im Editor**: Folgt Obsidians Einstellung „Lesbare Zeilenlänge“ (`readableLineLength`, Breite `--file-line-width`, zentriert); der Inhalt bekommt die Klasse `markdown-rendered`, damit Tabellen, Schrift usw. wie in der Leseansicht bzw. im Theme aussehen
- **Eigenschaften** (Frontmatter/YAML) als ein- und ausklappbarer Kasten „Eigenschaften“ über dem Text; offen/zu wird pro Gerät gemerkt
- **Vor/Zurück**: Obsidians Navigation (Pfeile in der Kopfzeile, `Cmd+Alt+←/→`, Maustasten) springt auch zwischen den Dateien im Archiv. Die angezeigte Datei steht im View-State (`getState`/`setState` mit `innerPath`, `result.history`), Klicks in Dateileiste, Links und PDF-Vorschauen laufen über `navigateTo`. Nach einem Neustart öffnet das Archiv wieder die zuletzt gezeigte Datei. Anzeigen laufen nacheinander (`showQueue`), damit sich Inhalte nicht vermischen
- **Markdown-Darstellung** mit eingebetteten Bildern und PDFs (Vorschau max. 3 Seiten, Klick öffnet das ganze PDF)
- **Andere Dateien** (`renderTextOrFileCard`): als Text nur bis 1 MB (`TEXT_PREVIEW_MAX_BYTES`) und nur bekannte Textendungen oder Inhalt, der nach Text aussieht (`isShowableAsText`). Sonst eine Infokarte mit Größe und den Knöpfen „Mit Standard-App öffnen“, „Exportieren (Downloads)“ (nur Desktop) und „In den Tresor kopieren …“; von allein wird nichts geöffnet. Nie Binärdaten als Text ins DOM schreiben (friert Obsidian ein); Größere werden dafür nicht einmal entpackt (`declaredSize`)
- **Suche im Archiv** (Suchfeld über der Dateileiste, wie Omnisearch): alle Wörter in beliebiger Reihenfolge, Groß/klein und Akzente egal (`foldForSearch`, `parseSearchQuery`, „…“ für Wortgruppen), im Dateinamen, Ordner, Archivpfad (schwach gewichtet, wie in der globalen Suche) oder Text (Suchindex, Textdateien direkt). Statt des Baums eine Trefferliste, beste zuerst (`searchDocument`, `compareSearchHits`): Datei, Ordner, Trefferzahl, bis zu 3 Auszüge mit markierten Wörtern. `↑/↓` wählen, `Enter` öffnet, nochmal `Enter` springt zum nächsten Treffer im Text (`Shift+Enter` zurück), `Esc` leert die Suche. In der angezeigten Datei werden die Wörter markiert (`<mark class="textpack-search-mark">`, auch in der PDF-Textebene) und der erste Treffer angesprungen
- **Text markieren und kopieren**: `Cmd+C`, am Handy langes Drücken, Rechtsklick auf Markierung → „Kopieren“ – auch in PDFs: über jeder Seite liegt PDF.js' Textebene (`renderPdfPage` in `pdf.ts`; Seiten passend zur Breite, scharf per devicePixelRatio; CSS-Variablen für die Textebene von PDF.js 5 in `styles.css`)
- **Umbenennen per Klick auf den Titel**:
  - Archiv: Titel in Obsidians Kopfzeile oder Archivname in der eigenen Kopfzeile anklicken (wie bei Notizen)
  - Datei im Archiv: Dateinamen über dem Inhalt anklicken → Name ändern (Ordner und Endung bleiben), `Enter` speichert, `Esc` bricht ab; Links im Archiv werden angepasst
- **Dateien und Ordner verwalten** (Knöpfe über der Dateileiste für die oberste Ebene, Rechtsklick auf Ordner bzw. freie Fläche für den jeweiligen Ordner):
  - **Neue Notiz**: legt eine leere `.md` an und öffnet sie gleich im Editor
  - **Neuer Ordner**: auch leere Ordner bleiben im Archiv (Ordner-Einträge in der Zip) und sind in der Dateileiste sichtbar
  - **Dateien hinzufügen**: Dateiauswahl (auch am Handy), aus dem Finder oder aus Obsidians Dateiexplorer in die Dateileiste ziehen (Kopie, Original bleibt); gleiche Namen bekommen „ (2)“, `# [ ] ^ |` usw. werden zu „-“; Text/PDF kommen in den Suchindex
  - **Ordner umbenennen, verschieben (auch per Drag & Drop), löschen** (mit Rückfrage); Links auf Dateien darin werden angepasst
- **Verschieben** von Dateien im Archiv: per Drag & Drop in der Dateileiste (auf einen Ordner bzw. auf eine Datei in diesem Ordner; daneben/auf die oberste Ebene = oberste Ebene) oder Rechtsklick → „Verschieben nach …“ (Ordner wählen oder neuen Ordnernamen eintippen). Drag & Drop geht nur am Desktop.
- **Links beim Umbenennen/Verschieben** (`retargetLinks` in `utils.ts`): `[[…]]`-Links und Standard-Links (auch URL-kodiert, mit `#Abschnitt` oder `|Alias`) mit vollem Pfad bekommen den neuen Pfad; Links nur mit dem Dateinamen funktionieren nach einem Verschieben weiter und ändern sich nur beim Umbenennen
- **Bearbeiten** von Markdown-Dateien (siehe unten)
- **Mobil**: PDF.js kommt von Obsidian → läuft auch offline auf iOS/Android. Desktop-APIs (Node `fs`/`os`, Electron `shell`) nur für „Exportieren“ und „Mit Standard-App öffnen“, dort per `Platform.isDesktopApp` abgefragt; Drag & Drop geht am Handy nicht (dafür gibt es die Menüs)

### Bearbeiten im Archiv
- Knopf „Bearbeiten“ bei Markdown-Dateien → Texteditor mit Markdown-Hervorhebung (keine Live-Vorschau, keine Link-Vorschläge, keine Editor-Plugins)
- **Speichern**: speichert und kehrt zur Leseansicht zurück
- **Abbrechen**: verwirft nach Rückfrage alles seit Bearbeitungsbeginn bzw. dem letzten `Cmd+S` und kehrt zur Leseansicht zurück
- **`Cmd+S`**: speichert, ohne den Editor zu verlassen; das ist danach der Stand für „Abbrechen“ (`revertBase`)
- **Automatisch gespeichert** wird beim Wechsel der Datei, beim Schließen des Tabs, wenn die App in den Hintergrund geht (`visibilitychange`), beim Beenden (`workspace.on("quit")`) und 10 s nach der letzten Eingabe. „Abbrechen“ macht solche automatischen Speicherungen rückgängig, indem es den Ausgangstext zurückschreibt.
- Jedes Speichern schreibt die ganze Zip neu und aktualisiert `_search_index.json` sowie – falls vorhanden – die `.textpack.index.md` (`refreshIndexFile` in `main.ts`)
- **Konfliktschutz** (Nextcloud-Sync): Vor jedem Schreiben wird die mtime des Archivs auf der Platte (`vault.adapter.stat`) mit der beim Laden verglichen. Hat sich das Archiv geändert, lädt der Editor die neue Fassung und speichert seine Datei darauf. Gefragt wird nur, wenn genau diese Datei woanders anders geändert wurde (`isConflictingChange` in `utils.ts`). Umbenennen, Löschen und Index-Neuaufbau fragen bei externer Änderung vor dem Überschreiben.

### Einzelne Dateien herausholen
- **In den Tresor kopieren …**: Kopie in einen Tresor-Ordner (Ordner des Archivs steht oben); gleiche Namen bekommen „ (2)“
- **Text kopieren**: Inhalt von .md/.txt in die Zwischenablage
- **Exportieren (Downloads)** (Desktop): Datei in `~/Downloads`, danach im Finder gezeigt
- **Mit Standard-App öffnen** (Desktop): temporäre Kopie (`<tmp>/textpack/`), vom System geöffnet (z. B. Vorschau für PDFs)

### Anhänge im Editor
- Im Bearbeiten-Modus Dateien in den Text ziehen: aus dem Finder, aus Obsidians Dateiexplorer (Kopie ins Archiv) oder aus der Dateileiste des Archivs (nur Link, keine Kopie)
- Einfügen mit `Cmd+V` (z. B. Screenshots): Bilder ohne Namen heißen wie bei Obsidian „Pasted image JJJJMMTThhmmss.png“
- Ablage: in TextBundle-Archiven und für `text.md` in `assets/`, sonst im Ordner der Notiz (`attachmentFolder`)
- Link an der Ablagestelle (`attachmentLink`): Bilder, PDFs, Audio, Video als Einbettung (`![[…]]`), sonst Link; in `text.md` als Standard-Link (`![](assets/…)`)
- Das Archiv wird dabei sofort gespeichert, der Text im Editor wie gewohnt (Auto-Speichern bzw. „Speichern“)

### Menüs

**Tab-Menü und „Weitere Optionen“ (⋯)** – kommen größtenteils von Obsidian, weil `TextPackView` ein `EditableFileView` ist:
Umbenennen, Datei verschieben, Lesezeichen, Pfad kopieren, Mit Standard-Anwendung öffnen, Im Finder anzeigen, Zeige Datei im Dateiexplorer, Restore archive, Löschen – plus vom Plugin „Archiv-Infos“ (Größe, Dateien, Standardformat, Suchindex, `info.json` lesbar aufbereitet und als Rohdaten), „Suchindex neu erstellen“ und „In TextBundle-Standardformat umwandeln“ bzw. bei umgewandelten Archiven „Standardformat auffrischen (Links prüfen)“.

**Rechtsklick in der Dateileiste:**

| Ziel | Aktionen |
|------|----------|
| **Datei** | Umbenennen, Verschieben nach …, In den Tresor kopieren …, Text kopieren (nur .md/.txt), Exportieren (Downloads) und Mit Standard-App öffnen (nur Desktop), Löschen |
| **Ordner** | Neue Notiz, Neuer Ordner, Dateien hinzufügen …, Umbenennen, Verschieben nach …, Löschen, Alle Ordner aus-/einklappen |
| **Leerer Bereich** | Neue Notiz, Neuer Ordner, Dateien hinzufügen …, Alle Ordner aus-/einklappen, Suchindex neu erstellen |

**Rechtsklick auf markierten Text im Inhalt:** Kopieren

### Suchindex im Archiv
- **`_search_index.json`**: Wird beim Archivieren erstellt und bei jedem Speichern/Umbenennen/Löschen aktualisiert
- **Enthält**: Volltext von Markdown- und PDF-Dateien (Pfad im Archiv → Text)
- **Neu aufbauen**: Tab-Menü oder Rechtsklick in die Dateileiste → „Suchindex neu erstellen“

### Archiv-Suche
- `Cmd+P` → „Search in TextPack Archives“
- Durchsucht alle `.textpack`-Dateien im Tresor über deren `_search_index.json` (inkl. PDF-Text), mit derselben Wortsuche und Rangfolge wie die Suche im Archiv
- Archivpfad und Ordner im Archiv zählen als Treffer (schwächer als Dateiname und Text): „mallorca mietwagen“ findet die Mietwagen-Notiz im Mallorca-Archiv (`searchDocument(…, context)`)
- Treffer erscheinen schon während der Suche (höchstens alle 150 ms neu gezeichnet), oben „N Dateien in M Archiven“, angezeigt werden die besten 100; Dateiname, Pfad und Auszüge (zweizeilig) mit markierten Wörtern
- `↑/↓`, `Enter` öffnet, `Cmd+Enter` bzw. `Cmd`+Klick in neuem Tab; die Archiv-Ansicht übernimmt den Suchbegriff (Trefferliste, Markierungen, erster Treffer)
- Index pro Archiv wird im Speicher gecacht (invalidiert über mtime/size); Archive ohne Index werden einmalig ausgelesen
- Öffnet Treffer direkt in der Archiv-Ansicht mit Suchbegriff

### Omnisearch / Index-Dateien
- Omnisearch kann nicht in Zip-Dateien schauen und hat keine API zum Einspeisen eigener Dokumente → Unterstützung läuft über `.textpack.index.md`
- Einschalten: Einstellung „Index-Datei erstellen“, dann „Alle Index-Dateien erstellen“ bzw. „regenerieren“
- Archivierter Text steht dort in ```` ```text ````-Codeblöcken: Omnisearch findet ihn, aber Obsidian (Links, Backlinks, Tags, Graph), Tasks und Dataview ignorieren ihn
- Pro Datei ein Link `obsidian://textpack?archive=…&file=…` → öffnet die Datei direkt in der Archiv-Ansicht (Protocol-Handler in `main.ts`)

### Bulk-Operations (Settings)
- Alle Index-Dateien erstellen
- Alle Index-Dateien löschen
- Alle Index-Dateien regenerieren

## Settings

| Setting | Beschreibung |
|---------|--------------|
| `archiveFormat` | `textpack` (Zip) oder `textbundle` (Ordner) beim Archivieren |
| `standardizeNewArchives` | Neue Ordner-Archive gleich ins TextBundle-Standardformat bringen (Standard: an) |
| `createIndexFile` | Index-Datei erstellen (Standard: aus) |
| `useArchiveFolder` | TextPacks in separaten Ordner verschieben |
| `archiveFolderPath` | Pfad zum Archivordner (z.B. `_Archive`) |
| `deleteOriginalAfterArchive` | Original nach Archivierung löschen (Papierkorb) |
| `deleteArchiveAfterRestore` | Archiv nach Restore löschen (Papierkorb) |
| `includeAttachments` | Verlinkte Bilder/Dateien mitarchivieren |
| `maxIndexContentLength` | Max. Zeichen pro Datei in der Index-Datei (Standard 50 000) |

## Dateiformat

### .textpack (Zip-Archiv)
```
archiv.textpack/
├── info.json              # TextBundle-Metadaten
├── _search_index.json     # Suchindex (Volltext, Pfad → Text)
├── text.md                # Hauptdatei (bei Einzeldatei-Archiv)
├── assets/                # Anhänge (bei Einzeldatei-Archiv)
└── [Ordnerstruktur]/      # Original-Struktur (bei Ordner-Archiv)
```

### .textpack.index.md
Optionale Markdown-Datei neben dem Archiv: Frontmatter (`archive`, `archive_path`, `created`, `files`, `source_folder`), Dateiliste und Volltext je Datei in Codeblöcken mit „Im Archiv öffnen“-Link.

## Unterstützte Einbettungen

| Typ | Syntax | Verhalten |
|-----|--------|-----------|
| Bilder | `![[bild.png]]` | Inline als Base64 |
| PDFs | `![[dokument.pdf]]` | Vorschau (3 Seiten) + Klick zum Öffnen |
| Markdown | `![](bild.png)`, `![](assets/scan.pdf)` | Standard-Markdown (auch URL-kodiert) für Bilder und PDFs |
| Notizen | `![[notiz]]` | Link zur Datei im Archiv bzw. „Im Vault öffnen“ |
| Dataview | ` ```dataview `, ` ```dataviewjs ` | Nicht ausgeführt, Hinweis statt Abfrage |

**Bewusst nicht unterstützt**: dynamic-embed, Meta Bind (`INPUT[…]`) und dataviewjs-Skripte. Diese Plugins lesen aus Obsidians Index echter Dateien; eine Notiz im Archiv ist keine, daher Fehlermeldungen („META_BIND_ERROR“, `dv.current()` undefined). Wird so gelassen.

## Implementierungsnotizen

- **Texte**: Keine Oberflächentexte direkt im Code, immer `t("bereich.schlüssel", { platzhalter })` mit Eintrag in `en` **und** `de` der passenden Datei unter `src/i18n/`. Die Überschrift der Liste am Ende von `text.md` ist `t("plugin.fileListHeading")` („Further files“/„Weitere Dateien“); `stripGeneratedFileList`/`listedFiles` erkennen beide Sprachen.
- **Plugin-Richtlinien**: siehe Abschnitt „Plugin-Prüfung“ unten.

- **`EditableFileView`** (öffentliche Obsidian-Klasse) statt `ItemView`/`FileView`: bringt Titel-Umbenennen (`super.onOpen()` muss aufgerufen werden) und die Datei-Einträge im Tab-Menü (`onPaneMenu` → `file-menu`). Das reine `FileView` ergänzt diese Einträge **nicht**. Archivname in der eigenen Kopfzeile startet das Umbenennen über `setEphemeralState({ rename: "start" })`.
- **Archiv laden**: über `onLoadFile`/`onUnloadFile` (beim Entladen wird der Editor gespeichert bzw. notfalls geschlossen). `setFile(file, innerPath, query)` in `main.ts` zeigt zusätzlich eine Datei/Suche.
- **Sicherheit**:
  - Pfade aus Archiven nur nach `isSafeArchivePath` verwenden (kein `..`, kein absoluter Pfad, keine Backslashes/Laufwerksbuchstaben): Wiederherstellen, Umwandeln und Ansicht ignorieren präparierte Einträge („Zip Slip“; JSZip entfernt nur führende `../`)
  - „Mit Standard-App öffnen“ fragt bei Programmdateien nach (`isExecutableFile`), Export-Namen über `sanitizeFileName`
  - Inline-DataviewJS (`` `$=` ``) aus Archiven wird durch ein Nullbreite-Zeichen entschärft, ```` ```dataview(js) ```` durch einen Hinweis ersetzt
  - Archivinhalt nie per `innerHTML` einfügen. Suchtreffer werden als DOM-Knoten gebaut (`highlightSegments`), HTML-Bausteine für Einbettungen werden mit `escapeHtml` maskiert.
- **Textauswahl**: Obsidian sperrt `user-select` außerhalb seiner eigenen Views; `.textpack-content` gibt sie frei.
- **Vor/Zurück**: `innerPath` im View-State; nur Navigationen über `navigateTo` setzen `result.history = true` (`pendingNavigation`), Zurück/Vorwärts zeigen nur an. `showFileContent` läuft über eine Warteschlange (`showQueue`), `startEditing` wartet darauf.
- **Drag & Drop**: Dateien/Ordner innerhalb der Dateileiste über `draggedPath`; aus dem Finder über `dataTransfer.files`, aus Obsidians Dateiexplorer über das interne `app.dragManager.draggable` (nicht öffentlich, abgesichert).
- **PDF.js-Version**: Obsidian liefert PDF.js 5.3.x. Die Textebene (`TextLayer`, ohne marked content) braucht CSS-Variablen (`--total-scale-factor`, `--text-scale-factor`, `--font-height` …), die Obsidians eigenes CSS nicht setzt – daher eigene Regeln unter `.textpack-pdf-layered`.
- **Dateiexplorer-Farben**: Klassen an den Einträgen des Dateiexplorers; ein MutationObserver je Explorer-Tab setzt sie neu, wenn Obsidian die (virtualisierte) Liste neu zeichnet.
- **Papierkorb**: immer `app.fileManager.trashFile()` (folgt Obsidians Einstellung), nicht `vault.trash`.
- **Typen**: kein `any`; PDF.js über eigene kleine Interfaces in `pdf.ts`, Node/Electron über `DesktopModules` in `viewer.ts`.
- **JSZip aus dem Quellcode** (`esbuild.config.mjs`, Plugin `jszip-from-source`): statt `dist/jszip.min.js` wird `lib/index.js` gebündelt, die Polyfills `setimmediate` und `lie` werden durch `shims/` ersetzt. Grund: deren Fallbacks für alte Browser erzeugen `<script>`-Elemente und nutzen `new Function` – die automatische Plugin-Prüfung meldet das als Fehler. `main.js` darf weder `createElement("script")` noch `new Function`/`eval(` enthalten (nach dem Build per `grep` prüfen).
- **CodeMirror**: `@codemirror/*`, `@lezer/common`, `@lezer/highlight` liefert Obsidian zur Laufzeit (esbuild-Externals, nur als devDependencies für Typen); `@lezer/markdown` wird mitgebündelt.

## Plugin-Prüfung (community.obsidian.md) – bei jeder Änderung beachten

Die automatische Prüfung im Community-Verzeichnis scannt jeden Release (Code, Build, CSS, README, Release selbst). Fehler blockieren die Aufnahme, Warnungen und Empfehlungen drücken die Bewertung. Stand der Regeln: Prüfberichte zu 1.7.2 bis 1.7.6 (27.11.2026); 1.7.6 zeigt nur noch die beiden Empfehlungen „Vault Enumeration“ und „Clipboard Access“ (bleiben, siehe „Offenlegen in der README“). Kurz-Check vor jedem Release:

```bash
npm run build && npm test && npx eslint src
grep -c -E 'createElement\(.script.\)|new Function|[^a-zA-Z_.]eval\(' main.js   # muss 0 sein
grep -c '/Users/' main.js                                                       # muss 0 sein (reproduzierbarer Build)
grep -n 'important' styles.css                                                  # muss leer sein
```

**Code (eigener und gebündelter)**
- Kein `eval`, kein `new Function`, keine `<script>`-Elemente – auch nicht aus Abhängigkeiten. Gilt als „Dynamic Code Execution“ bzw. Fehler „Code obfuscation“. Neue Bibliotheken nach dem Build mit dem `grep` oben prüfen; notfalls aus dem Quellcode bündeln und Polyfills ersetzen wie bei JSZip (`shims/`, Plugin `jszip-from-source` in `esbuild.config.mjs`).
- DOM nur über Obsidians Helfer: `createEl`, `createDiv`, `createSpan`, `createFragment` – nicht `document.createElement`/`createDocumentFragment` (Regel `obsidianmd/prefer-create-el`). Kein `innerHTML`, keine `<style>`-Elemente, keine Inline-Styles (Größen über CSS-Variablen per `setCssProps`), kein `console.log`.
- Keine veralteten APIs (`@deprecated` in `obsidian.d.ts`). `setWarning()` ist ersetzt durch die Klasse `mod-warning`, solange `minAppVersion` < 1.13 ist (ab 1.13 `setDestructive()`). Einstellungen (`settings.ts`) gibt es doppelt: `getSettingDefinitions()` (deklarativ, ab 1.13, auch in Obsidians Einstellungs-Suche; Werte über `getControlValue`/`setControlValue`, abhängige Zeilen über `visible` + `refreshDomState()`) und `display()` als Rückfall für ältere Versionen (Obsidian ruft es ab 1.13 nicht mehr auf). Neue Einstellungen in **beiden** ergänzen. In `display()` nie `this.display()` aufrufen (veraltet), Zeilen stattdessen per `settingEl.toggle()` ein-/ausblenden.
- APIs, die neuer sind als `minAppVersion` (1.8.7), nur hinter `requireApiVersion("x.y.z")` aufrufen – auch wenn der Aufruf nur auf neuen Versionen erreichbar ist (z. B. `refreshDomState()` in `setControlValue`). Die Prüfung meldet das als Fehler, das lokale `npx eslint src` erkennt es nicht immer: neue API-Aufrufe in `obsidian.d.ts` auf `@since` prüfen.
- Befehls-IDs ohne Plugin-ID („textpack“) – Obsidian setzt das Präfix selbst (`restore-archive`, nicht `restore-textpack`). Keine Standard-Tastenkürzel.
- Keine Pakete, für die es native Alternativen gibt (Liste „module-replacements“), z. B. `builtin-modules` → `builtinModules` aus `node:module`.
- Kein Netzwerkzugriff, keine Telemetrie, keine Werbung, kein Selbst-Update. Wird so etwas je nötig: in der README offenlegen (welcher Dienst, warum).

**Offenlegen in der README** (Abschnitt „Compatibility and privacy“): alles, was die Prüfung unter „Behavior“ meldet, mit Begründung. Derzeit: Dateien außerhalb des Tresors (Export nach Downloads, temporäre Kopie für „Mit Standard-App öffnen“), Tresor-Aufzählung (`vault.getFiles` für die Suche über alle Archive), Zwischenablage (nur schreiben bzw. vom Nutzer eingefügt). Neue Funktionen dieser Art dort ergänzen.

**CSS (`styles.css`)**
- Kein `!important` – stattdessen Spezifität erhöhen (z. B. Klasse doppelt: `body.textpack-resizing.textpack-resizing`) oder CSS-Variablen.
- Kurzschreibweisen statt Einzel-Eigenschaften mit eingeschränkter Unterstützung (`text-decoration: underline` statt `text-decoration-line`/`-style`).
- Kein `display: contents` (meldet die Prüfung als nur teilweise unterstützt). Die PDF-Textebene wird ohne „marked content“ gebaut (`streamTextContent({ includeMarkedContent: false })` in `pdf.ts`), alle Text-Spans liegen direkt in `.textLayer` – es gibt keine Hüllen-Elemente, die man so ausblenden müsste.

**Releases**
- Tag = Version aus `manifest.json`, ohne „v“; sonst „No release matches your manifest version“. Der Release muss veröffentlicht sein (kein Entwurf).
- Tag annotiert anlegen, die Nachricht sind die Release-Notizen (`git tag -a 1.7.3 -m "…"`). Der Workflow übernimmt sie als Beschreibung (`--notes-from-tag`) und erzeugt Artifact-Attestations für `main.js`, `manifest.json`, `styles.css`.
- Die Prüfung baut `main.js` aus dem Repo nach und vergleicht byteweise. Also nur aus dem committeten Stand bauen, `main.js` nie von Hand ändern, keine absoluten Pfade, Zeitstempel oder Umgebungswerte ins Bundle.
- Ablauf und offene Schritte: `RELEASE-CHECKLIST.md`.

## Tests

91 Unit-Tests mit Jest (`npm test`). `npm run build` prüft zusätzlich die Typen (`tsc -noEmit`). Die Ansicht selbst (Editor, Menüs) ist nicht automatisch getestet – nach Änderungen in Obsidian ausprobieren.

| Kategorie | Tests |
|-----------|-------|
| Archive Structure | info.json, search index, Markdown-Dateien, Ordnerstruktur |
| Search Index | Indexierung, durchsuchbarer Text |
| Markdown Content | Überschriften, interne Links, Frontmatter |
| Assets | Bilder (PNG/JPG), PDFs, Magic-Bytes |
| Link Resolution | Relative Pfade |
| Archive Modification | Hinzufügen, Löschen, Umbenennen, Link-Updates |
| Bundle (`bundle.test.ts`) | Ordner-Archiv an Ort und Stelle ins Standardformat bringen, Suchindex bleibt |
| Utils (`utils.test.ts`) | Startdatei/Sortierung, Standard-Markdown-Links, TextBundle-Umwandlung, Links beim Verschieben/Umbenennen, Ordner (verschieben, Namen, freie Namen), Anhänge (Ablage, Links, Namen), Tabellen-Links, Auffrischen, .textpack ↔ .textbundle (Pfade, Standard-Layout), Größenangaben, Wortsuche (Akzente, Wortgruppen, Rangfolge, Auszüge), Treffer-Hervorhebung ohne HTML-Injection, Link-Umschreiben, Restore-Plan, Restore-Links am Fixture, Konflikterkennung beim Speichern, Codeblock-Fencing, URI |

## Dependencies

### PDF.js

Kein eigenes `pdfjs-dist` mehr. `src/pdf.ts` nutzt Obsidians eingebautes PDF.js über `loadPdfJs()` aus der Obsidian-API:
- funktioniert offline und auf Mobilgeräten (vorher: Worker vom jsdelivr-CDN)
- kein Versionskonflikt mit Obsidians internem PDF.js (vorher: 3.x Mismatch, 5.3+ `getOrInsertComputed`)
- `main.js` ~400 KB (vorher ~1,1 MB mit gebündeltem PDF.js)
- `openPdf()` kopiert die Daten, weil PDF.js den ArrayBuffer an den Worker überträgt (sonst ist der Cache danach leer)

## Gespeicherte Werte pro Gerät (`app.loadLocalStorage`/`saveLocalStorage`, je Tresor)

- `textpack-sidebar-width`: Breite der Dateileiste (150–600 px)
- `textpack-sidebar-collapsed`: Dateileiste ausgeblendet (`true`/`false`)
- `textpack-properties-collapsed`: Eigenschaften-Kasten eingeklappt (`true`/`false`)
- `textpack-status-cache`: Standardformat ja/nein je Archiv (mit mtime/Größe) für die Farbe im Dateiexplorer
