import {
  App,
  Modal,
  TFile,
  debounce,
} from "obsidian";
import JSZip from "jszip";
import { TEXTPACK_EXTENSION } from "./types";
import { t } from "./i18n";
import { extractPdfText } from "./pdf";
import {
  SEARCH_INDEX_FILE,
  compareSearchHits,
  foldForSearch,
  highlightTerms,
  isMetadataFile,
  parseSearchQuery,
  searchDocument,
  type SearchHit,
} from "./utils";

const TEXT_EXTENSIONS = ["md", "txt", "xml", "html", "css", "js", "ts", "yaml", "yml", "json"];

/**
 * Full-text index per archive (inner path -> text), cached across searches
 * and invalidated when the archive file changes (mtime/size).
 */
const indexCache = new Map<string, { mtime: number; size: number; index: Record<string, string>; folded: Map<string, string> }>();

/** Folded text of an index entry (see `foldForSearch`), computed once per archive version. */
function foldedText(zipFile: TFile, path: string, text: string): string {
  const folded = indexCache.get(zipFile.path)?.folded;
  let value = folded?.get(path);
  if (value === undefined) {
    value = foldForSearch(text);
    folded?.set(path, value);
  }
  return value;
}

async function loadArchiveIndex(app: App, zipFile: TFile): Promise<Record<string, string>> {
  const cached = indexCache.get(zipFile.path);
  if (cached && cached.mtime === zipFile.stat.mtime && cached.size === zipFile.stat.size) {
    return cached.index;
  }

  const data = await app.vault.readBinary(zipFile);
  const zip = await JSZip.loadAsync(data);
  let index: Record<string, string> | null = null;

  const indexEntry = zip.files[SEARCH_INDEX_FILE];
  if (indexEntry) {
    try {
      index = JSON.parse(await indexEntry.async("string")) as typeof index;
    } catch {
      index = null; // corrupted index -> rebuild below
    }
  }

  if (!index) {
    // Older archives without index: read text files and PDFs once
    index = {};
    for (const [path, entry] of Object.entries(zip.files)) {
      if (entry.dir || isMetadataFile(path)) continue;
      const ext = path.split(".").pop()?.toLowerCase() || "";
      try {
        if (TEXT_EXTENSIONS.includes(ext)) {
          index[path] = await entry.async("string");
        } else if (ext === "pdf") {
          index[path] = await extractPdfText(await entry.async("arraybuffer"));
        }
      } catch {
        // Skip unreadable entries
      }
    }
  }

  indexCache.set(zipFile.path, { mtime: zipFile.stat.mtime, size: zipFile.stat.size, index, folded: new Map() });
  return index;
}

interface SearchResult {
  zipFile: TFile;
  innerPath: string;
  hit: SearchHit;
}

/** At most this many results are shown (the best ones). */
const MAX_RESULTS = 100;

export type OpenSearchResult = (zipFile: TFile, innerPath: string, searchQuery: string, newTab: boolean) => Promise<void>;

/**
 * Search across all archives (Omnisearch-like, same matching as the search inside an archive):
 * all words in any order in the file's name, its archive/folder or its text, best matches first,
 * results appear while the archives are being read.
 */
export class ArchiveSearchModal extends Modal {
  private searchInput: HTMLInputElement;
  private resultsContainer: HTMLElement;
  private hintsEl: HTMLElement;
  private selectedIndex: number = 0;
  /** The user picked a result with ↑/↓ or the mouse: keep it selected while results come in */
  private selectionMoved = false;
  private results: SearchResult[] = [];
  private currentQuery: string = "";
  private searchId = 0;

  constructor(app: App, private onOpenFile: OpenSearchResult) {
    super(app);
  }

  onOpen(): void {
    const { contentEl } = this;
    contentEl.addClass("textpack-search-modal");
    contentEl.empty();

    // Search input (no title, like Omnisearch)
    this.searchInput = contentEl.createEl("input", {
      type: "text",
      placeholder: t("modal.search.placeholder"),
      cls: "textpack-search-input",
    });

    this.resultsContainer = contentEl.createDiv({ cls: "textpack-search-results" });

    // Keyboard hints
    this.hintsEl = contentEl.createDiv({ cls: "textpack-search-hints" });
    for (const hint of [
      t("modal.search.hintNavigate"),
      t("modal.search.hintOpen"),
      t("modal.search.hintNewTab"),
      t("modal.search.hintClose"),
    ]) {
      this.hintsEl.createSpan({ text: hint });
    }

    const debouncedSearch = debounce(
      async (query: string) => {
        if (query.length >= 2) {
          await this.performSearch(query);
        } else {
          this.searchId++; // discard results of a search still running
          this.results = [];
          this.resultsContainer.empty();
          if (query.length > 0) {
            this.resultsContainer.createDiv({
              cls: "textpack-search-empty",
              text: t("modal.search.minChars"),
            });
          }
        }
      },
      250,
      true
    );

    this.searchInput.addEventListener("input", () => {
      debouncedSearch(this.searchInput.value.trim());
    });

    this.searchInput.addEventListener("keydown", (e) => {
      if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        e.preventDefault();
        if (this.results.length === 0) return;
        const step = e.key === "ArrowDown" ? 1 : -1;
        const count = Math.min(this.results.length, MAX_RESULTS);
        this.selectedIndex = (this.selectedIndex + step + count) % count;
        this.selectionMoved = true;
        this.updateSelection();
      } else if (e.key === "Enter") {
        e.preventDefault();
        void this.openResult(this.results[this.selectedIndex], e.metaKey || e.ctrlKey);
      }
    });

    this.searchInput.focus();
  }

  onClose(): void {
    this.searchId++; // stop a running search
    this.contentEl.empty();
  }

  private updateSelection(): void {
    const items = this.resultsContainer.querySelectorAll(".textpack-search-result");
    items.forEach((item, idx) => item.toggleClass("is-selected", idx === this.selectedIndex));
    items[this.selectedIndex]?.scrollIntoView({ block: "nearest" });
  }

  private async openResult(result: SearchResult | undefined, newTab: boolean): Promise<void> {
    if (!result) return;
    this.close();
    await this.onOpenFile(result.zipFile, result.innerPath, this.currentQuery, newTab);
  }

  private async performSearch(query: string): Promise<void> {
    const searchId = ++this.searchId;
    this.currentQuery = query;
    this.results = [];
    this.selectedIndex = 0;
    this.selectionMoved = false;

    const zipFiles = this.app.vault.getFiles().filter((f) => f.extension === TEXTPACK_EXTENSION);
    if (zipFiles.length === 0) {
      this.resultsContainer.empty();
      this.resultsContainer.createDiv({ cls: "textpack-search-empty", text: t("modal.search.noArchives") });
      return;
    }

    const terms = parseSearchQuery(query);
    this.displayResults(terms, true);
    let lastRender = Date.now();

    for (const zipFile of zipFiles) {
      let found = false;
      try {
        const index = await loadArchiveIndex(this.app, zipFile);
        if (searchId !== this.searchId) return; // a newer search has started
        // The archive's path (without extension) counts like a folder: "mallorca mietwagen" finds
        // the note about the rental car in the Mallorca archive
        const context = zipFile.path.slice(0, -(TEXTPACK_EXTENSION.length + 1));
        for (const [path, text] of Object.entries(index)) {
          if (isMetadataFile(path) || typeof text !== "string") continue;
          const hit = searchDocument(path, text, terms, foldedText(zipFile, path, text), 3, context);
          if (hit) {
            this.results.push({ zipFile, innerPath: path, hit });
            found = true;
          }
        }
      } catch (error) {
        console.error(`Error searching ${zipFile.path}:`, error);
      }
      // Show results while the remaining archives are read (at most every 150 ms)
      if (found && Date.now() - lastRender > 150) {
        this.displayResults(terms, true);
        lastRender = Date.now();
      }
    }

    if (searchId !== this.searchId) return;
    this.displayResults(terms, false);
  }

  private displayResults(terms: string[], searching: boolean): void {
    const selected = this.selectionMoved ? this.results[this.selectedIndex] : undefined;
    this.results.sort((a, b) => compareSearchHits(a.hit, b.hit));
    this.selectedIndex = selected ? Math.max(0, this.results.indexOf(selected)) : 0;

    this.resultsContainer.empty();
    if (this.results.length === 0) {
      this.resultsContainer.createDiv({
        cls: searching ? "textpack-search-searching" : "textpack-search-empty",
        text: searching ? t("modal.search.searching") : t("modal.search.noResults"),
      });
      return;
    }

    const archives = new Set(this.results.map((r) => r.zipFile.path)).size;
    this.resultsContainer.createDiv({
      cls: "textpack-search-summary",
      text:
        t("modal.search.summary", {
          files: this.results.length === 1 ? t("modal.search.filesOne") : t("modal.search.filesMany", { count: this.results.length }),
          archives: archives === 1 ? t("modal.search.archivesOne") : t("modal.search.archivesMany", { count: archives }),
        }) +
        (searching ? ` – ${t("modal.search.searching")}` : ""),
    });

    this.results.slice(0, MAX_RESULTS).forEach((result, i) => {
      const resultEl = this.resultsContainer.createDiv({ cls: "textpack-search-result" });
      resultEl.toggleClass("is-selected", i === this.selectedIndex);

      // Icon, file name, number of matches in the text
      const headerEl = resultEl.createDiv({ cls: "textpack-search-result-header" });
      const filename = result.innerPath.split("/").pop() || result.innerPath;
      headerEl.createSpan({ text: filename.toLowerCase().endsWith(".md") ? "📄" : "📎", cls: "textpack-search-icon" });
      appendHighlighted(headerEl.createSpan({ cls: "textpack-search-filename" }), filename, terms, 200);
      const count = result.hit.matchCount;
      if (count > 0) {
        headerEl.createSpan({
          text: count === 1 ? t("modal.search.matchOne") : t("modal.search.matchMany", { count }),
          cls: "textpack-search-match-count",
        });
      }

      // Archive (and folder inside it)
      const folder = result.innerPath.includes("/") ? result.innerPath.slice(0, result.innerPath.lastIndexOf("/")) : "";
      const pathEl = resultEl.createDiv({ cls: "textpack-search-path" });
      pathEl.createSpan({ text: "📦 " });
      appendHighlighted(pathEl.createSpan(), result.zipFile.path + (folder ? ` / ${folder}` : ""), terms, 400);

      // Passages with the search words
      if (result.hit.excerpts.length > 0) {
        const snippetsEl = resultEl.createDiv({ cls: "textpack-search-snippets" });
        for (const excerpt of result.hit.excerpts) {
          appendHighlighted(snippetsEl.createDiv({ cls: "textpack-search-snippet" }), excerpt, terms, 200);
        }
      }

      resultEl.addEventListener("click", (e) => void this.openResult(result, e.metaKey || e.ctrlKey));
      resultEl.addEventListener("mouseenter", () => {
        this.selectedIndex = i;
        this.selectionMoved = true;
        this.updateSelection();
      });
    });
  }
}

/** Appends a text with the search terms marked (`<mark>`), shortened around the first match. */
export function appendHighlighted(el: HTMLElement, text: string, terms: string[], maxLength = 120): void {
  for (const segment of highlightTerms(text, terms, maxLength)) {
    if (segment.match) el.createEl("mark", { text: segment.text });
    else el.appendText(segment.text);
  }
}
