import { Plugin, TAbstractFile, TFile, debounce } from "obsidian";
import JSZip from "jszip";
import { TEXTPACK_EXTENSION } from "./types";
import { isTextBundleCompliant } from "./utils";

const CACHE_KEY = "textpack-status-cache";
const CLASS_STANDARD = "textpack-status-standard";
const CLASS_NONSTANDARD = "textpack-status-nonstandard";

interface StatusEntry {
  mtime: number;
  size: number;
  compliant: boolean;
}

/**
 * Colours the "TEXTPACK" tag of every archive in the file explorer: green = TextBundle
 * standard format, yellow = not standard. The colours come from CSS classes on the explorer
 * entries (styles.css), re-applied whenever the explorer re-renders. Results are cached per
 * device (app local storage) by mtime/size, so an archive is only opened again after it changed.
 */
export class ArchiveStatusBadges {
  private status = new Map<string, StatusEntry>();
  private observers = new Map<HTMLElement, MutationObserver>();
  private queue: Promise<void> = Promise.resolve();

  private readonly update = debounce(() => this.applyClasses(), 300, true);
  private readonly saveCache = debounce(() => this.writeCache(), 2000, true);

  constructor(private plugin: Plugin) {}

  load(): void {
    this.readCache();

    const { vault, workspace } = this.plugin.app;
    this.plugin.registerEvent(workspace.on("layout-change", () => this.watchExplorers()));
    workspace.onLayoutReady(() => {
      this.watchExplorers();
      for (const file of vault.getFiles()) this.enqueue(file);
      // Archives that no longer exist
      for (const path of [...this.status.keys()]) {
        if (!(vault.getAbstractFileByPath(path) instanceof TFile)) this.status.delete(path);
      }
      this.update();
    });

    this.plugin.registerEvent(vault.on("create", (file) => this.enqueue(file)));
    this.plugin.registerEvent(vault.on("modify", (file) => this.enqueue(file)));
    this.plugin.registerEvent(
      vault.on("rename", (file, oldPath) => {
        const entry = this.status.get(oldPath);
        this.status.delete(oldPath);
        if (entry && file instanceof TFile && file.extension === TEXTPACK_EXTENSION) this.status.set(file.path, entry);
        this.enqueue(file);
        this.update();
      })
    );
    this.plugin.registerEvent(
      vault.on("delete", (file) => {
        if (this.status.delete(file.path)) {
          this.update();
          this.saveCache();
        }
      })
    );
  }

  unload(): void {
    this.stopWatching();
    this.clearClasses();
    this.writeCache();
  }

  /** Observes every file explorer so the classes are re-applied after it re-renders (virtualized list). */
  private watchExplorers(): void {
    const containers = new Set<HTMLElement>(
      this.plugin.app.workspace.getLeavesOfType("file-explorer").map((leaf) => leaf.view.containerEl)
    );
    for (const [container, observer] of this.observers) {
      if (!containers.has(container)) {
        observer.disconnect();
        this.observers.delete(container);
      }
    }
    for (const container of containers) {
      if (this.observers.has(container)) continue;
      const observer = new MutationObserver(() => this.applyTo(container));
      observer.observe(container, { childList: true, subtree: true });
      this.observers.set(container, observer);
    }
    this.applyClasses();
  }

  private stopWatching(): void {
    for (const observer of this.observers.values()) observer.disconnect();
    this.observers.clear();
  }

  private applyClasses(): void {
    for (const container of this.observers.keys()) this.applyTo(container);
  }

  private clearClasses(): void {
    for (const container of this.observers.keys()) {
      container.querySelectorAll(`.${CLASS_STANDARD}, .${CLASS_NONSTANDARD}`).forEach((el) => el.removeClasses([CLASS_STANDARD, CLASS_NONSTANDARD]));
    }
  }

  private applyTo(container: HTMLElement): void {
    container.querySelectorAll<HTMLElement>(".nav-file-title[data-path]").forEach((el) => {
      const entry = this.status.get(el.dataset.path ?? "");
      el.toggleClass(CLASS_STANDARD, entry?.compliant === true);
      el.toggleClass(CLASS_NONSTANDARD, entry?.compliant === false);
    });
  }

  /** Checks archives one after another (keeps startup light on mobile). */
  private enqueue(file: TAbstractFile): void {
    if (!(file instanceof TFile) || file.extension !== TEXTPACK_EXTENSION) return;
    this.queue = this.queue.then(() => this.check(file)).catch((e) => console.error("TextPack: status check failed:", e));
  }

  private async check(file: TFile): Promise<void> {
    const cached = this.status.get(file.path);
    if (cached && cached.mtime === file.stat.mtime && cached.size === file.stat.size) return;
    if (!(this.plugin.app.vault.getAbstractFileByPath(file.path) instanceof TFile)) return; // deleted meanwhile

    let compliant = false;
    try {
      const zip = await JSZip.loadAsync(await this.plugin.app.vault.readBinary(file));
      compliant = isTextBundleCompliant(Object.keys(zip.files));
    } catch {
      compliant = false; // unreadable archive -> not standard
    }
    this.status.set(file.path, { mtime: file.stat.mtime, size: file.stat.size, compliant });
    this.update();
    this.saveCache();
  }

  private readCache(): void {
    try {
      const raw: unknown = this.plugin.app.loadLocalStorage(CACHE_KEY);
      if (!raw || typeof raw !== "object") return;
      for (const [path, entry] of Object.entries(raw as Record<string, StatusEntry | undefined>)) {
        if (typeof entry?.compliant === "boolean") this.status.set(path, entry);
      }
    } catch {
      // ignore a broken cache
    }
  }

  private writeCache(): void {
    try {
      this.plugin.app.saveLocalStorage(CACHE_KEY, Object.fromEntries(this.status));
    } catch {
      // storage full or unavailable -> just check again next time
    }
  }
}
