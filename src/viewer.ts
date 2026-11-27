import {
  EditableFileView,
  Platform,
  ViewStateResult,
  WorkspaceLeaf,
  TAbstractFile,
  TFile,
  TFolder,
  MarkdownRenderer,
  Component,
  Notice,
  Menu,
  Scope,
  parseYaml,
  setIcon,
} from "obsidian";
import { EditorView } from "@codemirror/view";
import JSZip from "jszip";
import { TEXTPACK_EXTENSION, VIEW_TYPE_TEXTPACK } from "./types";
import { openPdf, extractPdfText, renderPdfPage } from "./pdf";
import {
  INFO_FILE,
  SEARCH_INDEX_FILE,
  TEXT_PREVIEW_MAX_BYTES,
  TEXTPACK_INFO_KEY,
  attachmentFolder,
  attachmentLink,
  compareSearchHits,
  convertToTextBundle,
  declaredSize,
  decodeLinkTarget,
  escapeHtml,
  foldForSearch,
  formatBytes,
  hasTextExtension,
  isConflictingChange,
  isMetadataFile,
  isInFolder,
  isExecutableFile,
  isSafeArchivePath,
  isShowableAsText,
  isTextBundleCompliant,
  listFolders,
  listedFiles,
  matchRanges,
  parentFolder,
  parseSearchQuery,
  pastedFileName,
  pickInitialFile,
  planFolderMove,
  retargetLinks,
  sanitizeFileName,
  searchDocument,
  type SearchHit,
  uniquePath,
  validateName,
} from "./utils";
import { locale, t } from "./i18n";
import { MoveToFolderModal } from "./move-modal";
import { PromptModal } from "./prompt-modal";
import { ArchiveInfoModal } from "./info-modal";
import { VaultFolderModal } from "./vault-folder-modal";

/** dataTransfer type for files dragged inside the archive's file list */
const DRAG_TYPE = "application/x-textpack-path";
import { createMarkdownEditor } from "./editor";
import { ConfirmModal } from "./confirm-modal";
import { appendHighlighted } from "./search-modal";


const AUTOSAVE_DELAY_MS = 10000;

/** Node/Electron modules available in the desktop app (only the parts used here). */
interface DesktopModules {
  fs: typeof import("fs");
  os: typeof import("os");
  nodePath: typeof import("path");
  shell: { showItemInFolder(fullPath: string): void; openPath(path: string): Promise<string> };
}

const SIDEBAR_WIDTH_KEY = "textpack-sidebar-width";
const SIDEBAR_COLLAPSED_KEY = "textpack-sidebar-collapsed";
const PROPERTIES_COLLAPSED_KEY = "textpack-properties-collapsed";
const DEFAULT_SIDEBAR_WIDTH = 250;

export class TextPackView extends EditableFileView {
  private zip: JSZip | null = null;
  private fileContentEl: HTMLElement;
  private sidebarEl: HTMLElement;
  private fileListEl: HTMLElement;
  private searchInput: HTMLInputElement;
  private component: Component;
  private allFiles: string[] = [];
  /** File currently shown in the content area (highlighted in the file list) */
  private activePath: string | null = null;
  private fileContents: Map<string, ArrayBuffer> = new Map();
  private searchIndex: Record<string, string> = {};
  /** Results of the search in the file list (empty when not searching) */
  private searchHits: SearchHit[] = [];
  private searchSelected = 0;
  /** Counter to drop results of an outdated search */
  private searchRun = 0;
  /** Folded text per file (see foldForSearch), reused while the text is unchanged */
  private foldedCache = new Map<string, { text: string; folded: string }>();
  /** Search match in the content that was jumped to last (index of the <mark>) */
  private currentMark = -1;
  private sidebarWidth: number = DEFAULT_SIDEBAR_WIDTH;
  private resizeHandle: HTMLElement;
  private wrapper: HTMLElement;
  private fileCountEl: HTMLElement | null = null;
  /** Shows/hides the file list (set in onOpen) */
  private setSidebarCollapsed: (collapsed: boolean) => void = () => {};
  /** Path inside the archive, appended to Obsidian's breadcrumbs in the view header */
  private innerCrumbsEl: HTMLElement | null = null;
  /** Target of a navigation started inside the archive (recorded in Obsidian's back/forward history) */
  private pendingNavigation: string | null = null;
  private showQueue: Promise<void> = Promise.resolve();
  /** File currently dragged in the file list */
  private draggedPath: string | null = null;
  private draggedIsFolder = false;
  /** Header button "TextBundle-Standard", only visible while the archive isn't compliant */
  private standardBtn: HTMLElement | null = null;

  // Editing state (one Markdown file of the archive at a time)
  private editor: EditorView | null = null;
  private editPath: string | null = null;
  private editBase = ""; // content as last loaded from / saved to the archive
  // content at edit start or last explicit save (Cmd+S); "Abbrechen" returns to it,
  // undoing implicit saves (autosave, app in background) made in between
  private revertBase = "";
  private editText = "";
  private dirtyEl: HTMLElement | null = null;
  private autosaveTimer: number | null = null;
  private savePromise: Promise<boolean> | null = null;
  // mtime of the archive on disk when it was loaded or last saved by this view
  private loadedMtime: number | null = null;
  private onArchiveSaved?: (file: TFile) => Promise<void>;

  constructor(leaf: WorkspaceLeaf, onArchiveSaved?: (file: TFile) => Promise<void>) {
    super(leaf);
    this.component = new Component();
    this.onArchiveSaved = onArchiveSaved;

    // Cmd/Ctrl+S while this view is focused
    this.scope = new Scope(this.app.scope);
    this.scope.register(["Mod"], "s", () => {
      if (!this.editPath) return true;
      void this.saveExplicit();
      return false;
    });
  }

  getViewType(): string {
    return VIEW_TYPE_TEXTPACK;
  }

  getDisplayText(): string {
    return this.file?.basename || t("viewer.title.fallback");
  }

  getIcon(): string {
    return "archive";
  }


  async onOpen(): Promise<void> {
    // EditableFileView: makes the title in Obsidian's view header renamable by clicking
    await super.onOpen();
    this.component.load();

    // Load saved sidebar width
    this.sidebarWidth = this.loadSidebarWidth();

    const container = this.containerEl.children[1] as HTMLElement;
    container.empty();
    container.addClass("textpack-view-container");

    // Create header with toggle and title
    const headerEl = container.createDiv({ cls: "textpack-header" });

    const toggleBtn = headerEl.createDiv({ cls: "textpack-sidebar-toggle" });
    toggleBtn.createSpan({ text: "☰" });
    this.fileCountEl = toggleBtn.createSpan({ cls: "textpack-file-count" });
    toggleBtn.setAttribute("aria-label", t("viewer.header.toggleSidebar"));

    // Archive title: click to rename (same as clicking the title in Obsidian's view header)
    const archiveTitle = headerEl.createEl("h4", {
      cls: "textpack-header-title textpack-renamable",
      attr: { "aria-label": t("viewer.header.renameHint") },
    });
    archiveTitle.addEventListener("click", () => this.setEphemeralState({ rename: "start" }));

    // Path of the shown file inside the archive ("/ assets / Hotelbuchung.pdf"), folders clickable
    this.innerCrumbsEl = headerEl.createSpan({ cls: "textpack-inner-breadcrumbs" });

    this.standardBtn = headerEl.createEl("button", {
      cls: "textpack-header-btn textpack-standard-btn",
      attr: { "aria-label": t("viewer.header.standardBtnLabel") },
    });
    setIcon(this.standardBtn.createSpan(), "package-check");
    this.standardBtn.createSpan({ text: t("viewer.header.standardBtn") });
    this.standardBtn.hide();
    this.standardBtn.addEventListener("click", () => void this.makeTextBundleCompliant());

    this.wrapper = container.createDiv({ cls: "textpack-wrapper" });
    const setCollapsed = (collapsed: boolean) => {
      this.wrapper.toggleClass("sidebar-collapsed", collapsed);
      container.toggleClass("sidebar-collapsed", collapsed); // controls the file count badge
    };
    this.setSidebarCollapsed = (collapsed: boolean) => {
      setCollapsed(collapsed);
      this.saveSidebarCollapsed(collapsed);
    };
    setCollapsed(this.loadSidebarCollapsed());

    toggleBtn.addEventListener("click", () => {
      const collapsed = !this.wrapper.hasClass("sidebar-collapsed");
      setCollapsed(collapsed);
      this.saveSidebarCollapsed(collapsed);
    });

    // Create sidebar and content area
    this.sidebarEl = this.wrapper.createDiv({ cls: "textpack-sidebar" });
    this.sidebarEl.setCssProps({ "--textpack-sidebar-width": `${this.sidebarWidth}px` });

    // Add resize handle
    this.resizeHandle = this.wrapper.createDiv({ cls: "textpack-resize-handle" });
    this.setupResizeHandle();

    this.fileContentEl = this.wrapper.createDiv({ cls: "textpack-content" });

    // Same line width as Obsidian's editor ("Lesbare Zeilenlänge" setting)
    this.updateReadableLineWidth();
    this.registerEvent(this.app.workspace.on("css-change", () => this.updateReadableLineWidth()));
    this.registerEvent(this.app.workspace.on("layout-change", () => this.updateReadableLineWidth()));

    // Right-click on selected text: "Kopieren" (Obsidian shows no native menu here)
    this.registerDomEvent(this.fileContentEl, "contextmenu", (e: MouseEvent) => {
      if (this.editPath) return; // the editor handles its own selection
      const text = window.getSelection()?.toString() ?? "";
      if (!text) return;
      e.preventDefault();
      const menu = new Menu();
      menu.addItem((item) =>
        item
          .setTitle(t("viewer.menu.copy"))
          .setIcon("copy")
          .onClick(() => {
            navigator.clipboard.writeText(text).catch(() => new Notice(t("viewer.notice.copyFailed")));
          })
      );
      menu.showAtMouseEvent(e);
    });

    // Save edits when the app goes to the background (mobile) or quits (desktop)
    this.registerDomEvent(activeDocument, "visibilitychange", () => {
      if (activeDocument.visibilityState === "hidden") void this.saveEdits();
    });
    this.registerEvent(
      this.app.workspace.on("quit", (tasks) => tasks.add(() => this.saveEdits()))
    );

  }

  /** true/false setting remembered per device (app local storage) */
  private loadFlag(key: string): boolean {
    try {
      return this.app.loadLocalStorage(key) === true;
    } catch {
      return false; // local storage not available
    }
  }

  private saveFlag(key: string, value: boolean): void {
    try {
      this.app.saveLocalStorage(key, value);
    } catch {
      // local storage not available
    }
  }

  // File list shown/hidden is remembered per device (like the width)
  private loadSidebarCollapsed(): boolean {
    return this.loadFlag(SIDEBAR_COLLAPSED_KEY);
  }

  private saveSidebarCollapsed(collapsed: boolean): void {
    this.saveFlag(SIDEBAR_COLLAPSED_KEY, collapsed);
  }

  private loadSidebarWidth(): number {
    try {
      const saved: unknown = this.app.loadLocalStorage(SIDEBAR_WIDTH_KEY);
      if (typeof saved === "number" && saved >= 150 && saved <= 600) {
        return saved;
      }
    } catch {
      // local storage not available
    }
    return DEFAULT_SIDEBAR_WIDTH;
  }

  private saveSidebarWidth(width: number): void {
    try {
      this.app.saveLocalStorage(SIDEBAR_WIDTH_KEY, width);
    } catch {
      // local storage not available
    }
  }

  private setupResizeHandle(): void {
    let isResizing = false;
    let startX = 0;
    let startWidth = 0;

    const onMouseMove = (e: MouseEvent) => {
      if (!isResizing) return;

      const delta = e.clientX - startX;
      let newWidth = startWidth + delta;

      // Constrain width
      newWidth = Math.max(150, Math.min(600, newWidth));

      this.sidebarWidth = newWidth;
      this.sidebarEl.setCssProps({ "--textpack-sidebar-width": `${newWidth}px` });
      this.updateTogglePosition();
    };

    const onMouseUp = () => {
      if (isResizing) {
        isResizing = false;
        activeDocument.body.removeClass("textpack-resizing");
        this.saveSidebarWidth(this.sidebarWidth);
      }
      activeDocument.removeEventListener("mousemove", onMouseMove);
      activeDocument.removeEventListener("mouseup", onMouseUp);
    };

    this.resizeHandle.addEventListener("mousedown", (e: MouseEvent) => {
      e.preventDefault();
      isResizing = true;
      startX = e.clientX;
      startWidth = this.sidebarWidth;
      activeDocument.body.addClass("textpack-resizing");
      activeDocument.addEventListener("mousemove", onMouseMove);
      activeDocument.addEventListener("mouseup", onMouseUp);
    });
  }

  private updateTogglePosition(): void {
    // Toggle button is now in header, no position update needed
  }

  private toggleAllFolders(collapse: boolean): void {
    const folders = this.fileListEl.querySelectorAll(".textpack-tree-folder");
    folders.forEach((folder) => {
      folder.toggleClass("is-collapsed", collapse);
    });
  }

  private showFileContextMenu(e: MouseEvent, filepath: string): void {
    const menu = new Menu();

    menu.addItem((item) => {
      item.setTitle(t("viewer.menu.rename"))
        .setIcon("pencil")
        .onClick(() => {
          const fileEl = (e.target as HTMLElement).closest(".textpack-tree-file");
          const nameSpan = fileEl?.querySelector(".textpack-file-name") as HTMLElement;
          if (nameSpan) {
            this.showRenameDialog(filepath, nameSpan);
          }
        });
    });

    menu.addItem((item) => {
      item.setTitle(t("viewer.menu.moveTo"))
        .setIcon("folder-input")
        .onClick(() => this.showMoveDialog(filepath));
    });

    menu.addSeparator();
    menu.addItem((item) =>
      item.setTitle(t("viewer.menu.copyToVault")).setIcon("copy").onClick(() => this.copyToVault(filepath))
    );
    if (/\.(md|txt)$/i.test(filepath)) {
      menu.addItem((item) =>
        item.setTitle(t("viewer.menu.copyText")).setIcon("clipboard-copy").onClick(() => void this.copyFileText(filepath))
      );
    }
    if (this.desktopModules()) {
      menu.addItem((item) =>
        item.setTitle(t("viewer.menu.exportDownloads")).setIcon("download").onClick(() => void this.exportToDownloads(filepath))
      );
      menu.addItem((item) =>
        item
          .setTitle(t("viewer.menu.openDefaultApp"))
          .setIcon("external-link")
          .onClick(() => void this.openWithDefaultApp(filepath))
      );
    }
    menu.addSeparator();

    menu.addItem((item) => {
      item.setTitle(t("viewer.menu.delete"))
        .setIcon("trash")
        .onClick(() => this.deleteFileFromArchive(filepath));
    });

    menu.showAtMouseEvent(e);
  }

  /** "Neue Notiz", "Neuer Ordner", "Dateien hinzufügen …" for a folder ("" = top level). */
  private addCreateItems(menu: Menu, folder: string): void {
    menu.addItem((item) =>
      item.setTitle(t("viewer.menu.newNote")).setIcon("file-plus").onClick(() => void this.createNote(folder))
    );
    menu.addItem((item) =>
      item.setTitle(t("viewer.menu.newFolder")).setIcon("folder-plus").onClick(() => void this.createFolder(folder))
    );
    menu.addItem((item) =>
      item.setTitle(t("viewer.menu.addFiles")).setIcon("paperclip").onClick(() => this.pickFilesToAdd(folder))
    );
  }

  private showFolderContextMenu(e: MouseEvent, folder: string): void {
    const menu = new Menu();
    this.addCreateItems(menu, folder);
    menu.addSeparator();
    menu.addItem((item) =>
      item.setTitle(t("viewer.menu.rename")).setIcon("pencil").onClick(() => void this.renameFolder(folder))
    );
    menu.addItem((item) =>
      item.setTitle(t("viewer.menu.moveTo")).setIcon("folder-input").onClick(() => this.showFolderMoveDialog(folder))
    );
    menu.addItem((item) =>
      item.setTitle(t("viewer.menu.delete")).setIcon("trash").onClick(() => void this.deleteFolder(folder))
    );
    menu.addSeparator();
    menu.addItem((item) =>
      item.setTitle(t("viewer.menu.expandAll")).setIcon("chevrons-down-up").onClick(() => this.toggleAllFolders(false))
    );
    menu.addItem((item) =>
      item.setTitle(t("viewer.menu.collapseAll")).setIcon("chevrons-up-down").onClick(() => this.toggleAllFolders(true))
    );
    menu.showAtMouseEvent(e);
  }

  private showEmptyAreaContextMenu(e: MouseEvent): void {
    const menu = new Menu();
    this.addCreateItems(menu, "");
    menu.addSeparator();

    menu.addItem((item) => {
      item.setTitle(t("viewer.menu.expandAll"))
        .setIcon("chevrons-down-up")
        .onClick(() => this.toggleAllFolders(false));
    });

    menu.addItem((item) => {
      item.setTitle(t("viewer.menu.collapseAll"))
        .setIcon("chevrons-up-down")
        .onClick(() => this.toggleAllFolders(true));
    });

    menu.addSeparator();

    menu.addItem((item) => {
      item.setTitle(t("viewer.menu.rebuildIndex"))
        .setIcon("refresh-cw")
        .onClick(() => this.rebuildSearchIndex());
    });

    menu.showAtMouseEvent(e);
  }

  private async deleteFileFromArchive(filepath: string): Promise<void> {
    if (!this.zip || !this.file) return;
    if (!(await this.stopEditing())) return;

    const filename = filepath.split("/").pop() || filepath;

    // Confirm deletion
    const confirmed = await ConfirmModal.ask(
      this.app,
      t("viewer.menu.delete"),
      t("viewer.confirm.deleteFile", { name: filename }),
      [filepath],
      t("viewer.menu.delete")
    );
    if (!confirmed) return;

    const notice = new Notice(t("viewer.notice.deletingFile"), 0);

    try {
      // Remove file from zip
      this.zip.remove(filepath);

      // Remove from search index
      if (this.searchIndex[filepath]) {
        delete this.searchIndex[filepath];
        this.zip.file("_search_index.json", JSON.stringify(this.searchIndex));
      }

      // Save the archive
      if (!(await this.persistZip())) {
        notice.hide();
        await this.reloadFromDisk();
        return;
      }

      // Refresh view
      this.allFiles = this.getAllFiles();
      this.render();

      notice.hide();
      new Notice(t("viewer.notice.deleted", { name: filename }));
    } catch (e) {
      notice.hide();
      console.error("TextPack: Delete failed:", e);
      new Notice(t("viewer.notice.deleteFailed"));
    }
  }

  private showRenameDialog(oldPath: string, nameSpan: HTMLElement): void {
    const oldName = oldPath.split("/").pop() || oldPath;
    const dir = oldPath.includes("/") ? oldPath.substring(0, oldPath.lastIndexOf("/") + 1) : "";

    // Replace name span with input
    const input = createEl("input", { type: "text", cls: "textpack-rename-input" });
    input.value = oldName;
    nameSpan.replaceWith(input);
    input.focus();
    input.select();

    const doRename = async () => {
      const newName = input.value.trim();
      if (newName && newName !== oldName) {
        const newPath = dir + newName;
        await this.renameFileInArchive(oldPath, newPath);
      } else {
        // Restore original name
        const newSpan = createSpan({ cls: "textpack-file-name", text: oldName });
        input.replaceWith(newSpan);
      }
    };

    input.addEventListener("blur", () => void doRename());
    input.addEventListener("keydown", (e) => {
      if (e.key === "Enter") {
        e.preventDefault();
        input.blur();
      } else if (e.key === "Escape") {
        input.value = oldName; // Reset to trigger restore
        input.blur();
      }
    });
  }

  private async renameFileInArchive(oldPath: string, newPath: string): Promise<void> {
    await this.relocate([[oldPath, newPath]], {
      showPath: newPath,
      message:
        parentFolder(oldPath) === parentFolder(newPath)
          ? t("viewer.notice.renamed", { from: oldPath.split("/").pop() ?? oldPath, to: newPath.split("/").pop() ?? newPath })
          : t("viewer.notice.movedTo", { folder: parentFolder(newPath) || t("viewer.topLevel") }),
    });
  }

  /**
   * Moves/renames files inside the archive ([old path, new path] pairs) and points all links
   * to the new paths. With `folder`, the (possibly empty) folder entries are moved along.
   */
  private async relocate(
    pairs: [string, string][],
    options: { message: string; showPath?: string; folder?: [string, string] }
  ): Promise<boolean> {
    if (!this.zip || !this.file) return false;
    if (!(await this.stopEditing())) {
      this.render();
      return false;
    }
    const zip = this.zip;

    const movedFrom = new Set(pairs.map(([from]) => from));
    const clashes = pairs.filter(([, to]) => zip.files[to] && !movedFrom.has(to)).map(([, to]) => to);
    if (clashes.length > 0) {
      new Notice(t("viewer.notice.alreadyExistsList", { names: clashes.join(", ") }));
      this.render(this.activePath ?? undefined);
      return false;
    }

    const notice = new Notice(t("viewer.notice.moving"), 0);
    try {
      const contents = await Promise.all(pairs.map(([from]) => zip.files[from].async("arraybuffer")));
      for (const [from] of pairs) zip.remove(from);
      pairs.forEach(([, to], i) => zip.file(to, contents[i]));

      if (options.folder) {
        const [oldFolder, newFolder] = options.folder;
        const dirs = Object.keys(zip.files).filter((k) => zip.files[k].dir && isInFolder(k, oldFolder));
        for (const dir of dirs) {
          const rest = dir.substring(oldFolder.length + 1).replace(/\/+$/, "");
          if (rest) zip.folder(`${newFolder}/${rest}`);
        }
        zip.folder(newFolder);
        zip.remove(oldFolder); // only the (now empty) folder entries are left there
      }

      for (const [from, to] of pairs) {
        if (this.searchIndex[from] !== undefined) {
          this.searchIndex[to] = this.searchIndex[from];
          delete this.searchIndex[from];
        }
      }

      // Point the links in all Markdown files to the new paths
      for (const [path, entry] of Object.entries(zip.files)) {
        if (entry.dir || !path.toLowerCase().endsWith(".md")) continue;
        try {
          const content = await entry.async("string");
          const updated = pairs.reduce((text, [from, to]) => retargetLinks(text, from, to), content);
          if (updated !== content) {
            zip.file(path, updated);
            if (this.searchIndex[path] !== undefined) this.searchIndex[path] = updated;
          }
        } catch {
          // Skip files that can't be read as text
        }
      }
      zip.file(SEARCH_INDEX_FILE, JSON.stringify(this.searchIndex));

      if (!(await this.persistZip())) {
        notice.hide();
        await this.reloadFromDisk();
        return false;
      }

      const active = pairs.find(([from]) => from === this.activePath)?.[1] ?? this.activePath ?? undefined;
      this.allFiles = this.getAllFiles();
      this.render(options.showPath ?? active);
      notice.hide();
      new Notice(options.message);
      return true;
    } catch (e) {
      notice.hide();
      console.error("TextPack: move failed:", e);
      new Notice(t("viewer.notice.moveFailed"));
      await this.reloadFromDisk();
      return false;
    }
  }

  /** Moves a folder (with everything in it) into `targetParent` ("" = top level), optionally renaming it. */
  private async moveFolderInArchive(folder: string, targetParent: string, newName?: string): Promise<void> {
    const name = newName ?? (folder.split("/").pop() || folder);
    const newFolder = targetParent ? `${targetParent}/${name}` : name;
    if (newFolder === folder) return;
    if (this.getAllFolders().includes(newFolder) || this.allFiles.includes(newFolder)) {
      new Notice(t("viewer.notice.alreadyExists", { name: newFolder }));
      return;
    }
    const pairs = planFolderMove(this.allFiles, folder, newFolder);
    if (!pairs) {
      new Notice(t("viewer.notice.folderIntoSelf"));
      return;
    }
    await this.relocate(pairs, {
      folder: [folder, newFolder],
      message: newName
        ? t("viewer.notice.folderRenamed", { name: newName })
        : t("viewer.notice.movedTo", { folder: targetParent || t("viewer.topLevel") }),
    });
  }

  private async renameFolder(folder: string): Promise<void> {
    const oldName = folder.split("/").pop() || folder;
    const input = await PromptModal.ask(this.app, t("viewer.renameFolder.title"), oldName, t("viewer.menu.rename"));
    if (input === null) return;
    const name = validateName(input);
    if (!name) {
      new Notice(t("viewer.notice.invalidName"));
      return;
    }
    if (name !== oldName) await this.moveFolderInArchive(folder, parentFolder(folder), name);
  }

  private showFolderMoveDialog(folder: string): void {
    const targets = this.getAllFolders().filter((f) => f !== folder && !isInFolder(f, folder));
    new MoveToFolderModal(this.app, targets, parentFolder(folder), (target) => {
      void this.moveFolderInArchive(folder, target);
    }).open();
  }

  private async deleteFolder(folder: string): Promise<void> {
    if (!this.zip) return;
    if (!(await this.stopEditing())) return;
    const files = this.allFiles.filter((p) => isInFolder(p, folder));
    const ok = await ConfirmModal.ask(
      this.app,
      t("viewer.deleteFolder.title"),
      files.length > 0
        ? files.length === 1
          ? t("viewer.deleteFolder.withOneFile", { folder })
          : t("viewer.deleteFolder.withFiles", { folder, count: files.length })
        : t("viewer.deleteFolder.empty", { folder }),
      files,
      t("viewer.menu.delete")
    );
    if (!ok) return;

    this.zip.remove(folder); // removes the folder with everything inside
    for (const p of files) delete this.searchIndex[p];
    this.zip.file(SEARCH_INDEX_FILE, JSON.stringify(this.searchIndex));
    if (!(await this.persistZip())) {
      await this.reloadFromDisk();
      return;
    }
    this.allFiles = this.getAllFiles();
    this.render(this.activePath && !isInFolder(this.activePath, folder) ? this.activePath : undefined);
    new Notice(t("viewer.notice.folderDeleted", { folder }));
  }

  /** New (empty) folder in `parent` ("" = top level). */
  private async createFolder(parent: string): Promise<void> {
    if (!this.zip) return;
    const input = await PromptModal.ask(
      this.app,
      t("viewer.menu.newFolder"),
      "",
      t("viewer.prompt.create"),
      parent ? t("viewer.prompt.inFolder", { folder: parent }) : undefined
    );
    if (input === null) return;
    const name = validateName(input);
    if (!name) {
      new Notice(t("viewer.notice.invalidName"));
      return;
    }
    const path = parent ? `${parent}/${name}` : name;
    if (this.getAllFolders().includes(path) || this.zip.files[path]) {
      new Notice(t("viewer.notice.alreadyExists", { name: path }));
      return;
    }
    if (!(await this.stopEditing())) return;
    this.zip.folder(path);
    if (!(await this.persistZip())) {
      await this.reloadFromDisk();
      return;
    }
    this.render(this.activePath ?? undefined);
    new Notice(t("viewer.notice.folderCreated", { path }));
  }

  /** New empty Markdown note in `parent`, opened in the editor right away. */
  private async createNote(parent: string): Promise<void> {
    if (!this.zip) return;
    const input = await PromptModal.ask(
      this.app,
      t("viewer.menu.newNote"),
      t("viewer.newNote.defaultName"),
      t("viewer.prompt.create"),
      parent ? t("viewer.prompt.inFolder", { folder: parent }) : undefined
    );
    if (input === null) return;
    const name = validateName(input.replace(/\.md$/i, ""));
    if (!name) {
      new Notice(t("viewer.notice.invalidName"));
      return;
    }
    const path = `${parent ? `${parent}/` : ""}${name}.md`;
    if (this.zip.files[path]) {
      new Notice(t("viewer.notice.alreadyExists", { name: path }));
      return;
    }
    if (!(await this.stopEditing())) return;
    this.zip.file(path, "");
    this.searchIndex[path] = "";
    this.zip.file(SEARCH_INDEX_FILE, JSON.stringify(this.searchIndex));
    if (!(await this.persistZip())) {
      await this.reloadFromDisk();
      return;
    }
    this.allFiles = this.getAllFiles();
    this.render(path);
    await this.startEditing(path);
  }

  /** "Dateien hinzufügen …": file picker (also works on mobile). */
  private pickFilesToAdd(folder: string): void {
    const input = createEl("input", { type: "file" });
    input.multiple = true;
    const onChange = async () => {
      const files = Array.from(input.files ?? []);
      const items = await Promise.all(files.map(async (f) => ({ name: f.name, data: await f.arrayBuffer() })));
      await this.addFiles(folder, items);
    };
    input.addEventListener("change", () => void onChange());
    input.click();
  }

  /** Files dropped from the Finder or from Obsidian's file explorer. */
  private async addDroppedFiles(e: DragEvent, folder: string): Promise<void> {
    const dropped = Array.from(e.dataTransfer?.files ?? []);
    if (dropped.length > 0) {
      const items = await Promise.all(dropped.map(async (f) => ({ name: f.name, data: await f.arrayBuffer() })));
      await this.addFiles(folder, items);
      return;
    }
    const draggable = this.obsidianDraggable();
    const vaultFiles = (draggable?.files ?? (draggable?.file ? [draggable.file] : [])).filter(
      (f): f is TFile => f instanceof TFile
    );
    if (vaultFiles.length === 0) {
      new Notice(t("viewer.notice.onlyFilesDropped"));
      return;
    }
    const items = await Promise.all(
      vaultFiles.map(async (f) => ({ name: f.name, data: await this.app.vault.readBinary(f) }))
    );
    await this.addFiles(folder, items);
  }

  /** Adds files to the archive (copies; the originals stay where they are) and shows the first one. */
  private async addFiles(folder: string, items: { name: string; data: ArrayBuffer }[]): Promise<void> {
    if (!this.zip || items.length === 0) return;
    if (!(await this.stopEditing())) return;
    const added = await this.storeFiles(folder, items);
    if (!added) return;
    this.allFiles = this.getAllFiles();
    this.render(added[0]);
  }

  /**
   * Writes files into `folder` of the archive and saves it. Same names get " (2)";
   * text and PDFs go into the search index. Returns the new paths, or null on failure.
   */
  private async storeFiles(folder: string, items: { name: string; data: ArrayBuffer }[]): Promise<string[] | null> {
    if (!this.zip || items.length === 0) return null;
    const zip = this.zip;
    const notice = new Notice(
      items.length === 1
        ? t("viewer.notice.addingOne")
        : t("viewer.notice.addingMany", { count: items.length }),
      0
    );

    try {
      const added: string[] = [];
      for (const item of items) {
        const name = sanitizeFileName(item.name);
        const path = uniquePath(folder ? `${folder}/${name}` : name, (p) => !!zip.files[p]);
        zip.file(path, item.data);
        added.push(path);

        const ext = path.split(".").pop()?.toLowerCase();
        if (ext === "md" || ext === "txt") {
          this.searchIndex[path] = new TextDecoder().decode(item.data);
        } else if (ext === "pdf") {
          try {
            this.searchIndex[path] = await extractPdfText(item.data.slice(0));
          } catch (e) {
            console.error("TextPack: Failed to extract PDF text:", path, e);
          }
        }
      }
      zip.file(SEARCH_INDEX_FILE, JSON.stringify(this.searchIndex));

      if (!(await this.persistZip())) {
        notice.hide();
        if (!this.editPath) await this.reloadFromDisk();
        return null;
      }
      notice.hide();
      new Notice(
        added.length === 1
          ? t("viewer.notice.addedOne", { name: added[0] })
          : t("viewer.notice.addedMany", { count: added.length })
      );
      return added;
    } catch (e) {
      notice.hide();
      console.error("TextPack: adding files failed:", e);
      new Notice(t("viewer.notice.addFailed"));
      if (!this.editPath) await this.reloadFromDisk();
      return null;
    }
  }

  // ==================== Copy / export single files ====================

  private async readArchiveFile(path: string): Promise<ArrayBuffer | null> {
    const entry = this.zip?.files[path];
    if (!entry || entry.dir) return null;
    return entry.async("arraybuffer");
  }

  /** "In den Tresor kopieren …": a copy of the file in a folder of the vault (the archive's folder first). */
  private copyToVault(path: string): void {
    const suggested = this.file?.parent ?? null;
    new VaultFolderModal(this.app, suggested, (folder) => void this.copyToVaultFolder(path, folder)).open();
  }

  private async copyToVaultFolder(path: string, folder: TFolder): Promise<void> {
    const data = await this.readArchiveFile(path);
    if (!data) return;
    const name = path.split("/").pop() || path;
    const base = folder.isRoot() ? name : `${folder.path}/${name}`;
    const target = uniquePath(base, (p) => this.app.vault.getAbstractFileByPath(p) !== null);
    try {
      await this.app.vault.createBinary(target, data);
      new Notice(t("viewer.notice.copiedTo", { path: target }));
    } catch (e) {
      console.error("TextPack: copy to vault failed:", e);
      new Notice(t("viewer.notice.copyFailed"));
    }
  }

  /** Text of a Markdown/text file to the clipboard. */
  private async copyFileText(path: string): Promise<void> {
    const entry = this.zip?.files[path];
    if (!entry) return;
    await navigator.clipboard.writeText(await entry.async("string"));
    new Notice(t("viewer.notice.textCopied"));
  }

  /** Node/Electron modules (desktop app only). */
  private desktopModules(): DesktopModules | null {
    if (!Platform.isDesktopApp) return null;
    const req = (activeWindow as unknown as { require?: (id: string) => unknown }).require;
    if (typeof req !== "function") return null;
    try {
      return {
        fs: req("fs") as DesktopModules["fs"],
        os: req("os") as DesktopModules["os"],
        nodePath: req("path") as DesktopModules["nodePath"],
        shell: (req("electron") as { shell: DesktopModules["shell"] }).shell,
      };
    } catch {
      return null;
    }
  }

  /** Writes the file to a free name in `dir` (on disk) and returns the full path. */
  private async writeToDisk(path: string, dir: string): Promise<string | null> {
    const mods = this.desktopModules();
    const data = await this.readArchiveFile(path);
    if (!mods || !data) return null;
    await mods.fs.promises.mkdir(dir, { recursive: true });
    const name = sanitizeFileName(path.split("/").pop() || path); // no "..\\" tricks on Windows
    const target = uniquePath(mods.nodePath.join(dir, name), (p) => mods.fs.existsSync(p));
    await mods.fs.promises.writeFile(target, new Uint8Array(data));
    return target;
  }

  /** "Exportieren": into the Downloads folder, then shown in the Finder / Explorer. */
  private async exportToDownloads(path: string): Promise<void> {
    const mods = this.desktopModules();
    if (!mods) return;
    try {
      const target = await this.writeToDisk(path, mods.nodePath.join(mods.os.homedir(), "Downloads"));
      if (!target) return;
      mods.shell.showItemInFolder(target);
      new Notice(t("viewer.notice.exportedTo", { path: target }));
    } catch (e) {
      console.error("TextPack: export failed:", e);
      new Notice(t("viewer.notice.exportFailed"));
    }
  }

  /** "Mit Standard-App öffnen": temporary copy, opened by the system (e.g. Preview for PDFs). */
  private async openWithDefaultApp(path: string): Promise<void> {
    const mods = this.desktopModules();
    if (!mods) return;
    // Files the system would execute instead of view: ask first (archives may come from others)
    if (isExecutableFile(path)) {
      const name = path.split("/").pop() || path;
      const ok = await ConfirmModal.ask(
        this.app,
        t("viewer.openExternal.riskyTitle"),
        t("viewer.openExternal.riskyMessage", { name }),
        [path],
        t("viewer.openExternal.riskyConfirm")
      );
      if (!ok) return;
    }
    try {
      const target = await this.writeToDisk(path, mods.nodePath.join(mods.os.tmpdir(), "textpack"));
      if (!target) return;
      const error = await mods.shell.openPath(target);
      if (error) new Notice(t("viewer.notice.openFailedWith", { error }));
    } catch (e) {
      console.error("TextPack: open externally failed:", e);
      new Notice(t("viewer.notice.openFailed"));
    }
  }

  // ==================== Archive info ====================

  private async showArchiveInfo(): Promise<void> {
    if (!this.zip || !this.file) return;
    const infoEntry = this.zip.files[INFO_FILE];
    const infoRaw = infoEntry ? await infoEntry.async("string") : null;
    let info: Record<string, unknown> | null = null;
    if (infoRaw !== null) {
      try {
        const parsed: unknown = JSON.parse(infoRaw);
        if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) info = parsed as Record<string, unknown>;
      } catch {
        info = null;
      }
    }
    new ArchiveInfoModal(this.app, {
      path: this.file.path,
      size: formatBytes(this.file.stat.size, locale()),
      modified: new Date(this.file.stat.mtime).toLocaleString(locale()),
      fileCount: this.allFiles.length,
      folderCount: this.getAllFolders().length,
      standard: isTextBundleCompliant(this.allFiles),
      indexEntries: Object.keys(this.searchIndex).length,
      info,
      infoRaw,
    }).open();
  }

  // ==================== Attachments in the editor ====================

  /** Accept drops in the editor: files from the archive's list, the Finder or Obsidian's file explorer. */
  private editorAcceptsDrop(e: DragEvent): boolean {
    return (this.draggedPath !== null && !this.draggedIsFolder) || this.hasExternalFiles(e);
  }

  /** Drop into the editor: insert links (files of the archive) or add the files as attachments first. */
  private handleEditorDrop(e: DragEvent, pos: number, notePath: string): boolean {
    // A file from the archive's own file list: just link it
    if (this.draggedPath !== null) {
      const path = this.draggedIsFolder ? null : this.draggedPath;
      this.draggedPath = null;
      if (!path) return false;
      e.preventDefault();
      this.insertAttachmentLinks([path], pos, notePath);
      return true;
    }

    const dropped = Array.from(e.dataTransfer?.files ?? []);
    const vaultFiles = dropped.length > 0 ? [] : this.draggedVaultFiles();
    if (dropped.length === 0 && vaultFiles.length === 0) return false;
    e.preventDefault();

    void (async () => {
      const items =
        dropped.length > 0
          ? await Promise.all(dropped.map(async (f) => ({ name: f.name, data: await f.arrayBuffer() })))
          : await Promise.all(vaultFiles.map(async (f) => ({ name: f.name, data: await this.app.vault.readBinary(f) })));
      const added = await this.addAttachments(items, notePath);
      if (added) this.insertAttachmentLinks(added, pos, notePath);
    })();
    return true;
  }

  /** Paste into the editor: files/screenshots become attachments, plain text is pasted as usual. */
  private handleEditorPaste(e: ClipboardEvent, pos: number, notePath: string): boolean {
    const files = Array.from(e.clipboardData?.files ?? []);
    if (files.length === 0) return false;
    e.preventDefault();
    void (async () => {
      const now = new Date();
      const items = await Promise.all(
        files.map(async (f) => ({ name: pastedFileName(f.name || "image.png", now), data: await f.arrayBuffer() }))
      );
      const added = await this.addAttachments(items, notePath);
      if (added) this.insertAttachmentLinks(added, pos, notePath);
    })();
    return true;
  }

  /** Files dragged from Obsidian's file explorer (no folders). */
  private draggedVaultFiles(): TFile[] {
    const draggable = this.obsidianDraggable();
    return (draggable?.files ?? (draggable?.file ? [draggable.file] : [])).filter((f): f is TFile => f instanceof TFile);
  }

  /** Stores attachments next to the note (assets/ in TextBundles) without leaving the editor. */
  private async addAttachments(items: { name: string; data: ArrayBuffer }[], notePath: string): Promise<string[] | null> {
    const folder = attachmentFolder(notePath, isTextBundleCompliant(this.allFiles));
    const added = await this.storeFiles(folder, items);
    if (added) this.refreshFileList();
    return added;
  }

  private insertAttachmentLinks(paths: string[], pos: number, notePath: string): void {
    if (!this.editor || this.editPath !== notePath) return;
    const standard = notePath === "text.md";
    const text = paths.map((p) => attachmentLink(p, standard)).join("\n");
    const at = Math.min(pos, this.editor.state.doc.length);
    this.editor.dispatch({ changes: { from: at, insert: text }, selection: { anchor: at + text.length } });
    this.editor.focus();
  }

  /** Re-renders only the file list (keeps the content area, e.g. an open editor). */
  private refreshFileList(): void {
    this.allFiles = this.getAllFiles();
    if (!this.searchInput?.value) this.renderFileList(this.allFiles, this.getAllFolders());
    else void this.filterFiles();
    this.fileCountEl?.setText(String(this.allFiles.length));
    this.standardBtn?.toggle(this.allFiles.length > 0 && !isTextBundleCompliant(this.allFiles));
  }

  /** Moves a file into another folder of the archive ("" = top level); links are adjusted. */
  private async moveFileInArchive(filepath: string, folder: string): Promise<void> {
    const name = filepath.split("/").pop() || filepath;
    const newPath = folder ? `${folder}/${name}` : name;
    if (newPath === filepath) return;
    await this.renameFileInArchive(filepath, newPath);
  }

  private showMoveDialog(filepath: string): void {
    new MoveToFolderModal(this.app, listFolders(this.allFiles), parentFolder(filepath), (folder) => {
      void this.moveFileInArchive(filepath, folder);
    }).open();
  }

  async onClose(): Promise<void> {
    await this.stopEditing();
    this.component.unload();
  }

  // FileView: Obsidian loads the archive via setState/openFile and builds the
  // tab menu (rename, delete, reveal in explorer, show in Finder, copy path, ...)
  canAcceptExtension(extension: string): boolean {
    return extension === TEXTPACK_EXTENSION;
  }

  /**
   * Tab menu / "more options": EditableFileView already adds rename, delete and the
   * "file-menu" entries (reveal in file explorer, show in Finder, copy path, "Restore archive", ...).
   */
  onPaneMenu(menu: Menu, source: string): void {
    super.onPaneMenu(menu, source);
    if (!this.file) return;
    menu.addItem((item) =>
      item
        .setSection("info")
        .setTitle(t("viewer.menu.archiveInfo"))
        .setIcon("info")
        .onClick(() => void this.showArchiveInfo())
    );
    menu.addItem((item) =>
      item
        .setSection("action")
        .setTitle(t("viewer.menu.rebuildIndex"))
        .setIcon("refresh-cw")
        .onClick(() => void this.rebuildSearchIndex())
    );
    if (this.allFiles.length > 0) {
      const standard = isTextBundleCompliant(this.allFiles);
      menu.addItem((item) =>
        item
          .setSection("action")
          .setTitle(standard ? t("viewer.menu.refreshStandard") : t("viewer.menu.convertStandard"))
          .setIcon(standard ? "refresh-cw" : "package-check")
          .onClick(() => void this.makeTextBundleCompliant())
      );
    }
  }

  /**
   * Converts the archive to the TextBundle standard (text.md + assets/) so other apps
   * (Bear, iA Writer, Ulysses, ...) can open it. See convertToTextBundle in utils.ts.
   */
  private async makeTextBundleCompliant(): Promise<void> {
    if (!this.zip || !this.file) return;
    if (!(await this.stopEditing())) return;

    const zip = this.zip;
    const paths = this.getAllFiles();
    const markdown: Record<string, string> = {};
    for (const p of paths) {
      if (p.toLowerCase().endsWith(".md")) markdown[p] = await zip.files[p].async("string");
    }
    const refresh = isTextBundleCompliant(paths); // already converted: only update links and the file list
    // When refreshing, links to the old name of text.md (e.g. "USA (2024).md") point to text.md
    let aliases: [string, string][] = [];
    try {
      const parsedInfo = JSON.parse((await zip.files[INFO_FILE]?.async("string")) ?? "{}") as Record<string, Record<string, unknown> | undefined> | null;
      const stored = parsedInfo?.[TEXTPACK_INFO_KEY]?.originalTextName;
      if (typeof stored === "string" && stored && paths.includes("text.md")) aliases = [[stored, "text.md"]];
    } catch {
      // no or broken info.json
    }
    const conversion = convertToTextBundle(paths, markdown, this.file.basename, aliases, t("plugin.fileListHeading"));

    let ok: boolean;
    if (refresh) {
      const changedTexts = Object.entries(conversion.texts).filter(([p, text]) => markdown[p] !== text);
      if (changedTexts.length === 0) {
        new Notice(t("viewer.notice.alreadyUpToDate"));
        return;
      }
      const before = listedFiles(markdown["text.md"] ?? "");
      const after = listedFiles(conversion.texts["text.md"]);
      const countWiki = (t: string) => (t.match(/\[\[/g) ?? []).length;
      const converted = countWiki(markdown["text.md"] ?? "") - countWiki(conversion.texts["text.md"]);
      const changes = [
        ...(converted > 0
          ? [
              converted === 1
                ? t("viewer.convert.linksConvertedOne", { count: converted })
                : t("viewer.convert.linksConvertedMany", { count: converted }),
            ]
          : []),
        ...before
          .filter((p) => !after.includes(p))
          .map((p) => t("viewer.convert.removedFromList", { heading: t("plugin.fileListHeading"), path: p })),
        ...after
          .filter((p) => !before.includes(p))
          .map((p) => t("viewer.convert.addedToList", { heading: t("plugin.fileListHeading"), path: p })),
        ...changedTexts.filter(([p]) => p !== "text.md").map(([p]) => t("viewer.convert.linksAdjusted", { path: p })),
      ];
      ok = await ConfirmModal.ask(
        this.app,
        t("viewer.convert.refreshTitle"),
        t("viewer.convert.refreshMessage", { heading: t("plugin.fileListHeading") }),
        changes,
        t("viewer.convert.refreshButton")
      );
    } else {
      const changes = Object.entries(conversion.moves)
        .filter(([from, to]) => from !== to)
        .map(([from, to]) => `${from} → ${to}`);
      if (!conversion.mainOriginal) changes.unshift(t("viewer.convert.newTextMd"));
      ok = await ConfirmModal.ask(
        this.app,
        t("viewer.menu.convertStandard"),
        t("viewer.convert.message"),
        changes,
        t("viewer.convert.button")
      );
    }
    if (!ok) return;

    const notice = new Notice(refresh ? t("viewer.notice.refreshing") : t("viewer.notice.converting"), 0);
    try {
      const newZip = new JSZip();

      // Keep (empty) folders; outside assets/ they move there like the files
      for (const dir of Object.keys(zip.files).filter((k) => zip.files[k].dir)) {
        const folder = dir.replace(/\/+$/, "");
        if (folder) newZip.folder(folder === "assets" || folder.startsWith("assets/") ? folder : `assets/${folder}`);
      }

      // info.json: keep all data (also of other apps), remember the original name of text.md
      let info: Record<string, unknown> = { version: 2, type: "net.daringfireball.markdown" };
      const infoEntry = zip.files[INFO_FILE];
      if (infoEntry) {
        try {
          info = JSON.parse(await infoEntry.async("string")) as Record<string, unknown>;
        } catch {
          // corrupted -> default info
        }
      }
      if (conversion.mainOriginal && conversion.mainOriginal !== "text.md") {
        const own = (info[TEXTPACK_INFO_KEY] as Record<string, unknown> | undefined) ?? {};
        info[TEXTPACK_INFO_KEY] = { ...own, version: 1, originalTextName: conversion.mainOriginal.split("/").pop() };
      }
      newZip.file(INFO_FILE, JSON.stringify(info, null, 2));

      const newIndex: Record<string, string> = {};
      for (const [from, to] of Object.entries(conversion.moves)) {
        const text = conversion.texts[to];
        if (text !== undefined) {
          newZip.file(to, text);
          newIndex[to] = text;
        } else {
          newZip.file(to, await zip.files[from].async("arraybuffer"));
          if (this.searchIndex[from] !== undefined) newIndex[to] = this.searchIndex[from];
        }
      }
      if (conversion.texts["text.md"] !== undefined && !newIndex["text.md"]) {
        newZip.file("text.md", conversion.texts["text.md"]);
        newIndex["text.md"] = conversion.texts["text.md"];
      }
      newZip.file(SEARCH_INDEX_FILE, JSON.stringify(newIndex));

      this.zip = newZip;
      this.searchIndex = newIndex;
      this.fileContents.clear();
      if (!(await this.persistZip())) {
        notice.hide();
        await this.reloadFromDisk();
        return;
      }

      this.allFiles = this.getAllFiles();
      this.render("text.md");
      notice.hide();
      new Notice(refresh ? t("viewer.notice.refreshed") : t("viewer.notice.converted"));
    } catch (e) {
      notice.hide();
      console.error("TextPack: conversion failed:", e);
      new Notice(t("viewer.notice.convertFailed"));
      await this.reloadFromDisk();
    }
  }

  async onRename(file: TFile): Promise<void> {
    await super.onRename(file);
    const headerTitle = this.containerEl.querySelector(".textpack-header-title");
    if (headerTitle) headerTitle.textContent = file.basename;
  }

  async onLoadFile(file: TFile): Promise<void> {
    await super.onLoadFile(file);
    await this.loadZip();
    this.render();
  }

  async onUnloadFile(file: TFile): Promise<void> {
    // Unloading can't be aborted: save if possible, otherwise drop the editor
    await this.stopEditing(true);
    await super.onUnloadFile(file);
  }

  /** Shows an archive in this view (if not already) and optionally a file inside it / a search. */
  async setFile(file: TFile, innerPath?: string, searchQuery?: string): Promise<void> {
    if (this.file !== file) {
      await this.leaf.openFile(file);
    }

    // Apply search query and open specific file if provided
    if (searchQuery && this.searchInput) {
      this.searchInput.value = searchQuery;
      await this.filterFiles();
      if (innerPath) this.searchSelected = Math.max(0, this.searchHits.findIndex((h) => h.path === innerPath));
      this.updateSearchSelection();
    }
    if (innerPath) {
      await this.navigateTo(innerPath);
    }
  }

  // ==================== Back / forward ====================

  /**
   * The file shown inside the archive is part of the view state, so Obsidian's back/forward
   * navigation (arrows, Cmd+Alt+←/→, mouse buttons) also moves between files of the archive.
   */
  getState(): Record<string, unknown> {
    const state = super.getState();
    if (this.activePath) state.innerPath = this.activePath;
    return state;
  }

  async setState(state: unknown, result: ViewStateResult): Promise<void> {
    await super.setState(state, result);
    const innerPath = (state as { innerPath?: unknown } | null)?.innerPath;
    if (typeof innerPath !== "string" || !this.zip || !this.allFiles.includes(innerPath)) return;

    // Only navigations started here create a history entry; going back/forward just shows the file
    const recordHistory = this.pendingNavigation === innerPath;
    this.pendingNavigation = null;
    if (innerPath !== this.activePath) {
      await this.showFileContent(innerPath);
      if (recordHistory && this.activePath === innerPath) result.history = true;
    }
  }

  /** Shows a file of the archive as a navigation step (back/forward can return to the previous file). */
  private async navigateTo(innerPath: string): Promise<void> {
    if (!this.file || innerPath === this.activePath) {
      await this.showFileContent(innerPath);
      return;
    }
    this.pendingNavigation = innerPath;
    await this.leaf.setViewState({
      type: VIEW_TYPE_TEXTPACK,
      state: { ...this.getState(), file: this.file.path, innerPath },
      active: true,
    });
    this.pendingNavigation = null;
  }

  private async loadZip(): Promise<void> {
    if (!this.file) return;

    this.loadedMtime = await this.getDiskMtime();
    const data = await this.app.vault.readBinary(this.file);
    this.zip = await JSZip.loadAsync(data);
    this.searchIndex = await this.readSearchIndex(this.zip);

    // Clear file contents cache - will be loaded on-demand
    this.fileContents.clear();
  }

  private async readSearchIndex(zip: JSZip): Promise<Record<string, string>> {
    const indexEntry = zip.files[SEARCH_INDEX_FILE];
    if (!indexEntry) return {};
    try {
      return JSON.parse(await indexEntry.async("string")) as Record<string, string>;
    } catch {
      return {}; // Index corrupted
    }
  }

  /** Current modification time of the archive on disk (not the possibly stale TFile.stat). */
  private async getDiskMtime(): Promise<number | null> {
    if (!this.file) return null;
    const stat = await this.app.vault.adapter.stat(this.file.path);
    return stat?.mtime ?? null;
  }

  private async reloadFromDisk(): Promise<void> {
    await this.loadZip();
    this.allFiles = this.getAllFiles();
    this.render();
  }

  /**
   * Writes the in-memory zip to the vault. If the archive was changed on disk since it was
   * loaded (e.g. by sync from another device), asks before overwriting. Returns false if aborted.
   */
  private async persistZip(): Promise<boolean> {
    if (!this.zip || !this.file) return false;

    const diskMtime = await this.getDiskMtime();
    if (diskMtime !== null && this.loadedMtime !== null && diskMtime !== this.loadedMtime) {
      const overwrite = await ConfirmModal.ask(
        this.app,
        t("viewer.conflict.archiveTitle"),
        t("viewer.conflict.archiveMessage"),
        [this.file.path],
        t("viewer.conflict.archiveButton")
      );
      if (!overwrite) return false;
    }

    const zipData = await this.zip.generateAsync({ type: "arraybuffer" });
    await this.app.vault.modifyBinary(this.file, zipData);
    this.loadedMtime = await this.getDiskMtime();

    if (this.onArchiveSaved) {
      this.onArchiveSaved(this.file).catch((e) => console.error("TextPack: index file update failed:", e));
    }
    return true;
  }

  // ==================== Editing ====================

  private async startEditing(filepath: string): Promise<void> {
    await this.showQueue; // let a file that is still being shown finish first
    if (!this.zip) return;
    if (!(await this.stopEditing())) return;
    const entry = this.zip.files[filepath];
    if (!entry) return;

    const text = await entry.async("string");
    this.editPath = filepath;
    this.editBase = text;
    this.editText = text;
    this.revertBase = text;

    this.fileContentEl.empty();
    this.fileContentEl.addClass("is-editing");

    const header = this.fileContentEl.createDiv({ cls: "textpack-content-header" });
    header.createEl("h4", { text: filepath.split("/").pop() || filepath, cls: "textpack-content-title" });
    this.dirtyEl = header.createSpan({ cls: "textpack-dirty" });

    const cancelBtn = header.createEl("button", { cls: "textpack-header-btn", attr: { "aria-label": t("viewer.edit.discardLabel") } });
    setIcon(cancelBtn.createSpan(), "x");
    cancelBtn.createSpan({ text: t("viewer.edit.cancel") });
    cancelBtn.addEventListener("click", () => void this.cancelEditing(filepath));

    const saveBtn = header.createEl("button", { cls: "textpack-header-btn mod-cta", attr: { "aria-label": t("viewer.edit.saveLabel") } });
    setIcon(saveBtn.createSpan(), "check");
    saveBtn.createSpan({ text: t("viewer.edit.save") });
    saveBtn.addEventListener("click", () => void (async () => {
      if ((await this.saveExplicit()) && (await this.stopEditing())) {
        await this.showFileContent(filepath);
      }
    })());

    const host = this.fileContentEl.createDiv({ cls: "textpack-editor" });
    this.editor = createMarkdownEditor(host, text, {
      onChange: (newText) => {
        this.editText = newText;
        this.updateDirtyIndicator();
        this.scheduleAutosave();
      },
      onSave: () => void this.saveExplicit(),
      acceptsDrop: (e) => this.editorAcceptsDrop(e),
      onDrop: (e, pos) => this.handleEditorDrop(e, pos, filepath),
      onPaste: (e, pos) => this.handleEditorPaste(e, pos, filepath),
    });
    this.updateDirtyIndicator();
    this.editor.focus();
  }

  private isDirty(): boolean {
    return this.editPath !== null && this.editText !== this.editBase;
  }

  private updateDirtyIndicator(): void {
    this.dirtyEl?.setText(this.isDirty() ? t("viewer.edit.unsaved") : "");
  }

  private scheduleAutosave(): void {
    if (this.autosaveTimer !== null) window.clearTimeout(this.autosaveTimer);
    this.autosaveTimer = window.setTimeout(() => {
      this.autosaveTimer = null;
      void this.saveEdits();
    }, AUTOSAVE_DELAY_MS);
  }

  /** Save requested by the user (button, Cmd+S): also becomes the state "Abbrechen" returns to. */
  private async saveExplicit(): Promise<boolean> {
    const ok = await this.saveEdits();
    if (ok && this.editPath) this.revertBase = this.editBase;
    return ok;
  }

  /** Discards all changes since editing started / the last explicit save and leaves edit mode. */
  private async cancelEditing(filepath: string): Promise<void> {
    if (!this.editPath) return;

    if (this.editText !== this.revertBase) {
      const discard = await ConfirmModal.ask(
        this.app,
        t("viewer.edit.discardTitle"),
        t("viewer.edit.discardMessage"),
        [filepath],
        t("viewer.edit.discardButton")
      );
      if (!discard) return;
    }

    // Undo implicit saves (autosave etc.) by writing the original text back
    if (this.editBase !== this.revertBase) {
      this.editText = this.revertBase;
      if (!(await this.saveEdits())) {
        // Revert not written: keep editing with what is in the editor
        this.editText = this.editor?.state.doc.toString() ?? this.editText;
        return;
      }
    }
    this.editText = this.editBase; // nothing left to save

    if (await this.stopEditing()) await this.showFileContent(filepath);
  }

  /** Saves the file being edited. Returns false if the user aborted (conflict) or saving failed. */
  private saveEdits(): Promise<boolean> {
    if (!this.savePromise) {
      this.savePromise = this.doSaveEdits().finally(() => {
        this.savePromise = null;
      });
    }
    return this.savePromise;
  }

  private async doSaveEdits(): Promise<boolean> {
    if (!this.editPath || !this.zip || !this.file || !this.isDirty()) return true;
    if (this.autosaveTimer !== null) {
      window.clearTimeout(this.autosaveTimer);
      this.autosaveTimer = null;
    }

    const path = this.editPath;
    const text = this.editText;

    try {
      // Archive changed on disk meanwhile? Continue on the fresh version so other changes survive.
      const diskMtime = await this.getDiskMtime();
      if (diskMtime !== null && this.loadedMtime !== null && diskMtime !== this.loadedMtime) {
        const fresh = await JSZip.loadAsync(await this.app.vault.readBinary(this.file));
        const theirs = fresh.files[path] ? await fresh.files[path].async("string") : null;
        if (isConflictingChange(theirs, this.editBase, text)) {
          const overwrite = await ConfirmModal.ask(
            this.app,
            t("viewer.conflict.fileTitle"),
            t("viewer.conflict.fileMessage"),
            [path],
            t("viewer.conflict.fileButton")
          );
          if (!overwrite) return false;
        }
        this.zip = fresh;
        this.searchIndex = await this.readSearchIndex(fresh);
        this.fileContents.clear();
        this.allFiles = this.getAllFiles();
        this.loadedMtime = diskMtime;
      }

      this.zip.file(path, text);
      this.searchIndex[path] = text;
      this.zip.file(SEARCH_INDEX_FILE, JSON.stringify(this.searchIndex));

      if (!(await this.persistZip())) return false;

      this.editBase = text;
      this.updateDirtyIndicator();
      return true;
    } catch (e) {
      console.error("TextPack: Save failed:", e);
      new Notice(t("viewer.notice.saveFailed"));
      return false;
    }
  }

  /**
   * Leaves edit mode after saving. Returns false (and stays in edit mode) if saving was aborted,
   * unless `force` is set: then the editor is closed anyway (unsaved changes are lost).
   */
  private async stopEditing(force = false): Promise<boolean> {
    if (!this.editPath) return true;
    if (!(await this.saveEdits()) && !force) return false;
    if (this.autosaveTimer !== null) {
      window.clearTimeout(this.autosaveTimer);
      this.autosaveTimer = null;
    }
    this.editor?.destroy();
    this.editor = null;
    this.editPath = null;
    this.dirtyEl = null;
    this.fileContentEl.removeClass("is-editing");
    return true;
  }

  private async getFileContent(filepath: string): Promise<ArrayBuffer | null> {
    // Return cached content if available
    if (this.fileContents.has(filepath)) {
      return this.fileContents.get(filepath)!;
    }

    // Load on-demand
    const entry = this.zip?.files[filepath];
    if (!entry || entry.dir) return null;

    try {
      const content = await entry.async("arraybuffer");
      this.fileContents.set(filepath, content);
      return content;
    } catch {
      return null;
    }
  }

  private render(preferredPath?: string): void {
    if (!this.zip) return;

    this.sidebarEl.empty();
    this.fileContentEl.empty();
    this.activePath = null;
    this.updateInnerBreadcrumbs();

    // Update header title
    const headerTitle = this.containerEl.querySelector(".textpack-header-title");
    if (headerTitle) {
      headerTitle.textContent = this.file?.basename || t("viewer.title.fallbackShort");
    }

    // Search input with clear button
    const searchContainer = this.sidebarEl.createDiv({ cls: "textpack-search-container" });
    const searchWrapper = searchContainer.createDiv({ cls: "textpack-search-wrapper" });
    this.searchInput = searchWrapper.createEl("input", {
      type: "text",
      placeholder: t("viewer.search.placeholder"),
      cls: "textpack-viewer-search",
    });
    const clearBtn = searchWrapper.createEl("button", {
      cls: "textpack-search-clear",
      attr: { "aria-label": t("viewer.search.clear") },
    });
    clearBtn.setText("×");
    clearBtn.addEventListener("click", () => {
      this.clearSearch();
      this.searchInput.focus();
    });
    this.searchInput.addEventListener("input", () => void this.filterFiles());
    this.searchInput.addEventListener("keydown", (e) => this.onSearchKey(e));

    // New note / folder / add files at the top level (folders: right-click on the folder)
    const actions = this.sidebarEl.createDiv({ cls: "textpack-sidebar-actions" });
    const addAction = (icon: string, label: string, onClick: () => void) => {
      const btn = actions.createEl("button", { cls: "clickable-icon", attr: { "aria-label": label } });
      setIcon(btn, icon);
      btn.addEventListener("click", onClick);
    };
    addAction("file-plus", t("viewer.menu.newNote"), () => void this.createNote(""));
    addAction("folder-plus", t("viewer.menu.newFolder"), () => void this.createFolder(""));
    addAction("paperclip", t("viewer.action.addFiles"), () => this.pickFilesToAdd(""));

    // File list container
    this.fileListEl = this.sidebarEl.createDiv({ cls: "textpack-file-list-container" });

    // Build file list
    this.allFiles = this.getAllFiles();
    this.searchHits = [];
    this.renderFileList(this.allFiles, this.getAllFolders());

    // Number of files as a small badge on the ☰ button
    this.fileCountEl?.setText(String(this.allFiles.length));
    this.standardBtn?.toggle(this.allFiles.length > 0 && !isTextBundleCompliant(this.allFiles));

    if (preferredPath && this.allFiles.includes(preferredPath)) {
      void this.showFileContent(preferredPath);
      return;
    }

    // Show the first file of the list (preferably Markdown)
    const initialFile = pickInitialFile(this.allFiles);
    if (initialFile) {
      void this.showFileContent(initialFile);
    } else {
      this.fileContentEl.createDiv({
        text: t("viewer.empty.noFiles"),
        cls: "textpack-placeholder",
      });
    }
  }

  private getAllFiles(): string[] {
    if (!this.zip) return [];
    return Object.keys(this.zip.files)
      .filter((f) => !this.zip!.files[f].dir)
      .filter((f) => !isMetadataFile(f)) // Hide info.json and search index
      .filter((f) => isSafeArchivePath(f)) // crafted paths ("..", absolute, backslashes) are ignored
      .sort();
  }

  /** All folders: explicit folder entries in the zip (also empty ones) and folders of files. */
  private getAllFolders(): string[] {
    if (!this.zip) return [];
    const zip = this.zip;
    const explicit = Object.keys(zip.files)
      .filter((p) => zip.files[p].dir)
      .map((p) => p.replace(/\/+$/, ""))
      .filter((p) => p.length > 0 && isSafeArchivePath(p));
    return [...new Set([...explicit, ...listFolders(this.getAllFiles())])].sort((a, b) => a.localeCompare(b));
  }

  // ==================== Search in the archive ====================

  /** Search words of the input (folded), empty below 2 characters. */
  private searchTerms(): string[] {
    const query = this.searchInput?.value.trim() ?? "";
    return query.length >= 2 ? parseSearchQuery(query) : [];
  }

  private clearSearch(): void {
    this.searchInput.value = "";
    void this.filterFiles();
  }

  /**
   * Omnisearch-like search in the file list: all words (any order, case and accents ignored)
   * in the file name or text, best matches first, with highlighted passages.
   */
  private async filterFiles(): Promise<void> {
    const run = ++this.searchRun;
    const query = this.searchInput.value.trim();
    if (!query) {
      this.searchHits = [];
      this.renderFileList(this.allFiles, this.getAllFolders());
      this.applyContentHighlights(false);
      return;
    }

    if (query.length < 2) {
      this.searchHits = [];
      this.fileListEl.empty();
      this.fileListEl.createDiv({
        text: t("viewer.search.minChars"),
        cls: "textpack-no-results",
      });
      this.applyContentHighlights(false);
      return;
    }

    const terms = parseSearchQuery(query);
    // The archive's path counts like a folder (as in the search across all archives), so a file
    // found there for "mallorca mietwagen" is also listed here
    const context = this.file ? this.file.path.slice(0, -(this.file.extension.length + 1)) : "";
    const hits: SearchHit[] = [];
    for (const path of this.allFiles) {
      const text = await this.searchableText(path);
      if (run !== this.searchRun) return; // a newer search has started
      const hit = searchDocument(path, text, terms, this.foldedText(path, text), 3, context);
      if (hit) hits.push(hit);
    }
    hits.sort(compareSearchHits);

    this.searchHits = hits;
    this.searchSelected = 0;
    this.renderSearchResults(terms);
    this.applyContentHighlights(false);
  }

  /** Text of a file for the search: from the search index, text files read directly. */
  private async searchableText(path: string): Promise<string> {
    const indexed = this.searchIndex[path];
    if (typeof indexed === "string" && indexed) return indexed;
    const ext = path.split(".").pop()?.toLowerCase() ?? "";
    if (!["md", "txt", "json", "xml", "html", "css", "js", "ts", "yaml", "yml"].includes(ext)) return "";
    try {
      return (await this.zip?.files[path]?.async("string")) ?? "";
    } catch {
      return ""; // unreadable entry
    }
  }

  private foldedText(path: string, text: string): string {
    const cached = this.foldedCache.get(path);
    if (cached && cached.text === text) return cached.folded;
    const folded = foldForSearch(text);
    this.foldedCache.set(path, { text, folded });
    return folded;
  }

  /** Result list instead of the file tree: file, folder, number of matches, passages. */
  private renderSearchResults(terms: string[]): void {
    this.fileListEl.empty();
    const hits = this.searchHits;
    if (hits.length === 0) {
      this.fileListEl.createDiv({ text: t("viewer.search.noResults"), cls: "textpack-no-results" });
      return;
    }

    this.fileListEl.createDiv({
      cls: "textpack-search-summary",
      text: hits.length === 1 ? t("viewer.search.filesOne") : t("viewer.search.filesMany", { count: hits.length }),
    });

    hits.forEach((hit, i) => {
      const el = this.fileListEl.createDiv({ cls: "textpack-search-result textpack-sidebar-result" });
      el.dataset.path = hit.path;
      el.toggleClass("is-selected", i === this.searchSelected);
      el.toggleClass("is-active", hit.path === this.activePath);

      const name = hit.path.split("/").pop() || hit.path;
      const header = el.createDiv({ cls: "textpack-search-result-header" });
      header.createSpan({ text: this.getFileIcon(name), cls: "textpack-search-icon" });
      appendHighlighted(header.createSpan({ cls: "textpack-search-filename" }), name, terms);
      if (hit.matchCount > 0) {
        header.createSpan({
          text: hit.matchCount === 1 ? t("modal.search.matchOne") : t("modal.search.matchMany", { count: hit.matchCount }),
          cls: "textpack-search-match-count",
        });
      }

      const folder = parentFolder(hit.path);
      if (folder) el.createDiv({ text: folder, cls: "textpack-search-path" });

      if (hit.excerpts.length > 0) {
        const snippets = el.createDiv({ cls: "textpack-search-snippets" });
        for (const excerpt of hit.excerpts) {
          appendHighlighted(snippets.createDiv({ cls: "textpack-search-snippet" }), excerpt, terms, 200);
        }
      }

      el.addEventListener("click", () => {
        this.searchSelected = i;
        this.updateSearchSelection();
        void this.openSearchHit(hit.path);
      });
      el.addEventListener("contextmenu", (e) => {
        e.preventDefault();
        this.showFileContextMenu(e, hit.path);
      });
    });
  }

  /** ↑/↓ choose a result, Enter opens it (again: next match in the text, Shift: previous), Esc clears. */
  private onSearchKey(e: KeyboardEvent): void {
    if (e.key === "Escape" && this.searchInput.value) {
      e.preventDefault();
      this.clearSearch();
      return;
    }
    const hits = this.searchHits;
    if (hits.length === 0) return;
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      const step = e.key === "ArrowDown" ? 1 : -1;
      this.searchSelected = (this.searchSelected + step + hits.length) % hits.length;
      this.updateSearchSelection();
    } else if (e.key === "Enter") {
      e.preventDefault();
      const hit = hits[this.searchSelected];
      if (!hit) return;
      if (hit.path === this.activePath && this.jumpToMark(e.shiftKey ? -1 : 1)) return;
      void this.openSearchHit(hit.path);
    }
  }

  private updateSearchSelection(): void {
    const items = this.fileListEl.querySelectorAll<HTMLElement>(".textpack-sidebar-result");
    items.forEach((el, i) => el.toggleClass("is-selected", i === this.searchSelected));
    items[this.searchSelected]?.scrollIntoView({ block: "nearest" });
  }

  /** Opens a result; if it is already shown, jumps to its first match. */
  private async openSearchHit(path: string): Promise<void> {
    if (path === this.activePath && !this.editPath) {
      this.currentMark = -1;
      this.jumpToMark(1);
      return;
    }
    await this.navigateTo(path);
  }

  /** Marks the search words in the shown content (not while editing); optionally scrolls to the first. */
  private applyContentHighlights(scroll: boolean): void {
    if (!this.fileContentEl) return;
    this.clearContentHighlights();
    this.currentMark = -1;
    const terms = this.searchTerms();
    if (terms.length === 0 || this.editPath) return;
    highlightTextNodes(this.fileContentEl, terms);
    if (scroll) this.jumpToMark(1);
  }

  private clearContentHighlights(): void {
    this.fileContentEl.querySelectorAll("mark.textpack-search-mark").forEach((mark) => {
      const parent = mark.parentNode;
      mark.replaceWith(...Array.from(mark.childNodes));
      parent?.normalize();
    });
  }

  /** Scrolls to the next (1) or previous (-1) match in the content. False if there is none. */
  private jumpToMark(direction: 1 | -1): boolean {
    const marks = Array.from(this.fileContentEl.querySelectorAll<HTMLElement>("mark.textpack-search-mark"));
    if (marks.length === 0) return false;
    marks[this.currentMark]?.removeClass("is-current");
    this.currentMark = this.currentMark < 0
      ? (direction > 0 ? 0 : marks.length - 1)
      : (this.currentMark + direction + marks.length) % marks.length;
    const mark = marks[this.currentMark];
    mark.addClass("is-current");
    mark.scrollIntoView({ block: "center" });
    return true;
  }

  private renderFileList(files: string[], folders: string[] = []): void {
    this.fileListEl.empty();

    if (files.length === 0 && folders.length === 0) {
      this.fileListEl.createDiv({
        text: t("viewer.search.noResults"),
        cls: "textpack-no-results",
      });
      return;
    }

    // Build tree structure
    interface TreeNode {
      name: string;
      fullPath: string;
      isFile: boolean;
      children: Map<string, TreeNode>;
    }

    const root: TreeNode = { name: "", fullPath: "", isFile: false, children: new Map() };

    for (const filepath of files) {
      const parts = filepath.split("/");
      let current = root;

      for (let i = 0; i < parts.length; i++) {
        const part = parts[i];
        const isLastPart = i === parts.length - 1;
        const currentPath = parts.slice(0, i + 1).join("/");

        if (!current.children.has(part)) {
          current.children.set(part, {
            name: part,
            fullPath: currentPath,
            isFile: isLastPart,
            children: new Map(),
          });
        }
        current = current.children.get(part)!;
      }
    }

    // Folders without files (only when not searching)
    for (const folder of folders) {
      let current = root;
      const parts = folder.split("/");
      parts.forEach((part, i) => {
        if (!current.children.has(part)) {
          current.children.set(part, {
            name: part,
            fullPath: parts.slice(0, i + 1).join("/"),
            isFile: false,
            children: new Map(),
          });
        }
        current = current.children.get(part)!;
      });
    }

    // Render tree recursively
    const renderNode = (node: TreeNode, container: HTMLElement, depth: number) => {
      // Sort: folders first, then files, alphabetically
      const children = Array.from(node.children.values()).sort((a, b) => {
        if (a.isFile !== b.isFile) return a.isFile ? 1 : -1;
        return a.name.localeCompare(b.name);
      });

      for (const child of children) {
        if (child.isFile) {
          // Render file
          const fileEl = container.createDiv({ cls: "textpack-tree-file" });
          fileEl.dataset.path = child.fullPath;
          fileEl.draggable = true;
          fileEl.addEventListener("dragstart", (e) => {
            e.dataTransfer?.setData(DRAG_TYPE, child.fullPath);
            if (e.dataTransfer) e.dataTransfer.effectAllowed = "move";
            this.draggedPath = child.fullPath;
            this.draggedIsFolder = false;
          });
          fileEl.addEventListener("dragend", () => {
            this.draggedPath = null;
            this.fileListEl.querySelectorAll(".is-drop-target").forEach((el) => el.removeClass("is-drop-target"));
          });
          if (child.fullPath === this.activePath) fileEl.addClass("is-active");
          fileEl.setCssProps({ "--textpack-depth": String(depth) });

          const icon = this.getFileIcon(child.name);
          fileEl.createSpan({ text: `${icon} `, cls: "textpack-tree-icon" });
          fileEl.createSpan({ text: child.name, cls: "textpack-file-name" });

          fileEl.addEventListener("click", () => void this.navigateTo(child.fullPath));

          // Context menu for files
          fileEl.addEventListener("contextmenu", (e) => {
            e.preventDefault();
            this.showFileContextMenu(e, child.fullPath);
          });
        } else {
          // Render folder
          const folderEl = container.createDiv({ cls: "textpack-tree-folder" });
          folderEl.dataset.path = child.fullPath;

          const headerEl = folderEl.createDiv({ cls: "textpack-tree-folder-header" });
          headerEl.setCssProps({ "--textpack-depth": String(depth) });
          headerEl.createSpan({ text: "📁 ", cls: "textpack-tree-icon" });
          headerEl.createSpan({ text: child.name, cls: "textpack-folder-name" });

          const childContainer = folderEl.createDiv({ cls: "textpack-tree-children" });

          this.makeDropTarget(folderEl, () => child.fullPath);

          // Folders can be dragged into other folders, too
          headerEl.draggable = true;
          headerEl.addEventListener("dragstart", (e) => {
            e.stopPropagation();
            e.dataTransfer?.setData(DRAG_TYPE, child.fullPath);
            if (e.dataTransfer) e.dataTransfer.effectAllowed = "move";
            this.draggedPath = child.fullPath;
            this.draggedIsFolder = true;
          });
          headerEl.addEventListener("dragend", () => {
            this.draggedPath = null;
            this.fileListEl.querySelectorAll(".is-drop-target").forEach((el) => el.removeClass("is-drop-target"));
          });

          // Toggle folder
          headerEl.addEventListener("click", () => {
            folderEl.toggleClass("is-collapsed", !folderEl.hasClass("is-collapsed"));
          });

          // Context menu for folders
          headerEl.addEventListener("contextmenu", (e) => {
            e.preventDefault();
            this.showFolderContextMenu(e, child.fullPath);
          });

          renderNode(child, childContainer, depth + 1);
        }
      }
    };

    const treeContainer = this.fileListEl.createDiv({ cls: "textpack-tree" });

    // Context menu for empty area (on both treeContainer and fileListEl)
    const emptyAreaHandler = (e: MouseEvent) => {
      const target = e.target as HTMLElement;
      // Check if click is NOT on a file or folder
      if (!target.closest(".textpack-tree-file") && !target.closest(".textpack-tree-folder-header")) {
        e.preventDefault();
        this.showEmptyAreaContextMenu(e);
      }
    };
    treeContainer.addEventListener("contextmenu", emptyAreaHandler);
    this.fileListEl.addEventListener("contextmenu", emptyAreaHandler);

    // Dropping outside a folder: onto a top-level file or the empty area -> top level
    this.makeDropTarget(this.fileListEl, () => "");

    renderNode(root, treeContainer, 0);
  }

  /**
   * Drag & drop in the file list: dropping a file on `el` moves it into the folder that
   * `folderAt` returns for the drop position ("" = top level).
   */
  private makeDropTarget(el: HTMLElement, folderAt: (target: HTMLElement) => string | null): void {
    const targetFolder = (e: DragEvent): string | null => {
      const folder = folderAt(e.target as HTMLElement);
      if (folder === null) return null;
      const dragged = this.draggedPath;
      if (dragged === null) return this.hasExternalFiles(e) ? folder : null; // from Finder / Obsidian
      if (this.draggedIsFolder && (folder === dragged || isInFolder(folder, dragged))) return null;
      return parentFolder(dragged) === folder ? null : folder;
    };

    el.addEventListener("dragover", (e) => {
      if (this.draggedPath === null && !this.hasExternalFiles(e)) return;
      e.preventDefault(); // keep the list as drop zone (no "forbidden" cursor flicker)
      e.stopPropagation();
      const ok = targetFolder(e) !== null;
      if (e.dataTransfer) e.dataTransfer.dropEffect = ok ? (this.draggedPath === null ? "copy" : "move") : "none";
      el.toggleClass("is-drop-target", ok);
    });
    el.addEventListener("dragleave", (e) => {
      if (!el.contains(e.relatedTarget as Node | null)) el.removeClass("is-drop-target");
    });
    el.addEventListener("drop", (e) => {
      el.removeClass("is-drop-target");
      const folder = targetFolder(e);
      if (folder === null) return;
      e.preventDefault();
      e.stopPropagation();
      const path = this.draggedPath;
      this.draggedPath = null;
      if (path === null) void this.addDroppedFiles(e, folder);
      else if (this.draggedIsFolder) void this.moveFolderInArchive(path, folder);
      else void this.moveFileInArchive(path, folder);
    });
  }

  /** Files dragged from the Finder or from Obsidian's file explorer. */
  private hasExternalFiles(e: DragEvent): boolean {
    if (e.dataTransfer?.types.includes("Files")) return true;
    const draggable = this.obsidianDraggable();
    return draggable?.type === "file" || draggable?.type === "files";
  }

  /** What is currently dragged inside Obsidian (internal API, may be missing). */
  private obsidianDraggable(): { type?: string; file?: TAbstractFile; files?: TAbstractFile[] } | null {
    const dragManager = (this.app as unknown as { dragManager?: { draggable?: unknown } }).dragManager;
    return (dragManager?.draggable as { type?: string; file?: TAbstractFile; files?: TAbstractFile[] }) ?? null;
  }

  /** Click on the file title: rename the file inside the archive (name only, folder and extension stay). */
  private makeTitleRenamable(titleEl: HTMLElement, filepath: string): void {
    titleEl.addEventListener("click", () => {
      if (titleEl.isContentEditable) return;

      const dir = filepath.includes("/") ? filepath.substring(0, filepath.lastIndexOf("/") + 1) : "";
      const name = filepath.substring(dir.length);
      const dot = name.lastIndexOf(".");
      const ext = dot > 0 ? name.substring(dot) : "";
      const base = dot > 0 ? name.substring(0, dot) : name;

      titleEl.setText(base);
      titleEl.contentEditable = "true";
      titleEl.focus();
      const range = activeDocument.createRange();
      range.selectNodeContents(titleEl);
      const selection = activeWindow.getSelection();
      selection?.removeAllRanges();
      selection?.addRange(range);

      let finished = false;
      const finish = async (save: boolean) => {
        if (finished) return;
        finished = true;
        const newBase = (titleEl.textContent || "").trim();
        titleEl.contentEditable = "false";
        titleEl.setText(filepath.split("/").pop() || filepath);
        if (!save || !newBase || newBase === base) return;
        if (/[\\/:]/.test(newBase)) {
          new Notice(t("viewer.notice.nameChars"));
          return;
        }
        await this.renameFileInArchive(filepath, dir + newBase + ext);
      };

      titleEl.addEventListener("keydown", (e: KeyboardEvent) => {
        if (e.isComposing) return;
        if (e.key === "Enter") {
          e.preventDefault();
          void finish(true);
        } else if (e.key === "Escape") {
          e.preventDefault();
          void finish(false);
        }
      });
      titleEl.addEventListener("blur", () => void finish(true), { once: true });
    });
  }

  /** Follows Obsidian's "Readable line length" setting (Editor settings). */
  private updateReadableLineWidth(): void {
    const vault = this.app.vault as unknown as { getConfig?: (key: string) => unknown };
    const readable = vault.getConfig?.("readableLineLength") ?? true;
    this.fileContentEl?.toggleClass("is-readable-line-width", readable !== false);
  }

  /** Highlights the shown file in the file list and shows its path in the view header. */
  private setActiveFile(filepath: string | null): void {
    this.activePath = filepath;
    this.fileListEl?.querySelectorAll<HTMLElement>(".textpack-tree-file, .textpack-sidebar-result").forEach((el) => {
      el.toggleClass("is-active", el.dataset.path === filepath);
    });
    this.fileListEl?.querySelectorAll(".textpack-tree-folder-header.is-revealed").forEach((el) => el.removeClass("is-revealed"));
    this.updateInnerBreadcrumbs();
  }

  /**
   * The archive's own header bar shows "<archive> / assets / Hotelbuchung.pdf" (Obsidian's view header
   * stays as it is). Folder parts open a menu with that folder's content, the first "/" the top level.
   */
  private updateInnerBreadcrumbs(): void {
    const el = this.innerCrumbsEl;
    if (!el) return;
    el.empty();
    if (!this.activePath) return;

    const parts = this.activePath.split("/");
    // The "/" right after the archive name opens the top level of the archive
    const rootSeparator = el.createSpan({ cls: "textpack-inner-separator textpack-inner-root", text: "/" });
    rootSeparator.setAttribute("aria-label", t("viewer.crumb.showTopLevel"));
    rootSeparator.addEventListener("click", () => this.revealFolder(""));

    const addFolderCrumb = (label: string, folder: string, withSeparator: boolean) => {
      if (withSeparator) el.createSpan({ cls: "textpack-inner-separator", text: "/" });
      const crumb = el.createSpan({ cls: "textpack-inner-crumb is-folder", text: label });
      crumb.setAttribute("aria-label", t("viewer.crumb.showFolder", { folder }));
      crumb.addEventListener("click", () => this.revealFolder(folder));
    };
    parts.slice(0, -1).forEach((part, i) => addFolderCrumb(part, parts.slice(0, i + 1).join("/"), i > 0));
    if (parts.length > 1) el.createSpan({ cls: "textpack-inner-separator", text: "/" });
    el.createSpan({ cls: "textpack-inner-crumb is-current", text: parts[parts.length - 1] });
  }

  /**
   * Click on a folder in the header path: shows the file list, expands the folder (and its parents),
   * scrolls to it and highlights it until another folder or file is chosen. "" = top level.
   */
  private revealFolder(folder: string): void {
    this.setSidebarCollapsed(false);
    const folders = this.fileListEl?.querySelectorAll<HTMLElement>(".textpack-tree-folder") ?? [];
    let target: HTMLElement | null = null;
    folders.forEach((el) => {
      const path = el.dataset.path ?? "";
      if (folder && (path === folder || isInFolder(folder, path))) el.removeClass("is-collapsed");
      el.querySelector(".textpack-tree-folder-header")?.removeClass("is-revealed");
      if (path === folder) target = el;
    });
    const header = (target as HTMLElement | null)?.querySelector<HTMLElement>(".textpack-tree-folder-header");
    if (header) {
      header.addClass("is-revealed");
      header.scrollIntoView({ block: "nearest" });
    } else if (!folder) {
      this.fileListEl?.scrollTo({ top: 0 });
    }
  }


  /**
   * Shows a file of the archive. Calls run one after another (opening an archive, back/forward and
   * clicks can overlap), so the content of two files never ends up mixed in the content area.
   */
  private showFileContent(filepath: string): Promise<void> {
    const run = this.showQueue.then(() => this.renderFileContent(filepath));
    this.showQueue = run.catch(() => undefined);
    return run;
  }

  private async renderFileContent(filepath: string): Promise<void> {
    if (!this.zip) return;
    if (this.editPath === filepath) return; // already editing this file
    if (!(await this.stopEditing())) return;

    const zipEntry = this.zip.files[filepath];
    if (!zipEntry) return;

    this.fileContentEl.empty();
    this.setActiveFile(filepath);

    const ext = filepath.split(".").pop()?.toLowerCase();

    // Header with filename (and edit button for Markdown)
    const header = this.fileContentEl.createDiv({ cls: "textpack-content-header" });
    const titleEl = header.createEl("h4", {
      text: filepath.split("/").pop() || filepath, // the folder is shown in the header bar
      cls: "textpack-content-title textpack-renamable",
      attr: { "aria-label": t("viewer.header.renameHint") },
    });
    this.makeTitleRenamable(titleEl, filepath);
    if (ext === "md") {
      const editBtn = header.createEl("button", { cls: "textpack-header-btn", attr: { "aria-label": t("viewer.edit.editLabel") } });
      setIcon(editBtn.createSpan(), "pencil");
      editBtn.createSpan({ text: t("viewer.edit.edit") });
      editBtn.addEventListener("click", () => void this.startEditing(filepath));
    }

    if (ext === "md") {
      // Render markdown with image support
      let rawContent = await zipEntry.async("string");

      // Parse and display frontmatter as properties
      const { frontmatter, content: contentWithoutFrontmatter } = this.parseFrontmatter(rawContent);
      if (frontmatter && Object.keys(frontmatter).length > 0) {
        this.renderProperties(frontmatter);
      }

      // Process inline dataview queries (=this.fieldname)
      let content = this.processInlineQueries(contentWithoutFrontmatter, frontmatter);

      content = await this.processMarkdownContent(content);
      // "markdown-rendered" applies Obsidian's (and the theme's) reading-view styles
      const renderDiv = this.fileContentEl.createDiv({ cls: "textpack-markdown markdown-rendered" });
      await MarkdownRenderer.render(
        this.app,
        content,
        renderDiv,
        "",
        this.component
      );
      // Post-process to fix any remaining image links
      await this.fixRenderedImages(renderDiv);
      // Render embedded PDFs
      await this.renderEmbeddedPdfs(renderDiv);
      // Make internal links clickable
      this.setupInternalLinks(renderDiv, filepath);
      // Make archive links clickable
      this.setupArchiveLinks(renderDiv);
    } else if (["jpg", "jpeg", "png", "gif", "webp", "svg"].includes(ext || "")) {
      // Render image
      const data = await zipEntry.async("base64");
      const mimeType = this.getMimeType(ext || "");
      const img = this.fileContentEl.createEl("img", {
        cls: "textpack-image",
      });
      img.src = `data:${mimeType};base64,${data}`;
    } else if (ext === "pdf") {
      // PDF - render with pdf.js (load on-demand)
      const data = await this.getFileContent(filepath);
      if (data && data.byteLength > 0) {
        await this.renderPdfWithPdfJs(data);
      } else {
        this.fileContentEl.createEl("p", {
          text: t("viewer.pdf.emptyOrBroken"),
          cls: "textpack-notice",
        });
      }
    } else {
      await this.renderTextOrFileCard(zipEntry, filepath);
    }

    // Searching: mark the words in the text and scroll to the first match
    this.applyContentHighlights(true);
  }

  /**
   * Shows small text files as text; everything else (zip, office documents, large files …) gets a
   * card with actions instead. Nothing is opened without a click.
   */
  private async renderTextOrFileCard(entry: JSZip.JSZipObject, filepath: string): Promise<void> {
    let size = declaredSize(entry);
    try {
      // Large files are not even unpacked
      if (size === null || size <= TEXT_PREVIEW_MAX_BYTES) {
        const data = await entry.async("uint8array");
        size = data.byteLength;
        if (size <= TEXT_PREVIEW_MAX_BYTES && isShowableAsText(filepath, data)) {
          const pre = this.fileContentEl.createEl("pre", { cls: "textpack-text" });
          pre.createEl("code", { text: new TextDecoder().decode(data) });
          return;
        }
      }
    } catch (e) {
      console.error("TextPack: reading file failed:", filepath, e);
    }
    this.renderFileCard(filepath, size);
  }

  private renderFileCard(filepath: string, size: number | null): void {
    const card = this.fileContentEl.createDiv({ cls: "textpack-file-card" });
    const tooLarge = size !== null && size > TEXT_PREVIEW_MAX_BYTES && hasTextExtension(filepath);
    card.createEl("p", {
      text: tooLarge
        ? t("viewer.preview.tooLarge", { limit: formatBytes(TEXT_PREVIEW_MAX_BYTES, locale()) })
        : t("viewer.preview.none"),
      cls: "textpack-notice",
    });
    if (size !== null) card.createEl("p", { text: formatBytes(size, locale()), cls: "textpack-file-size" });

    const actions = card.createDiv({ cls: "textpack-file-actions" });
    const addAction = (label: string, icon: string, run: () => void) => {
      const button = actions.createEl("button", { cls: "textpack-header-btn" });
      setIcon(button.createSpan(), icon);
      button.createSpan({ text: label });
      button.addEventListener("click", run);
    };
    if (this.desktopModules()) {
      addAction(t("viewer.menu.openDefaultApp"), "external-link", () => void this.openWithDefaultApp(filepath));
      addAction(t("viewer.menu.exportDownloads"), "download", () => void this.exportToDownloads(filepath));
    }
    addAction(t("viewer.menu.copyToVault"), "copy", () => this.copyToVault(filepath));
  }

  private async processMarkdownContent(content: string): Promise<string> {
    // Strip Dataview code blocks - they don't work in archive context
    // Remove ```dataview ... ``` and ```dataviewjs ... ``` blocks
    content = content.replace(
      /```dataview(?:js)?\s*[\s\S]*?```/gi,
      `<div class="textpack-dataview-notice">📊 ${escapeHtml(t("viewer.dataview.notice"))}</div>`
    );
    // Inline DataviewJS (`$= …`) would run code from the archive: show it as plain code instead
    // (a zero-width space in front keeps Dataview from picking it up)
    content = content.replace(/`\$=/g, "`\u200B$=");

    // Replace embedded links with inline content
    // Handles both ![[file]] and ![alt](file) syntax for images and PDFs
    // IMPORTANT: Process ALL embeds to prevent Obsidian from loading from vault

    // Process Obsidian-style embeds: ![[filename]]
    const obsidianLinkRegex = /!\[\[([^\]|\\]+)(?:\\?\|([^\]]+))?\]\]/g; // "\|" = separator inside tables
    let match;
    let processedContent = content;

    while ((match = obsidianLinkRegex.exec(content)) !== null) {
      const filename = match[1];
      const displayName = match[2] || filename;
      const ext = filename.split(".").pop()?.toLowerCase();

      // Check if file exists in archive
      const archivePath = this.findFileByName(filename) ||
                          this.findFileByName(filename + ".md");

      if (["jpg", "jpeg", "png", "gif", "webp", "svg"].includes(ext || "")) {
        // Image embed
        const dataUrl = await this.getImageDataUrl(filename);
        if (dataUrl) {
          processedContent = processedContent.replace(match[0], `![${filename}](${dataUrl})`);
        } else {
          processedContent = processedContent.replace(
            match[0],
            `<span class="textpack-missing-embed">🖼️ ${escapeHtml(displayName)}</span>`
          );
        }
      } else if (ext === "pdf") {
        // PDF embed
        if (archivePath) {
          processedContent = processedContent.replace(
            match[0],
            `<div class="textpack-pdf-embed" data-pdf-path="${escapeHtml(archivePath)}"></div>`
          );
        } else {
          processedContent = processedContent.replace(
            match[0],
            `<span class="textpack-missing-embed">📄 ${escapeHtml(displayName)}</span>`
          );
        }
      } else if (archivePath) {
        // Note embed - exists in archive, render as clickable link
        processedContent = processedContent.replace(
          match[0],
          `<a class="textpack-archive-link" data-path="${escapeHtml(archivePath)}">📝 ${escapeHtml(displayName)}</a>`
        );
      } else {
        // Note embed - NOT in archive, replace with placeholder + link to open in vault
        processedContent = processedContent.replace(
          match[0],
          `<span class="textpack-external-note">📎 ${escapeHtml(displayName)} <a class="textpack-vault-link" data-note="${escapeHtml(filename)}" title="${escapeHtml(t("viewer.link.openInVault"))}">↗</a></span>`
        );
      }
    }

    // Process standard markdown links: ![alt](filename)
    const mdLinkRegex = /!\[([^\]]*)\]\(((?:[^()]|\([^()]*\))+)\)/g; // balanced (...) in paths
    content = processedContent;
    processedContent = content;

    while ((match = mdLinkRegex.exec(content)) !== null) {
      const alt = match[1];
      const rawTarget = match[2].trim();
      // Skip if already a data URL, HTML or a web address
      if (rawTarget.startsWith("data:") || /^[a-z][a-z0-9+.-]*:/i.test(rawTarget)) continue;
      const filename = decodeLinkTarget(rawTarget.split(/\s+"/)[0]);

      const ext = filename.split(".").pop()?.toLowerCase();

      if (["jpg", "jpeg", "png", "gif", "webp", "svg"].includes(ext || "")) {
        const dataUrl = await this.getImageDataUrl(filename);
        if (dataUrl) {
          processedContent = processedContent.replace(match[0], `![${alt}](${dataUrl})`);
        }
      } else if (ext === "pdf") {
        const archivePath = this.findFileByName(filename);
        if (archivePath) {
          processedContent = processedContent.replace(
            match[0],
            `<div class="textpack-pdf-embed" data-pdf-path="${escapeHtml(archivePath)}"></div>`
          );
        }
      }
    }

    return processedContent;
  }

  private findFileByName(filename: string): string | null {
    if (!this.zip) return null;

    // Try exact match first
    if (this.zip.files[filename] && !this.zip.files[filename].dir) {
      return filename;
    }

    // Try in assets/ folder (TextBundle format)
    const baseName = filename.split("/").pop() || filename;
    if (this.zip.files[`assets/${baseName}`]) {
      return `assets/${baseName}`;
    }

    // Links with an old vault path ("dates/.../attachments/x.pdf"): the only file of that name in the archive
    const sameName = this.allFiles.filter((p) => (p.split("/").pop() || p) === baseName);
    return sameName.length === 1 ? sameName[0] : null;
  }

  private async getImageDataUrl(filename: string): Promise<string | null> {
    // Find the file in the archive: exact path, assets/<name>, or the only file of that name
    const archivePath = this.findFileByName(filename);
    const entry = archivePath ? this.zip?.files[archivePath] : undefined;

    if (!entry || entry.dir) return null;

    const ext = filename.split(".").pop()?.toLowerCase();
    if (!["jpg", "jpeg", "png", "gif", "webp", "svg"].includes(ext || "")) {
      return null;
    }

    try {
      const data = await entry.async("base64");
      const mimeType = this.getMimeType(ext || "");
      return `data:${mimeType};base64,${data}`;
    } catch {
      return null;
    }
  }

  private async fixRenderedImages(container: HTMLElement): Promise<void> {
    // Find all images that failed to load or have relative paths
    const images = container.querySelectorAll("img");
    for (const img of Array.from(images)) {
      const src = img.getAttribute("src");
      if (src && !src.startsWith("data:") && !src.startsWith("http")) {
        const dataUrl = await this.getImageDataUrl(src);
        if (dataUrl) {
          img.src = dataUrl;
        }
      }
    }
  }

  private async renderEmbeddedPdfs(container: HTMLElement): Promise<void> {
    const pdfEmbeds = container.querySelectorAll(".textpack-pdf-embed");

    for (const embed of Array.from(pdfEmbeds)) {
      const pdfPath = embed.getAttribute("data-pdf-path");
      if (!pdfPath) continue;

      const pdfContainer = createDiv({ cls: "textpack-embedded-pdf" });
      embed.replaceWith(pdfContainer); // in the page first, so the pages can be sized to its width

      // Add header with filename and click-to-open
      const header = createDiv({ cls: "textpack-embedded-pdf-header" });
      header.appendText("📄 ");
      header.createSpan({ cls: "textpack-pdf-name", text: pdfPath.split("/").pop() || pdfPath });
      header.addEventListener("click", () => void this.navigateTo(pdfPath));
      pdfContainer.appendChild(header);

      // Render PDF pages
      const data = await this.getFileContent(pdfPath);
      if (data && data.byteLength > 0) {
        try {
          const pdf = await openPdf(data);

          // Render first 3 pages max for embeds
          const maxPages = Math.min(3, pdf.numPages);
          const width = Math.min(Math.max(pdfContainer.clientWidth - 24, 200), 900);
          for (let i = 1; i <= maxPages; i++) {
            const page = await pdf.getPage(i);
            const pageDiv = pdfContainer.createDiv({ cls: "textpack-embedded-pdf-page" });
            await renderPdfPage(page, pageDiv.createDiv({ cls: "textpack-pdf-sheet" }), width);
          }

          if (pdf.numPages > maxPages) {
            const moreDiv = createDiv({ cls: "textpack-pdf-more" });
            const remaining = pdf.numPages - maxPages;
            moreDiv.textContent =
              remaining === 1
                ? t("viewer.pdf.moreOne", { count: remaining })
                : t("viewer.pdf.moreMany", { count: remaining });
            moreDiv.addEventListener("click", () => void this.navigateTo(pdfPath));
            pdfContainer.appendChild(moreDiv);
          }
        } catch (e) {
          console.error("TextPack: Failed to render embedded PDF:", e);
          pdfContainer.empty();
          pdfContainer.createDiv({ cls: "textpack-file-not-found", text: t("viewer.pdf.renderFailed") });
        }
      } else {
        pdfContainer.empty();
        pdfContainer.createDiv({ cls: "textpack-file-not-found", text: t("viewer.pdf.emptyOrBroken") });
      }
    }
  }

  private setupInternalLinks(container: HTMLElement, currentFilePath: string): void {
    // Find all internal links (Obsidian renders them with data-href or as internal-link class)
    const links = container.querySelectorAll("a.internal-link, a[data-href]");

    for (const link of Array.from(links)) {
      const href = link.getAttribute("data-href") || link.getAttribute("href") || "";
      if (!href || href.startsWith("http://") || href.startsWith("https://")) {
        continue;
      }

      // Try to resolve the link to a file in the archive
      const targetFile = this.resolveInternalLink(href, currentFilePath);

      if (targetFile) {
        link.addClass("textpack-internal-link");
        link.addEventListener("click", (e) => {
          e.preventDefault();
          e.stopPropagation();
          void this.navigateTo(targetFile);
        });
      } else {
        // Mark as unresolved link
        link.addClass("textpack-unresolved-link");
        link.setAttribute("title", t("viewer.link.notInArchive"));
      }
    }

    // Also handle plain wiki-links that might not be rendered as anchors
    // Obsidian usually handles these, but just in case
  }

  private setupArchiveLinks(container: HTMLElement): void {
    // Find all archive links we created during markdown processing
    const links = container.querySelectorAll("a.textpack-archive-link");

    for (const link of Array.from(links)) {
      const path = link.getAttribute("data-path");
      if (path) {
        link.addEventListener("click", (e) => {
          e.preventDefault();
          e.stopPropagation();
          void this.navigateTo(path);
        });
      }
    }

    // Find all vault links (for notes not in archive)
    const vaultLinks = container.querySelectorAll("a.textpack-vault-link");

    for (const link of Array.from(vaultLinks)) {
      const noteName = link.getAttribute("data-note");
      if (noteName) {
        link.addEventListener("click", (e) => {
          e.preventDefault();
          e.stopPropagation();
          // Open the note in Obsidian
          void this.app.workspace.openLinkText(noteName, "", false);
        });
      }
    }
  }

  private resolveInternalLink(href: string, currentFilePath: string): string | null {
    // Remove any anchor/heading references (standard Markdown links may be URL-encoded)
    const linkPath = decodeLinkTarget(href.split("#")[0]);
    if (!linkPath) return null;

    // Get the directory of the current file for relative resolution
    const currentDir = currentFilePath.includes("/")
      ? currentFilePath.substring(0, currentFilePath.lastIndexOf("/"))
      : "";

    // Try different resolution strategies
    const candidates: string[] = [];

    // 1. Exact match
    candidates.push(linkPath);

    // 2. With .md extension
    if (!linkPath.endsWith(".md")) {
      candidates.push(linkPath + ".md");
    }

    // 3. Relative to current file
    if (currentDir) {
      candidates.push(`${currentDir}/${linkPath}`);
      if (!linkPath.endsWith(".md")) {
        candidates.push(`${currentDir}/${linkPath}.md`);
      }
    }

    // 4. Just the filename (for links like [[note]] that could be anywhere)
    const baseName = linkPath.split("/").pop() || linkPath;
    candidates.push(baseName);
    if (!baseName.endsWith(".md")) {
      candidates.push(baseName + ".md");
    }

    // Check each candidate against files in the archive
    for (const candidate of candidates) {
      // Direct match
      if (this.allFiles.includes(candidate)) {
        return candidate;
      }

      // Case-insensitive match
      const lowerCandidate = candidate.toLowerCase();
      for (const file of this.allFiles) {
        if (file.toLowerCase() === lowerCandidate) {
          return file;
        }
        // Also check if the filename matches (for [[note]] style links)
        const fileName = file.split("/").pop()?.toLowerCase() || "";
        const candidateFileName = candidate.split("/").pop()?.toLowerCase() || "";
        if (fileName === candidateFileName) {
          return file;
        }
      }
    }

    return null;
  }

  private getFileIcon(filename: string): string {
    const ext = filename.split(".").pop()?.toLowerCase();
    switch (ext) {
      case "md":
        return "📝";
      case "jpg":
      case "jpeg":
      case "png":
      case "gif":
      case "webp":
      case "svg":
        return "🖼️";
      case "pdf":
        return "📄";
      case "mp3":
      case "wav":
      case "ogg":
        return "🎵";
      case "mp4":
      case "webm":
      case "mov":
        return "🎬";
      default:
        return "📎";
    }
  }

  private getMimeType(ext: string): string {
    const mimeTypes: Record<string, string> = {
      jpg: "image/jpeg",
      jpeg: "image/jpeg",
      png: "image/png",
      gif: "image/gif",
      webp: "image/webp",
      svg: "image/svg+xml",
    };
    return mimeTypes[ext] || "application/octet-stream";
  }

  private async renderPdfWithPdfJs(data: ArrayBuffer): Promise<void> {
    const pdfContainer = this.fileContentEl.createDiv({ cls: "textpack-pdf-container" });

    try {
      const pdf = await openPdf(data);

      // Render each page, as wide as the content area allows (text selectable via PDF.js' text layer)
      const width = Math.min(Math.max(pdfContainer.clientWidth - 20, 200), 1000);
      for (let i = 1; i <= pdf.numPages; i++) {
        const page = await pdf.getPage(i);
        await renderPdfPage(page, pdfContainer.createDiv({ cls: "textpack-pdf-page" }), width);
      }
    } catch (e) {
      console.error("TextPack: PDF render error:", e);
      pdfContainer.empty();
      pdfContainer.createEl("p", {
        text: t("viewer.pdf.renderFailed"),
        cls: "textpack-notice",
      });
    }
  }

  private async rebuildSearchIndex(): Promise<void> {
    if (!this.zip || !this.file) return;
    if (!(await this.stopEditing())) return;

    // Show progress
    const notice = new Notice(t("viewer.notice.indexBuilding"), 0);

    try {
      const newIndex: Record<string, string> = {};

      for (const filepath of this.allFiles) {
        const ext = filepath.split(".").pop()?.toLowerCase();
        const entry = this.zip.files[filepath];
        if (!entry) continue;

        // Extract text from markdown files
        if (ext === "md" || ext === "txt") {
          try {
            const content = await entry.async("string");
            newIndex[filepath] = content;
          } catch {
            // Skip files that can't be read
          }
        }

        // Extract text from PDFs
        if (ext === "pdf") {
          try {
            const pdfText = await extractPdfText(await entry.async("arraybuffer"));
            if (pdfText) {
              newIndex[filepath] = pdfText;
            }
          } catch (e) {
            console.error("TextPack: Failed to extract PDF text:", filepath, e);
          }
        }
      }

      // Update the index in the zip
      this.zip.file("_search_index.json", JSON.stringify(newIndex));

      // Save the updated archive
      if (!(await this.persistZip())) {
        notice.hide();
        await this.reloadFromDisk();
        return;
      }

      // Update local index
      this.searchIndex = newIndex;

      notice.hide();
      new Notice(t("viewer.notice.indexBuilt", { count: Object.keys(newIndex).length }));
    } catch (e) {
      notice.hide();
      console.error("TextPack: Failed to rebuild index:", e);
      new Notice(t("viewer.notice.indexFailed"));
    }
  }

  private parseFrontmatter(content: string): { frontmatter: Record<string, string> | null; content: string } {
    const frontmatterRegex = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/;
    const match = content.match(frontmatterRegex);

    if (!match) {
      return { frontmatter: null, content };
    }

    const yamlContent = match[1];
    const contentWithoutFrontmatter = content.replace(frontmatterRegex, "");

    // Obsidian's YAML parser understands lists ("tags:" with "- travel" below) and nested values
    try {
      const parsed: unknown = parseYaml(yamlContent);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        const frontmatter: Record<string, string> = {};
        for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
          frontmatter[key] = formatPropertyValue(value);
        }
        return { frontmatter, content: contentWithoutFrontmatter };
      }
    } catch {
      // Invalid YAML: fall back to the simple line parser below
    }

    // Simple YAML parser for key: value pairs
    const frontmatter: Record<string, string> = {};
    const lines = yamlContent.split("\n");

    for (const line of lines) {
      const colonIndex = line.indexOf(":");
      if (colonIndex === -1) continue;

      const key = line.substring(0, colonIndex).trim();
      let value = line.substring(colonIndex + 1).trim();

      // Remove quotes if present
      if ((value.startsWith('"') && value.endsWith('"')) ||
          (value.startsWith("'") && value.endsWith("'"))) {
        value = value.slice(1, -1);
      }

      if (key) {
        frontmatter[key] = value;
      }
    }

    return { frontmatter, content: contentWithoutFrontmatter };
  }

  /** Frontmatter as a collapsible "Eigenschaften" box; open/closed is remembered per device. */
  private renderProperties(frontmatter: Record<string, string>): void {
    const entries = Object.entries(frontmatter).filter(
      ([, value]) => value !== "" && value !== null && value !== undefined
    );
    if (entries.length === 0) return;

    const details = this.fileContentEl.createEl("details", { cls: "textpack-properties" });
    details.open = !this.loadFlag(PROPERTIES_COLLAPSED_KEY);
    const summary = details.createEl("summary", { cls: "textpack-properties-summary" });
    summary.createSpan({ text: t("viewer.properties.title") });
    summary.createSpan({ text: String(entries.length), cls: "textpack-properties-count" });
    details.addEventListener("toggle", () => this.saveFlag(PROPERTIES_COLLAPSED_KEY, !details.open));
    const propsContainer = details.createDiv({ cls: "textpack-properties-list" });

    for (const [key, value] of entries) {
      const propRow = propsContainer.createDiv({ cls: "textpack-property" });
      propRow.createSpan({ text: key, cls: "textpack-property-key" });
      propRow.createSpan({ text: String(value), cls: "textpack-property-value" });
    }
  }

  private processInlineQueries(content: string, frontmatter: Record<string, string> | null): string {
    if (!frontmatter) return content;

    // Replace `=this.fieldname` with the actual value
    // Handles both with and without backticks
    return content.replace(/`=this\.([a-zA-Z0-9_]+)`|=this\.([a-zA-Z0-9_]+)/g, (match: string, field1: string | undefined, field2: string | undefined) => {
      const field = (field1 || field2) as string;
      const value = frontmatter[field];
      if (value !== undefined && value !== null) {
        return String(value);
      }
      return match; // Keep original if not found
    });
  }

}

/**
 * Wraps the search words in the text nodes below `root` in <mark class="textpack-search-mark">
 * (also in PDF text layers). The file name header is left out.
 */
/** A property value as text: lists comma-separated, objects as JSON, null as empty (hidden) */
function formatPropertyValue(value: unknown): string {
  if (value === null || value === undefined) return "";
  if (Array.isArray(value)) return value.map(formatPropertyValue).filter((v) => v !== "").join(", ");
  if (value instanceof Date) return value.toISOString().slice(0, 10);
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  return JSON.stringify(value) ?? "";
}

function highlightTextNodes(root: HTMLElement, terms: string[]): void {
  const doc = root.ownerDocument;
  const walker = doc.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
    acceptNode: (node) => {
      const parent = node.parentElement;
      if (!parent || parent.closest(".textpack-content-header, mark, script, style, textarea")) return NodeFilter.FILTER_REJECT;
      return node.nodeValue?.trim() ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_REJECT;
    },
  });
  const nodes: Text[] = [];
  while (walker.nextNode()) nodes.push(walker.currentNode as Text);

  for (const node of nodes) {
    const text = node.nodeValue ?? "";
    const ranges = matchRanges(foldForSearch(text), terms);
    if (ranges.length === 0) continue;
    const fragment = createFragment();
    let pos = 0;
    for (const [start, end] of ranges) {
      if (start > pos) fragment.append(text.slice(pos, start));
      fragment.createEl("mark", { text: text.slice(start, end), cls: "textpack-search-mark" });
      pos = end;
    }
    if (pos < text.length) fragment.append(text.slice(pos));
    node.replaceWith(fragment);
  }
}
