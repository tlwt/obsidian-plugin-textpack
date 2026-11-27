import {
  Plugin,
  TFile,
  TFolder,
  TAbstractFile,
  Menu,
  Notice,
} from "obsidian";
import JSZip from "jszip";
import { extractPdfText } from "./pdf";
import { SEARCH_INDEX_FILE, isMetadataFile } from "./utils";
import { Archiver } from "./archiver";
import { Indexer } from "./indexer";
import { TextPackView } from "./viewer";
import { TextPackSettingTab } from "./settings";
import { t } from "./i18n";
import { ArchiveSearchModal } from "./search-modal";
import { ConfirmModal } from "./confirm-modal";
import { ArchiveStatusBadges } from "./status";
import { BundleConverter } from "./bundle";
import { TEXTBUNDLE_SUFFIX } from "./utils";
import {
  TextPackSettings,
  DEFAULT_SETTINGS,
  VIEW_TYPE_TEXTPACK,
  TEXTPACK_EXTENSION,
  INDEX_SUFFIX,
} from "./types";

export default class TextPackPlugin extends Plugin {
  settings: TextPackSettings;
  private archiver: Archiver;
  private indexer: Indexer;
  private statusBadges: ArchiveStatusBadges | null = null;
  private bundles: BundleConverter;

  async onload(): Promise<void> {
    await this.loadSettings();

    this.archiver = new Archiver(this.app, this.settings);
    this.indexer = new Indexer(this.app, this.settings);
    this.bundles = new BundleConverter(this.app);

    // Register custom view for .textpack files
    this.registerView(VIEW_TYPE_TEXTPACK, (leaf) => new TextPackView(leaf, (file) => this.refreshIndexFile(file)));

    // Register .textpack extension
    this.registerExtensions([TEXTPACK_EXTENSION], VIEW_TYPE_TEXTPACK);

    // Add settings tab
    this.addSettingTab(new TextPackSettingTab(this.app, this));

    // Register file menu events
    this.registerEvent(
      this.app.workspace.on("file-menu", (menu, file) => {
        this.addFileMenuItems(menu, file);
      })
    );

    // Register commands
    this.addCommand({
      id: "archive-current-file",
      name: t("plugin.command.archiveCurrentFile"),
      checkCallback: (checking) => {
        const file = this.app.workspace.getActiveFile();
        if (file && file.extension === "md") {
          if (!checking) {
            void this.archiveFile(file);
          }
          return true;
        }
        return false;
      },
    });

    this.addCommand({
      id: "restore-textpack",
      name: t("plugin.command.restore"),
      checkCallback: (checking) => {
        const file = this.app.workspace.getActiveFile();
        if (file && file.extension === TEXTPACK_EXTENSION) {
          if (!checking) {
            void this.restoreArchive(file);
          }
          return true;
        }
        return false;
      },
    });

    this.addCommand({
      id: "convert-to-textbundle",
      name: t("plugin.command.convertToTextbundle"),
      checkCallback: (checking) => {
        const file = this.app.workspace.getActiveFile();
        if (file && file.extension === TEXTPACK_EXTENSION) {
          if (!checking) void this.convertTextpackToBundle(file);
          return true;
        }
        return false;
      },
    });

    // obsidian://textpack?archive=<path>&file=<inner path> (used by links in index files)
    this.registerObsidianProtocolHandler("textpack", async (params) => {
      const archive = params.archive ? this.app.vault.getAbstractFileByPath(params.archive) : null;
      if (!(archive instanceof TFile) || archive.extension !== TEXTPACK_EXTENSION) {
        new Notice(t("plugin.notice.archiveNotFound", { path: params.archive ?? "" }));
        return;
      }
      await this.openTextPackFile(archive, params.file || undefined);
    });

    this.addCommand({
      id: "search-archives",
      name: t("plugin.command.search"),
      callback: () => {
        new ArchiveSearchModal(this.app, (file, innerPath, searchQuery, newTab) =>
          this.openTextPackFile(file, innerPath, searchQuery, newTab)
        ).open();
      },
    });

    // File explorer: "TEXTPACK" tag green = TextBundle standard, yellow = not standard
    this.statusBadges = new ArchiveStatusBadges(this);
    this.statusBadges.load();

  }

  onunload(): void {
    this.statusBadges?.unload();
  }

  async loadSettings(): Promise<void> {
    this.settings = Object.assign({}, DEFAULT_SETTINGS, (await this.loadData()) as Partial<TextPackSettings> | null);
  }

  async saveSettings(): Promise<void> {
    await this.saveData(this.settings);
    this.archiver.updateSettings(this.settings);
    this.indexer.updateSettings(this.settings);
  }

  private addFileMenuItems(menu: Menu, file: TAbstractFile): void {
    const format = this.settings.archiveFormat === "textbundle" ? ".textbundle" : ".textpack";
    if (file instanceof TFolder) {
      if (file.name.toLowerCase().endsWith(TEXTBUNDLE_SUFFIX)) {
        menu.addItem((item) =>
          item
            .setTitle(t("plugin.menu.toTextpack"))
            .setIcon("package")
            .onClick(() => void this.convertBundleToTextpack(file))
        );
        return;
      }
      menu.addItem((item) => {
        item
          .setTitle(t("plugin.menu.archiveFolder", { format }))
          .setIcon("archive")
          .onClick(() => this.archiveFolder(file));
      });
    } else if (file instanceof TFile) {
      if (file.extension === "md") {
        menu.addItem((item) => {
          item
            .setTitle(t("plugin.menu.archiveFile", { format }))
            .setIcon("archive")
            .onClick(() => this.archiveFile(file));
        });
      } else if (file.extension === TEXTPACK_EXTENSION) {
        menu.addItem((item) => {
          item
            .setTitle(t("plugin.menu.restore"))
            .setIcon("folder-open")
            .onClick(() => this.restoreArchive(file));
        });
        menu.addItem((item) =>
          item
            .setTitle(t("plugin.menu.toTextbundle"))
            .setIcon("folder-input")
            .onClick(() => void this.convertTextpackToBundle(file))
        );
      }
    }
  }

  /** .textpack -> .textbundle folder (asks first; the archive goes to the trash). */
  async convertTextpackToBundle(file: TFile, ask = true): Promise<TFolder | null> {
    if (ask) {
      const ok = await ConfirmModal.ask(
        this.app,
        t("plugin.convert.toTextbundle.title"),
        t("plugin.convert.toTextbundle.message"),
        [file.path],
        t("plugin.convert.button")
      );
      if (!ok) return null;
    }
    const notice = new Notice(t("plugin.convert.progressTextbundle"), 0);
    try {
      // Tabs showing the archive switch to the new text.md
      const leaves = this.app.workspace
        .getLeavesOfType(VIEW_TYPE_TEXTPACK)
        .filter((leaf) => (leaf.view as TextPackView).file === file);
      const folder = await this.bundles.textpackToBundle(file);
      const textMd = this.app.vault.getAbstractFileByPath(`${folder.path}/text.md`);
      if (textMd instanceof TFile) for (const leaf of leaves) await leaf.openFile(textMd);

      const indexFile = await this.archiver.findIndexFileForArchive(file);
      if (indexFile) await this.app.fileManager.trashFile(indexFile);
      await this.app.fileManager.trashFile(file);
      notice.hide();
      new Notice(t("plugin.convert.doneTextbundle", { path: folder.path }));
      return folder;
    } catch (e) {
      notice.hide();
      console.error("TextPack: conversion to .textbundle failed:", e);
      new Notice(t("plugin.convert.failed", { error: e instanceof Error ? e.message : String(e) }));
      return null;
    }
  }

  /** .textbundle folder -> .textpack (asks first; the folder goes to the trash). */
  async convertBundleToTextpack(folder: TFolder): Promise<void> {
    const ok = await ConfirmModal.ask(
      this.app,
      t("plugin.convert.toTextpack.title"),
      t("plugin.convert.toTextpack.message"),
      [folder.path],
      t("plugin.convert.button")
    );
    if (!ok) return;
    const notice = new Notice(t("plugin.convert.progressTextpack"), 0);
    try {
      const archive = await this.bundles.bundleToTextpack(folder);
      // Tabs showing a note of the bundle switch to the archive
      for (const leaf of this.app.workspace.getLeavesOfType("markdown")) {
        const shown = (leaf.view as { file?: TFile | null }).file;
        if (shown && shown.path.startsWith(`${folder.path}/`)) await leaf.openFile(archive);
      }
      await this.app.fileManager.trashFile(folder);
      notice.hide();
      new Notice(t("plugin.convert.doneTextpack", { path: archive.path }));
    } catch (e) {
      notice.hide();
      console.error("TextPack: conversion to .textpack failed:", e);
      new Notice(t("plugin.convert.failed", { error: e instanceof Error ? e.message : String(e) }));
    }
  }

  /**
   * Setting "standardizeNewArchives": a just created folder archive is brought into the TextBundle
   * standard layout right away. Returns the entries for the index file (new paths if it changed).
   */
  private async standardizeNewArchive<T>(zipPath: string, entries: T[]): Promise<T[]> {
    if (!this.settings.standardizeNewArchives) return entries;
    const zipFile = this.app.vault.getAbstractFileByPath(zipPath);
    if (!(zipFile instanceof TFile)) return entries;
    if (!(await this.bundles.standardizeTextpack(zipFile))) return entries;
    const zip = await JSZip.loadAsync(await this.app.vault.readBinary(zipFile));
    return (await this.extractEntriesFromZip(zip)) as unknown as T[];
  }

  /** With the setting ".textbundle": turns a just created archive into a .textbundle folder. */
  private async finishArchive(zipPath: string): Promise<void> {
    if (this.settings.archiveFormat !== "textbundle") return;
    const zipFile = this.app.vault.getAbstractFileByPath(zipPath);
    if (zipFile instanceof TFile) await this.convertTextpackToBundle(zipFile, false);
  }

  private async archiveFolder(folder: TFolder): Promise<void> {
    try {
      new Notice(t("plugin.notice.archivingFolder", { name: folder.name }));

      const zipFileName = `${folder.name}.${TEXTPACK_EXTENSION}`;
      const parentPath = folder.parent?.path || "";
      const { zipPath, indexPath } = await this.calculateArchivePaths(parentPath, zipFileName);

      // Ensure archive folder exists if needed
      if (this.settings.useArchiveFolder && this.settings.createIndexFile) {
        await this.ensureArchiveFolderExists();
      }

      let { entries } = await this.archiver.archiveFolder(folder, zipPath);

      if (this.settings.archiveFormat === "textbundle") {
        await this.finishArchive(zipPath);
        return;
      }
      entries = await this.standardizeNewArchive(zipPath, entries);
      if (this.settings.createIndexFile) {
        await this.indexer.createIndex(zipPath, indexPath, entries, folder.path);
        new Notice(t("plugin.notice.archiveCreatedWithIndex", { path: zipPath, index: indexPath }));
      } else {
        new Notice(t("plugin.notice.archiveCreated", { path: zipPath }));
      }
    } catch (error) {
      console.error("Failed to archive folder:", error);
      new Notice(t("plugin.notice.archiveFolderFailed", { error: String(error) }));
    }
  }

  private async archiveFile(file: TFile): Promise<void> {
    try {
      new Notice(t("plugin.notice.archivingFile", { name: file.name }));

      const zipFileName = file.name.replace(/\.[^/.]+$/, `.${TEXTPACK_EXTENSION}`);
      const parentPath = file.parent?.path || "";
      const { zipPath, indexPath } = await this.calculateArchivePaths(parentPath, zipFileName);

      // Ensure archive folder exists if needed
      if (this.settings.useArchiveFolder && this.settings.createIndexFile) {
        await this.ensureArchiveFolderExists();
      }

      let { entries } = await this.archiver.archiveFile(file, zipPath);

      if (this.settings.archiveFormat === "textbundle") {
        await this.finishArchive(zipPath);
        return;
      }
      entries = await this.standardizeNewArchive(zipPath, entries);
      if (this.settings.createIndexFile) {
        await this.indexer.createIndex(zipPath, indexPath, entries, file.path);
        new Notice(t("plugin.notice.archiveCreatedWithIndex", { path: zipPath, index: indexPath }));
      } else {
        new Notice(t("plugin.notice.archiveCreated", { path: zipPath }));
      }
    } catch (error) {
      console.error("Failed to archive file:", error);
      new Notice(t("plugin.notice.archiveFileFailed", { error: String(error) }));
    }
  }

  private async calculateArchivePaths(
    sourcePath: string,
    zipFileName: string
  ): Promise<{ zipPath: string; indexPath: string }> {
    let zipPath: string;
    let indexPath: string;
    // The vault root has the path "/": without this, an archive of a top-level folder would be
    // created as "//Name.textpack" and then not be found again (no standard layout, wrong notice)
    if (sourcePath === "/") sourcePath = "";

    if (this.settings.useArchiveFolder && this.settings.createIndexFile) {
      // Zip goes to archive folder, index stays at source location
      zipPath = this.settings.archiveFolderPath
        ? `${this.settings.archiveFolderPath}/${zipFileName}`
        : zipFileName;
      indexPath = sourcePath
        ? `${sourcePath}/${zipFileName}.index.md`
        : `${zipFileName}.index.md`;
    } else {
      // Both zip and index at source location
      zipPath = sourcePath ? `${sourcePath}/${zipFileName}` : zipFileName;
      indexPath = `${zipPath}.index.md`;
    }

    return { zipPath, indexPath };
  }

  private async ensureArchiveFolderExists(): Promise<void> {
    const folderPath = this.settings.archiveFolderPath;
    if (!folderPath) return;

    const exists = this.app.vault.getAbstractFileByPath(folderPath);
    if (!exists) {
      await this.app.vault.createFolder(folderPath);
    }
  }

  private async restoreArchive(file: TFile): Promise<void> {
    try {
      new Notice(t("plugin.notice.restoring", { name: file.name }));

      const outputFolder = await this.archiver.restoreArchive(file, (existingPaths) =>
        ConfirmModal.ask(
          this.app,
          t("plugin.restore.overwriteTitle"),
          t("plugin.restore.overwriteMessage"),
          existingPaths,
          t("plugin.restore.overwriteButton")
        )
      );

      if (outputFolder === null) {
        new Notice(t("plugin.notice.restoreCancelled"));
        return;
      }
      new Notice(t("plugin.notice.restored", { path: outputFolder }));
    } catch (error) {
      console.error("Failed to restore archive:", error);
      new Notice(t("plugin.notice.restoreFailed", { error: String(error) }));
    }
  }

  async openTextPackFile(file: TFile, innerPath?: string, searchQuery?: string, newTab = false): Promise<void> {
    // Check if there's already a leaf with this file
    const existingLeaves = this.app.workspace.getLeavesOfType(VIEW_TYPE_TEXTPACK);
    for (const leaf of existingLeaves) {
      const state = leaf.getViewState();
      if (state.state?.file === file.path) {
        // Found existing leaf, use it
        this.app.workspace.setActiveLeaf(leaf, { focus: true });
        const view = leaf.view;
        if (view instanceof TextPackView) {
          await view.setFile(file, innerPath, searchQuery);
        }
        return;
      }
    }

    // No existing leaf: current tab (or a new one)
    const leaf = this.app.workspace.getLeaf(newTab ? "tab" : false);
    await leaf.setViewState({
      type: VIEW_TYPE_TEXTPACK,
      state: { file: file.path },
    });

    const view = leaf.view;
    if (view instanceof TextPackView) {
      await view.setFile(file, innerPath, searchQuery);
    }
  }

  /** Regenerates the archive's .textpack.index.md if one exists (called after edits in the viewer). */
  private async refreshIndexFile(zipFile: TFile): Promise<void> {
    const indexFile = await this.archiver.findIndexFileForArchive(zipFile);
    if (!indexFile) return;

    const zip = await JSZip.loadAsync(await this.app.vault.readBinary(zipFile));
    const entries = await this.extractEntriesFromZip(zip);
    const sourceFolderValue: unknown = this.app.metadataCache.getFileCache(indexFile)?.frontmatter?.source_folder;
    const sourceFolder = typeof sourceFolderValue === "string" ? sourceFolderValue : undefined;
    await this.indexer.updateIndex(
      indexFile,
      zipFile.path,
      entries,
      typeof sourceFolder === "string" ? sourceFolder : zipFile.path
    );
  }

  // ==================== Bulk Operations ====================

  private getZipFiles(): TFile[] {
    return this.app.vault.getFiles().filter((f) => f.extension === TEXTPACK_EXTENSION);
  }

  private getIndexFiles(): TFile[] {
    return this.app.vault.getFiles().filter((f) => f.path.endsWith(INDEX_SUFFIX));
  }

  private getZipsWithoutIndex(): TFile[] {
    const indexFiles = this.getIndexFiles();
    const indexedArchives = new Set<string>();

    for (const indexFile of indexFiles) {
      const cache = this.app.metadataCache.getFileCache(indexFile);
      const archivePath: unknown = cache?.frontmatter?.archive_path;
      const archiveValue: unknown = cache?.frontmatter?.archive;
      if (archivePath && typeof archivePath === "string") {
        indexedArchives.add(archivePath);
      } else if (archiveValue && typeof archiveValue === "string") {
        // Try to find the archive by name
        const archiveName = archiveValue;
        const zipFiles = this.getZipFiles();
        for (const zip of zipFiles) {
          if (zip.name === archiveName) {
            indexedArchives.add(zip.path);
          }
        }
      }
    }

    return this.getZipFiles().filter((f) => !indexedArchives.has(f.path));
  }

  async showCreateAllIndexesConfirmation(): Promise<void> {
    const zipsWithoutIndex = this.getZipsWithoutIndex();

    if (zipsWithoutIndex.length === 0) {
      new Notice(t("plugin.bulk.allHaveIndex"));
      return;
    }

    new ConfirmModal(
      this.app,
      t("plugin.bulk.create.title"),
      t("plugin.bulk.create.message"),
      zipsWithoutIndex.map((f) => f.path),
      t("plugin.bulk.create.button", { count: zipsWithoutIndex.length }),
      async () => {
        await this.createAllIndexes(zipsWithoutIndex);
      }
    ).open();
  }

  private async createAllIndexes(zipFiles: TFile[]): Promise<void> {
    let created = 0;
    let failed = 0;

    for (const zipFile of zipFiles) {
      try {
        const data = await this.app.vault.readBinary(zipFile);
        const zip = await JSZip.loadAsync(data);
        const entries = await this.extractEntriesFromZip(zip);

        const indexPath = zipFile.path + ".index.md";
        await this.indexer.createIndex(zipFile.path, indexPath, entries, zipFile.path);
        created++;
      } catch (error) {
        console.error(`Failed to create index for ${zipFile.path}:`, error);
        failed++;
      }
    }

    new Notice(
      failed > 0
        ? t("plugin.bulk.createdWithErrors", { created, failed })
        : t("plugin.bulk.created", { created })
    );
  }

  private async extractEntriesFromZip(zip: JSZip): Promise<{ path: string; isMarkdown: boolean; isPdf?: boolean; content?: string }[]> {
    const entries: { path: string; isMarkdown: boolean; isPdf?: boolean; content?: string }[] = [];

    // Reuse the archive's search index (avoids re-extracting PDF text)
    let storedIndex: Record<string, string> = {};
    const indexEntry = zip.files[SEARCH_INDEX_FILE];
    if (indexEntry) {
      try {
        storedIndex = JSON.parse(await indexEntry.async("string")) as Record<string, string>;
      } catch {
        storedIndex = {};
      }
    }

    for (const [path, entry] of Object.entries(zip.files)) {
      if (entry.dir) continue;
      if (isMetadataFile(path)) continue; // Skip info.json and search index

      const isMarkdown = path.toLowerCase().endsWith(".md");
      const isPdf = path.toLowerCase().endsWith(".pdf");
      let content: string | undefined;

      if (isMarkdown) {
        try {
          content = await entry.async("string");
        } catch {
          // Ignore read errors
        }
      }

      if (isPdf && typeof storedIndex[path] === "string") {
        content = storedIndex[path];
      } else if (isPdf) {
        try {
          const data = await entry.async("arraybuffer");
          content = await extractPdfText(data);
        } catch {
          // Ignore PDF extraction errors
        }
      }

      entries.push({ path, isMarkdown, isPdf, content });
    }

    return entries;
  }

  async showDeleteAllIndexesConfirmation(): Promise<void> {
    const indexFiles = this.getIndexFiles();

    if (indexFiles.length === 0) {
      new Notice(t("plugin.bulk.noIndexFiles"));
      return;
    }

    new ConfirmModal(
      this.app,
      t("plugin.bulk.delete.title"),
      t("plugin.bulk.delete.message"),
      indexFiles.map((f) => f.path),
      t("plugin.bulk.delete.button", { count: indexFiles.length }),
      async () => {
        await this.deleteAllIndexes(indexFiles);
      }
    ).open();
  }

  private async deleteAllIndexes(indexFiles: TFile[]): Promise<void> {
    let deleted = 0;

    for (const file of indexFiles) {
      try {
        await this.app.fileManager.trashFile(file);
        deleted++;
      } catch (error) {
        console.error(`Failed to delete ${file.path}:`, error);
      }
    }

    new Notice(t("plugin.bulk.deleted", { count: deleted }));
  }

  async showRegenerateAllIndexesConfirmation(): Promise<void> {
    const zipFiles = this.getZipFiles();
    const indexFiles = this.getIndexFiles();

    if (zipFiles.length === 0) {
      new Notice(t("plugin.bulk.noArchives"));
      return;
    }

    const message = indexFiles.length > 0
      ? t("plugin.bulk.regenerate.messageExisting", { existing: indexFiles.length, count: zipFiles.length })
      : t("plugin.bulk.regenerate.message", { count: zipFiles.length });

    new ConfirmModal(
      this.app,
      t("plugin.bulk.regenerate.title"),
      message,
      zipFiles.map((f) => f.path),
      t("plugin.bulk.regenerate.button"),
      async () => {
        if (indexFiles.length > 0) {
          await this.deleteAllIndexes(indexFiles);
        }
        await this.createAllIndexes(zipFiles);
      }
    ).open();
  }
}
