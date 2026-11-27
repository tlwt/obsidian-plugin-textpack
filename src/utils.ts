// Pure helper functions without Obsidian dependencies (unit-tested in tests/utils.test.ts)

export const SEARCH_INDEX_FILE = "_search_index.json";
export const INFO_FILE = "info.json";

/**
 * Path of an archive entry that is safe to show and to write into the vault: relative, "/"-separated,
 * no ".." or "." segments, no backslashes, drive letters ("C:") or control characters (":" inside names is fine). Protects against
 * crafted archives ("zip slip") whose entries would otherwise be written outside the target folder.
 * (JSZip already removes leading "../", but keeps absolute paths and backslashes.)
 */
export function isSafeArchivePath(path: string): boolean {
  if (!path || path.startsWith("/") || path.includes("\\") || /^[A-Za-z]:/.test(path)) return false;
  // eslint-disable-next-line no-control-regex -- control characters are exactly what is rejected here
  if (/[\u0000-\u001f]/.test(path)) return false;
  const segments = path.replace(/\/$/, "").split("/");
  return segments.every((s) => s.length > 0 && s !== "." && s !== "..");
}

/** Extensions the operating system runs instead of just showing (asked before "open with default app"). */
const EXECUTABLE_EXTENSIONS = new Set([
  "app", "command", "sh", "bash", "zsh", "csh", "ksh", "py", "pl", "rb", "php", "jar", "js", "mjs", "cjs",
  "exe", "com", "bat", "cmd", "msi", "msix", "ps1", "psm1", "vbs", "vbe", "wsf", "wsh", "scr", "pif", "cpl",
  "hta", "lnk", "reg", "dmg", "pkg", "mpkg", "workflow", "scpt", "applescript", "terminal", "desktop", "appimage",
  "deb", "rpm", "html", "htm", "svg", "xhtml",
]);

/** Would the system run this file (or open it in a browser) rather than show it? */
export function isExecutableFile(path: string): boolean {
  const name = path.split("/").pop() || path;
  const dot = name.lastIndexOf(".");
  return dot > 0 && EXECUTABLE_EXTENSIONS.has(name.substring(dot + 1).toLowerCase());
}

/** Largest file that is shown as text: laying out much more than this freezes the app. */
export const TEXT_PREVIEW_MAX_BYTES = 1024 * 1024;

/** Extensions that are always shown as text (up to TEXT_PREVIEW_MAX_BYTES). */
const TEXT_PREVIEW_EXTENSIONS = new Set([
  "md", "markdown", "txt", "text", "log", "csv", "tsv", "json", "jsonl", "geojson", "canvas", "xml", "html", "htm",
  "xhtml", "css", "scss", "less", "js", "mjs", "cjs", "jsx", "ts", "tsx", "yaml", "yml", "toml", "ini", "cfg", "conf",
  "properties", "sh", "bash", "zsh", "bat", "cmd", "ps1", "py", "rb", "pl", "php", "java", "kt", "swift", "c", "h",
  "cpp", "hpp", "cs", "go", "rs", "sql", "tex", "bib", "ics", "vcf", "eml", "srt", "vtt", "gpx", "kml",
]);

export function hasTextExtension(path: string): boolean {
  const name = path.split("/").pop() || path;
  const dot = name.lastIndexOf(".");
  return dot >= 0 && TEXT_PREVIEW_EXTENSIONS.has(name.substring(dot + 1).toLowerCase());
}

/** Does the start of a file look like text? No NUL bytes and hardly any other control characters. */
export function looksLikeText(data: Uint8Array): boolean {
  const sample = data.subarray(0, 8192);
  let control = 0;
  for (const byte of sample) {
    if (byte === 0) return false;
    // tab, line feed, form feed, carriage return and escape are common in text files
    if (byte < 32 && byte !== 9 && byte !== 10 && byte !== 12 && byte !== 13 && byte !== 27) control++;
  }
  return control <= sample.length / 100;
}

/** Known text extension, or content that looks like text. The size limit is checked by the caller. */
export function isShowableAsText(path: string, data: Uint8Array): boolean {
  return hasTextExtension(path) || looksLikeText(data);
}

/**
 * Unpacked size of a zip entry without unpacking it. JSZip has no public API for this; null if
 * unknown (e.g. a file that was just added to the archive).
 */
export function declaredSize(entry: unknown): number | null {
  const size = (entry as { _data?: { uncompressedSize?: unknown } } | null)?._data?.uncompressedSize;
  return typeof size === "number" ? size : null;
}

/** Files inside an archive that are metadata only and never shown, searched or restored. */
export function isMetadataFile(path: string): boolean {
  return path === INFO_FILE || path === SEARCH_INDEX_FILE;
}

/** Escapes text for use inside HTML text or a double-quoted attribute. */
export function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

// ==================== Search ====================

const COMBINING_MARKS = /[\u0300-\u036f]/g;

/**
 * Lower case without accents ("Ärger" → "arger"), one character per character of the input,
 * so positions found in the folded text are also positions in the original text.
 */
export function foldForSearch(text: string): string {
  let out = "";
  let start = 0;
  for (let i = 0; i < text.length; i++) {
    if (text.charCodeAt(i) < 128) continue;
    const ch = text[i];
    let folded = ch.normalize("NFD").replace(COMBINING_MARKS, "").toLowerCase();
    if (folded.length !== 1) folded = ch.toLowerCase().length === 1 ? ch.toLowerCase() : ch;
    out += text.slice(start, i).toLowerCase() + folded;
    start = i + 1;
  }
  return out + text.slice(start).toLowerCase();
}

/** Search words of a query (folded, without duplicates); "quoted text" stays one term. */
export function parseSearchQuery(query: string): string[] {
  const terms: string[] = [];
  const re = /"([^"]+)"|(\S+)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(query))) {
    const term = foldForSearch((m[1] ?? m[2]).replace(/"/g, "").trim());
    if (term && !terms.includes(term)) terms.push(term);
  }
  return terms;
}

/** Positions of all terms in an already folded text, sorted, overlaps merged. */
export function matchRanges(folded: string, terms: string[], limit = 2000): [number, number][] {
  const ranges: [number, number][] = [];
  for (const term of terms) {
    if (!term) continue;
    let pos = folded.indexOf(term);
    while (pos !== -1 && ranges.length < limit) {
      ranges.push([pos, pos + term.length]);
      pos = folded.indexOf(term, pos + term.length);
    }
  }
  ranges.sort((a, b) => a[0] - b[0] || b[1] - a[1]);
  const merged: [number, number][] = [];
  for (const r of ranges) {
    const last = merged[merged.length - 1];
    if (last && r[0] <= last[1]) last[1] = Math.max(last[1], r[1]);
    else merged.push([r[0], r[1]]);
  }
  return merged;
}

export interface HighlightSegment {
  text: string;
  match: boolean;
}

/**
 * Splits a text into plain and matching segments for several search terms (folded, see
 * `parseSearchQuery`), shortened around the first match if longer than `maxLength`.
 * Returned as data (not HTML) so the caller can build DOM nodes without injecting markup.
 */
export function highlightTerms(text: string, terms: string[], maxLength = 120): HighlightSegment[] {
  let display = text;
  if (text.length > maxLength) {
    const first = matchRanges(foldForSearch(text), terms, 1)[0];
    const idx = first ? first[0] : 0;
    const len = first ? first[1] - first[0] : 0;
    const start = Math.max(0, idx - 40);
    const end = Math.min(text.length, idx + len + 60);
    display = (start > 0 ? "..." : "") + text.substring(start, end) + (end < text.length ? "..." : "");
  }

  const segments: HighlightSegment[] = [];
  let pos = 0;
  for (const [s, e] of matchRanges(foldForSearch(display), terms)) {
    if (s > pos) segments.push({ text: display.substring(pos, s), match: false });
    segments.push({ text: display.substring(s, e), match: true });
    pos = e;
  }
  if (pos < display.length || segments.length === 0) segments.push({ text: display.substring(pos), match: false });
  return segments;
}

/** `highlightTerms` for a single search text (matched as a whole). */
export function highlightSegments(text: string, query: string, maxLength = 120): HighlightSegment[] {
  return highlightTerms(text, query ? [foldForSearch(query)] : [], maxLength);
}

export interface SearchHit {
  path: string;
  score: number;
  /** Matches in the text (not in the file name) */
  matchCount: number;
  /** Text passages around the matches, best first (most different terms) */
  excerpts: string[];
}

/**
 * Omnisearch-like match of one file: every term must appear in the file name, its folder
 * (plus `context`, e.g. the archive name) or the text – any order, case and accents ignored.
 * File name matches and phrases rank highest, folder/context matches lowest.
 * `folded` can pass `foldForSearch(text)` from a cache. Returns null if a term is missing.
 */
export function searchDocument(
  path: string,
  text: string,
  terms: string[],
  folded?: string,
  maxExcerpts = 3,
  context = ""
): SearchHit | null {
  if (terms.length === 0) return null;
  const name = foldForSearch(path.split("/").pop() || path);
  const where = foldForSearch(`${context}/${path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : ""}`);
  const body = folded ?? foldForSearch(text);

  let score = 0;
  let matchCount = 0;
  for (const term of terms) {
    const inName = name.includes(term);
    let count = 0;
    let pos = body.indexOf(term);
    while (pos !== -1 && count < 1000) {
      count++;
      pos = body.indexOf(term, pos + term.length);
    }
    const inPath = !inName && where.includes(term);
    if (!inName && !inPath && count === 0) return null;
    score += (inName ? 20 : 0) + (inPath ? 3 : 0) + (count > 0 ? 5 + Math.min(count, 10) : 0);
    matchCount += count;
  }
  if (terms.length > 1 && body.includes(terms.join(" "))) score += 10;

  return { path, score, matchCount, excerpts: buildExcerpts(text, body, terms, maxExcerpts) };
}

/** Passages around matches: the line of the match (cut around it if long), at most `max`. */
function buildExcerpts(text: string, folded: string, terms: string[], max: number, width = 160): string[] {
  const candidates: { start: number; text: string; distinct: number }[] = [];
  let lastEnd = -1;
  for (const [pos] of matchRanges(folded, terms, 200)) {
    if (pos < lastEnd) continue;
    const lineStart = folded.lastIndexOf("\n", pos - 1) + 1;
    const nl = folded.indexOf("\n", pos);
    const lineEnd = nl === -1 ? folded.length : nl;
    let s = lineStart;
    let e = lineEnd;
    if (e - s > width) {
      s = Math.max(lineStart, pos - 40);
      e = Math.min(lineEnd, s + width);
    }
    lastEnd = e;
    const part = text.slice(s, e).trim();
    if (!part) continue;
    const foldedPart = folded.slice(s, e);
    candidates.push({
      start: s,
      text: (s > lineStart ? "…" : "") + part + (e < lineEnd ? "…" : ""),
      distinct: terms.filter((term) => foldedPart.includes(term)).length,
    });
  }
  return candidates
    .map((c, i) => ({ ...c, i }))
    .sort((a, b) => b.distinct - a.distinct || a.i - b.i)
    .slice(0, max)
    .map((c) => c.text);
}

/** Order of search results: best score first, then by path. */
export function compareSearchHits(a: SearchHit, b: SearchHit): number {
  return b.score - a.score || a.path.localeCompare(b.path);
}

// ==================== File list ====================

/** Order of the viewer's file tree: per level folders first, then files, each alphabetically. */
export function compareTreeOrder(a: string, b: string): number {
  const pa = a.split("/");
  const pb = b.split("/");
  for (let i = 0; i < Math.min(pa.length, pb.length); i++) {
    const aIsFile = i === pa.length - 1;
    const bIsFile = i === pb.length - 1;
    if (pa[i] === pb[i] && !aIsFile && !bIsFile) continue;
    if (aIsFile !== bIsFile) return aIsFile ? 1 : -1;
    return pa[i].localeCompare(pb[i]);
  }
  return pa.length - pb.length;
}

/**
 * File shown when an archive is opened: the first Markdown file at the top level,
 * otherwise the first Markdown file in tree order, otherwise the first file. null if empty.
 */
export function pickInitialFile(paths: string[]): string | null {
  const sorted = [...paths].sort(compareTreeOrder);
  const isMd = (p: string) => p.toLowerCase().endsWith(".md");
  return (
    sorted.find((p) => isMd(p) && !p.includes("/")) ??
    sorted.find(isMd) ??
    sorted[0] ??
    null
  );
}

// ==================== Links ====================

/**
 * Matches Obsidian wiki links and embeds: [[target#anchor|alias]] and ![[...]].
 * Inside tables Obsidian escapes the separator as "\|" ([[target\|alias]]): the backslash belongs to the alias part.
 */
const WIKI_LINK_REGEX = /(!?\[\[)([^\]|#\\]+)((?:#[^\]|\\]*)?)(\\?\|[^\]]*)?\]\]/g;

/**
 * Rewrites the target of every wiki link / embed. `resolve` gets the link target
 * and returns the new target, or null to keep the link unchanged.
 */
export function rewriteWikiLinks(content: string, resolve: (linkPath: string) => string | null): string {
  return content.replace(WIKI_LINK_REGEX, (match: string, prefix: string, linkPath: string, anchor: string | undefined, alias: string | undefined) => {
    const newPath = resolve(linkPath.trim());
    if (newPath === null) return match;
    return `${prefix}${newPath}${anchor || ""}${alias || ""}]]`;
  });
}

// ==================== Restore ====================

export interface RestoreItem {
  /** Path inside the archive */
  archivePath: string;
  /** Target path in the vault */
  vaultPath: string;
}

/**
 * Decides where each archive entry goes when restoring into `outputFolder`.
 * - info.json and _search_index.json are skipped
 * - single-file bundles: text.md becomes `<originalName>.md`
 * - single-file bundles: assets/ entries are moved up next to the note
 *   (folder archives keep their structure, even a folder that happens to be called "assets")
 */
export function planRestore(archivePaths: string[], outputFolder: string, originalName: string): RestoreItem[] {
  const hasTextMd = archivePaths.includes("text.md");
  const items: RestoreItem[] = [];

  for (const archivePath of archivePaths) {
    if (archivePath.endsWith("/")) continue; // directory entry
    if (isMetadataFile(archivePath)) continue;
    if (!isSafeArchivePath(archivePath)) continue; // never write outside the output folder

    let outputName = archivePath;
    if (hasTextMd && archivePath === "text.md") {
      outputName = `${originalName}.md`;
    } else if (hasTextMd && archivePath.startsWith("assets/")) {
      outputName = archivePath.substring("assets/".length);
    }

    items.push({ archivePath, vaultPath: `${outputFolder}/${outputName}` });
  }

  return items;
}

/**
 * Builds the link resolver used when restoring: links pointing to a file of the archive
 * are rewritten to the full vault path of the restored file (markdown targets without ".md").
 * Matching order: exact archive path, path with ".md", then unique file name.
 */
export function createRestoreLinkResolver(items: RestoreItem[]): (linkPath: string) => string | null {
  const resolve = createPathResolver(items.map((item) => [item.archivePath, item.vaultPath]));
  const toLink = (vaultPath: string) => (vaultPath.toLowerCase().endsWith(".md") ? vaultPath.slice(0, -3) : vaultPath);
  return (linkPath: string) => {
    const target = resolve(linkPath);
    return target === null ? null : toLink(target);
  };
}

/**
 * Maps link targets to new paths, given pairs [old path, new path] (new paths keep their extension).
 * Matching order: exact old path, old path with ".md", then unique file name.
 */
export function createPathResolver(pairs: [string, string][]): (linkPath: string) => string | null {
  const byPath = new Map<string, string>();
  const byName = new Map<string, string[]>();

  for (const [from, to] of pairs) {
    byPath.set(from, to);
    const name = from.split("/").pop() || from;
    const list = byName.get(name) || [];
    list.push(to);
    byName.set(name, list);
  }

  return (linkPath: string) => {
    const path = linkPath.replace(/^\.\//, "");
    const exact = byPath.get(path) ?? byPath.get(`${path}.md`);
    if (exact) return exact;

    const name = path.split("/").pop() || path;
    const candidates = byName.get(name) ?? byName.get(`${name}.md`);
    if (candidates && candidates.length === 1) return candidates[0];

    return null;
  };
}

// ==================== Markdown links ====================

/** Encodes a path for a standard Markdown link target (spaces, brackets). */
export function encodeLinkTarget(path: string): string {
  return path
    .replace(/%/g, "%25")
    .replace(/ /g, "%20")
    .replace(/\(/g, "%28")
    .replace(/\)/g, "%29")
    .replace(/</g, "%3C")
    .replace(/>/g, "%3E");
}

/** Decodes a standard Markdown link target (also the <...> form). */
export function decodeLinkTarget(target: string): string {
  const raw = target.startsWith("<") && target.endsWith(">") ? target.slice(1, -1) : target;
  try {
    return decodeURI(raw.replace(/%28/gi, "(").replace(/%29/gi, ")"));
  } catch {
    return raw;
  }
}

/**
 * Matches [text](target "title") and ![alt](target). The target may contain balanced parentheses
 * like "Rental car (airport)/voucher.pdf" (CommonMark), Obsidian writes them unencoded.
 */
const MARKDOWN_LINK_REGEX = /(!?)\[([^\]]*)\]\(\s*(<[^>]*>|(?:[^()\s]|\([^()\s]*\))+)((?:\s+"[^"]*")?)\s*\)/g;

/**
 * Rewrites the targets of standard Markdown links and embeds that point to local files.
 * `resolve` gets the decoded path (without #anchor) and returns the new path or null to keep it.
 */
export function rewriteMarkdownLinks(content: string, resolve: (linkPath: string) => string | null): string {
  return content.replace(MARKDOWN_LINK_REGEX, (match: string, bang: string, text: string, target: string, title: string) => {
    if (/^[a-z][a-z0-9+.-]*:/i.test(target) || target.startsWith("#")) return match; // URL, mail, anchor
    const decoded = decodeLinkTarget(target);
    const hashIdx = decoded.indexOf("#");
    const path = hashIdx === -1 ? decoded : decoded.substring(0, hashIdx);
    const anchor = hashIdx === -1 ? "" : decoded.substring(hashIdx + 1);
    const newPath = path ? resolve(path) : null;
    if (newPath === null) return match;
    const anchorPart = anchor ? `#${encodeLinkTarget(anchor)}` : "";
    return `${bang}[${text}](${encodeLinkTarget(newPath)}${anchorPart}${title})`;
  });
}

/**
 * Points all links to a file that was renamed or moved inside the archive (`oldPath` -> `newPath`)
 * to its new place: wiki links and standard Markdown links (also URL-encoded, with #anchor or |alias).
 * Links with the full path get the new path (with or without ".md", as before);
 * links with only the file name keep working after a move and only change on a rename.
 */
export function retargetLinks(content: string, oldPath: string, newPath: string): string {
  const baseName = (p: string) => p.split("/").pop() || p;
  const stripMd = (p: string) => p.replace(/\.md$/i, "");
  const oldIsMd = /\.md$/i.test(oldPath);
  const oldName = baseName(oldPath);
  const newName = baseName(newPath);

  const resolve = (link: string): string | null => {
    const path = link.replace(/^\.\//, "");
    if (path === oldPath) return newPath;
    if (oldIsMd && path === stripMd(oldPath)) return stripMd(newPath);
    if (!path.includes("/")) {
      if (oldName === newName) return null;
      if (path === oldName) return newName;
      if (oldIsMd && path === stripMd(oldName)) return stripMd(newName);
    }
    return null;
  };

  return rewriteMarkdownLinks(rewriteWikiLinks(content, resolve), resolve);
}

/** Folder part of a path inside the archive ("" for the top level). */
export function parentFolder(path: string): string {
  const idx = path.lastIndexOf("/");
  return idx === -1 ? "" : path.substring(0, idx);
}

/** All folders of the archive (derived from the file paths), sorted, without the top level. */
export function listFolders(paths: string[]): string[] {
  const folders = new Set<string>();
  for (const p of paths) {
    let folder = parentFolder(p);
    while (folder) {
      folders.add(folder);
      folder = parentFolder(folder);
    }
  }
  return [...folders].sort((a, b) => a.localeCompare(b));
}

/** Is `path` inside `folder` (at any depth)? The top level "" contains everything. */
export function isInFolder(path: string, folder: string): boolean {
  return folder === "" || path.startsWith(`${folder}/`);
}

/**
 * Moving/renaming a folder: [old path, new path] for every file inside it.
 * null if the target is the folder itself or lies inside it.
 */
export function planFolderMove(paths: string[], folder: string, newFolder: string): [string, string][] | null {
  if (!folder || newFolder === folder || isInFolder(newFolder, folder)) return null;
  return paths
    .filter((p) => isInFolder(p, folder))
    .map((p) => [p, `${newFolder ? `${newFolder}/` : ""}${p.substring(folder.length + 1)}`]);
}

/** A file or folder name typed by the user: trimmed, without slashes or other forbidden characters. null if invalid. */
export function validateName(input: string): string | null {
  const name = input.trim();
  if (!name || name === "." || name === ".." || /[\\/:*?"<>|#^[\]]/.test(name)) return null;
  return name;
}

/** File name of an added file: characters that break paths or Obsidian links are replaced with "-". */
export function sanitizeFileName(name: string): string {
  const cleaned = name.replace(/[\\/:*?"<>|#^[\]]/g, "-").trim();
  return cleaned && cleaned !== "." && cleaned !== ".." ? cleaned : "Datei";
}

/** First free path: "a.png", then "a (2).png", "a (3).png", ... */
export function uniquePath(path: string, exists: (p: string) => boolean): string {
  if (!exists(path)) return path;
  const slash = path.lastIndexOf("/");
  const dot = path.lastIndexOf(".");
  const hasExt = dot > slash + 1;
  const stem = hasExt ? path.substring(0, dot) : path;
  const ext = hasExt ? path.substring(dot) : "";
  for (let n = 2; ; n++) {
    const candidate = `${stem} (${n})${ext}`;
    if (!exists(candidate)) return candidate;
  }
}

/** Cleans a folder name typed by the user: no leading/trailing slashes, no empty or ".." parts. null if invalid. */
export function normalizeFolderPath(input: string): string | null {
  const parts = input.split("/").map((p) => p.trim()).filter((p) => p.length > 0);
  if (parts.some((p) => p === "." || p === ".." || /[\\:]/.test(p))) return null;
  return parts.join("/");
}

const IMAGE_EXTENSIONS = /\.(png|jpe?g|gif|webp|svg|bmp|avif)$/i;

/**
 * Converts Obsidian wiki links/embeds that point to archive files into standard Markdown links
 * (TextBundle readers don't understand [[...]]). Links the resolver doesn't know stay unchanged.
 * Image and PDF embeds stay embeds, note embeds become links.
 */
export function wikiLinksToMarkdown(content: string, resolve: (linkPath: string) => string | null): string {
  return content.replace(WIKI_LINK_REGEX, (match: string, prefix: string, linkPath: string, anchor: string | undefined, alias: string | undefined) => {
    const target = resolve(linkPath.trim());
    if (target === null) return match;

    const aliasText = alias ? alias.replace(/^\\?\|/, "").trim() : "";
    const anchorText = anchor ? anchor.slice(1) : "";
    const isEmbed = prefix === "![[";
    const href = encodeLinkTarget(target) + (anchorText ? `#${encodeLinkTarget(anchorText)}` : "");

    if (isEmbed && IMAGE_EXTENSIONS.test(target)) {
      const alt = /^\d+(x\d+)?$/.test(aliasText) ? "" : aliasText; // "|300" is a size, not a caption
      return `![${alt}](${href})`;
    }

    const name = (linkPath.trim().split("/").pop() || linkPath).replace(/\.md$/i, "");
    const label = aliasText || (anchorText ? `${name} › ${anchorText}` : name);
    const bang = isEmbed && /\.pdf$/i.test(target) ? "!" : "";
    return `${bang}[${label}](${href})`;
  });
}

// ==================== TextBundle standard ====================

/** Key of this plugin's own data in info.json (TextBundle: app-specific data in a nested dictionary). */
export const TEXTPACK_INFO_KEY = "com.obsidian.textpack";

const isMarkdownPath = (p: string) => p.toLowerCase().endsWith(".md");

function contentFiles(paths: string[]): string[] {
  return paths.filter((p) => !p.endsWith("/") && !isMetadataFile(p) && isSafeArchivePath(p));
}

/** TextBundle: exactly one text file `text.md` at the top level, everything else in `assets/`. */
export function isTextBundleCompliant(paths: string[]): boolean {
  const files = contentFiles(paths);
  return files.includes("text.md") && files.every((p) => p === "text.md" || p.startsWith("assets/"));
}

/** Heading of the list of files text.md doesn't link to (added at its end when converting). */
/**
 * Default heading of that list. The app passes the heading in its language ("Further files" in English);
 * all known headings are recognized when the list is rebuilt, so switching the language doesn't duplicate it.
 */
export const DEFAULT_FILE_LIST_HEADING = "Weitere Dateien";
const KNOWN_FILE_LIST_HEADINGS = ["Weitere Dateien", "Further files"];

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function fileListPattern(extraHeading?: string): string {
  const headings = [...new Set([...KNOWN_FILE_LIST_HEADINGS, ...(extraHeading ? [extraHeading] : [])])];
  return `## (?:${headings.map(escapeRegExp).join("|")})`;
}

/** Removes the generated file list ("## Weitere Dateien" + links) at the end of text.md, if it only consists of links. */
export function stripGeneratedFileList(text: string, heading?: string): string {
  const pattern = new RegExp(`\\n*${fileListPattern(heading)}\\n+(?:- \\[[^\\]\\n]*\\]\\([^)\\n]*\\)\\n?)+\\s*$`);
  return pattern.test(text) ? text.replace(pattern, "\n") : text;
}

/** Link targets listed in the generated file list at the end of text.md (decoded). */
export function listedFiles(text: string, heading?: string): string[] {
  const match = new RegExp(`${fileListPattern(heading)}\\n+((?:- \\[[^\\]\\n]*\\]\\([^)\\n]*\\)\\n?)+)\\s*$`).exec(text);
  if (!match) return [];
  return [...match[1].matchAll(/\]\(([^)\n]*)\)/g)].map((m) => decodeLinkTarget(m[1]));
}

export interface TextBundleConversion {
  /** old archive path -> new archive path (for every content file) */
  moves: Record<string, string>;
  /** new contents of all Markdown files, keyed by new path (always includes text.md) */
  texts: Record<string, string>;
  /** Markdown file that became text.md (null if a new text.md was created) */
  mainOriginal: string | null;
}

/**
 * Makes an archive TextBundle-compliant:
 * - the first Markdown file (as shown in the file list) becomes `text.md`
 *   (if there is none, a `text.md` with a title is created)
 * - all other files move to `assets/` (keeping their folders, files already in assets/ stay)
 * - links in all Markdown files are pointed to the new paths; in text.md they become standard
 *   Markdown links, because other apps don't understand [[...]]
 * - files that can't be reached from text.md via links (directly or through other notes)
 *   are listed at its end under "Weitere Dateien"
 * `markdown` holds the contents of all Markdown files by their current path.
 */
export function convertToTextBundle(
  paths: string[],
  markdown: Record<string, string>,
  title: string,
  /** extra [old path, new path] pairs for links, e.g. the original name of text.md when refreshing */
  aliases: [string, string][] = [],
  /** heading of the generated file list at the end of text.md (in the app's language) */
  fileListHeading: string = DEFAULT_FILE_LIST_HEADING
): TextBundleConversion {
  const files = contentFiles(paths).sort(compareTreeOrder);
  const mainOriginal = files.includes("text.md") ? "text.md" : pickInitialFile(files.filter(isMarkdownPath));

  const moves: Record<string, string> = {};
  const taken = new Set<string>(["text.md"]);
  if (mainOriginal) moves[mainOriginal] = "text.md";

  for (const p of files) {
    if (p !== mainOriginal && p.startsWith("assets/")) {
      moves[p] = p;
      taken.add(p);
    }
  }
  for (const p of files) {
    if (moves[p]) continue;
    let target = `assets/${p}`;
    const dot = target.lastIndexOf(".");
    const stem = dot > target.lastIndexOf("/") ? target.substring(0, dot) : target;
    const ext = dot > target.lastIndexOf("/") ? target.substring(dot) : "";
    for (let n = 2; taken.has(target); n++) target = `${stem} (${n})${ext}`;
    moves[p] = target;
    taken.add(target);
  }

  const resolve = createPathResolver([...Object.entries(moves), ...aliases]);
  const texts: Record<string, string> = {};

  // Links between the files (new paths), to find what can be reached from text.md
  const links = new Map<string, Set<string>>();
  const tracking = (from: string) => (linkPath: string) => {
    const target = resolve(linkPath);
    if (target !== null && target !== from) {
      if (!links.has(from)) links.set(from, new Set());
      links.get(from)!.add(target);
    }
    return target;
  };

  // Other Markdown files: keep wiki links, only point them to the new paths
  for (const [from, to] of Object.entries(moves)) {
    if (from === mainOriginal || !isMarkdownPath(from)) continue;
    const track = tracking(to);
    texts[to] = rewriteMarkdownLinks(rewriteWikiLinks(markdown[from] ?? "", track), track);
  }

  // text.md: standard links. An existing list from an earlier conversion is rebuilt (refresh).
  let main = mainOriginal ? stripGeneratedFileList(markdown[mainOriginal] ?? "", fileListHeading) : `# ${title}\n`;
  const trackMain = tracking("text.md");
  main = rewriteMarkdownLinks(wikiLinksToMarkdown(main, trackMain), trackMain);

  // Listed at the end: only files that can't be reached from text.md via links (also through other notes).
  // Notes first, notes nobody links to before linked ones, so a listed note makes its links reachable.
  const reachable = new Set<string>(["text.md"]);
  const visit = (start: string) => {
    const stack = [start];
    while (stack.length > 0) {
      for (const target of links.get(stack.pop()!) ?? []) {
        if (!reachable.has(target)) {
          reachable.add(target);
          stack.push(target);
        }
      }
    }
  };
  visit("text.md");

  const linkedBy = (p: string) => [...links.values()].filter((targets) => targets.has(p)).length;
  const candidates = Object.values(moves)
    .filter((p) => !reachable.has(p))
    .sort(
      (a, b) =>
        Number(isMarkdownPath(b)) - Number(isMarkdownPath(a)) ||
        Number(linkedBy(a) > 0) - Number(linkedBy(b) > 0) ||
        compareTreeOrder(a, b)
    );
  const unlinked: string[] = [];
  for (const p of candidates) {
    if (reachable.has(p)) continue;
    unlinked.push(p);
    reachable.add(p);
    visit(p);
  }

  if (unlinked.length > 0) {
    const list = unlinked.map((p) => {
      const name = (p.split("/").pop() || p).replace(/\.md$/i, "");
      return `- [${name}](${encodeLinkTarget(p)})`;
    });
    main = `${main.replace(/\s+$/, "")}\n\n## ${fileListHeading}\n\n${list.join("\n")}\n`;
  }
  texts["text.md"] = main;

  return { moves, texts, mainOriginal };
}

// ==================== Editing ====================

/**
 * When saving an edited file while the archive changed on disk: is the file itself affected?
 * `theirs` = file content in the archive on disk (null if it no longer exists there),
 * `base` = content when editing started / last saved, `mine` = editor content.
 * Only a real conflict when the file was changed elsewhere to something other than our version.
 */
export function isConflictingChange(theirs: string | null, base: string, mine: string): boolean {
  return theirs !== null && theirs !== base && theirs !== mine;
}

// ==================== Index file ====================

/**
 * Wraps text in a fenced code block. Obsidian (links, tags, backlinks), Tasks and Dataview
 * ignore code blocks, while full-text search tools like Omnisearch still index the text.
 * The fence is longer than any backtick run in the content so it can't be closed early.
 */
export function fenceText(content: string): string {
  const runs: string[] = content.match(/`+/g) || [];
  const longestRun = runs.reduce((max, run) => Math.max(max, run.length), 0);
  const fence = "`".repeat(Math.max(3, longestRun + 1));
  return `${fence}text\n${content}\n${fence}`;
}

/** obsidian:// URI that opens a file inside an archive via the plugin's protocol handler. */
export function buildOpenUri(archivePath: string, innerPath: string): string {
  return `obsidian://textpack?archive=${encodeURIComponent(archivePath)}&file=${encodeURIComponent(innerPath)}`;
}

// ==================== Attachments ====================

const EMBED_EXTENSIONS = /\.(png|jpe?g|gif|webp|svg|bmp|avif|pdf|mp3|m4a|wav|ogg|flac|mp4|mov|webm)$/i;

/**
 * Folder for attachments dropped/pasted into a note: `assets/` in TextBundle archives
 * (and for text.md), otherwise the note's own folder.
 */
export function attachmentFolder(notePath: string, archiveIsStandard: boolean): string {
  return archiveIsStandard || notePath === "text.md" ? "assets" : parentFolder(notePath);
}

/**
 * Link inserted for an attachment: embeds for images, PDFs, audio and video, links otherwise.
 * `standard` = Markdown link (text.md of TextBundles), else an Obsidian wiki link with the archive path.
 */
export function attachmentLink(path: string, standard: boolean): string {
  const embed = EMBED_EXTENSIONS.test(path);
  const name = path.split("/").pop() || path;
  if (standard) {
    const label = embed && IMAGE_EXTENSIONS.test(path) ? "" : name.replace(/\.md$/i, "");
    return `${embed ? "!" : ""}[${label}](${encodeLinkTarget(path)})`;
  }
  if (/\.md$/i.test(path)) return `[[${path.slice(0, -3)}]]`;
  return `${embed ? "!" : ""}[[${path}]]`;
}

/** Name for a pasted image without a real file name ("image.png"), like Obsidian: "Pasted image 20261123145501.png". */
export function pastedFileName(name: string, now: Date): string {
  if (!/^image\.[a-z0-9]+$/i.test(name)) return name;
  const pad = (n: number) => String(n).padStart(2, "0");
  const stamp = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
  return `Pasted image ${stamp}${name.substring(name.lastIndexOf("."))}`;
}

/** 1536 -> "1,5 KB" (German) / "1.5 KB" (English) */
export function formatBytes(bytes: number, locale = "de-DE"): string {
  if (bytes < 1024) return `${bytes} B`;
  const units = ["KB", "MB", "GB"];
  let value = bytes / 1024;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit++;
  }
  return `${value.toLocaleString(locale, { maximumFractionDigits: 1 })} ${units[unit]}`;
}

// ==================== .textpack <-> .textbundle ====================

export const TEXTBUNDLE_SUFFIX = ".textbundle";

/** "Termine/Reise.textpack" -> "Termine/Reise.textbundle" */
export function bundlePathForArchive(archivePath: string): string {
  return archivePath.replace(/\.textpack$/i, "") + TEXTBUNDLE_SUFFIX;
}

/** "Termine/Reise.textbundle" -> "Termine/Reise.textpack" */
export function archivePathForBundle(bundlePath: string): string {
  return bundlePath.replace(/\.textbundle$/i, "") + ".textpack";
}

export interface StandardEntry {
  /** path in the standard layout */
  path: string;
  /** path of the source file (copy its data), or null when `text` is given */
  source: string | null;
  /** new text (Markdown files whose links were changed) */
  text?: string;
}

export interface StandardLayout {
  entries: StandardEntry[];
  /** (possibly empty) folders to create */
  folders: string[];
  info: Record<string, unknown>;
}

/**
 * Content of an archive in the TextBundle standard layout (text.md + assets/), as used for
 * .textbundle folders. Already standard archives stay as they are; others are converted like
 * "In TextBundle-Standardformat umwandeln" (convertToTextBundle). `info` is the parsed info.json (or null).
 */
export function planStandardLayout(
  paths: string[],
  folderEntries: string[],
  markdown: Record<string, string>,
  title: string,
  info: Record<string, unknown> | null,
  fileListHeading: string = DEFAULT_FILE_LIST_HEADING
): StandardLayout {
  const files = paths.filter((p) => !p.endsWith("/") && !isMetadataFile(p) && isSafeArchivePath(p));
  const newInfo: Record<string, unknown> = info ?? { version: 2, type: "net.daringfireball.markdown", transient: false };
  const folders = folderEntries
    .map((f) => f.replace(/\/+$/, ""))
    .filter((f) => f.length > 0 && isSafeArchivePath(f));

  if (isTextBundleCompliant(files)) {
    return { entries: files.map((p) => ({ path: p, source: p })), folders, info: newInfo };
  }

  const conversion = convertToTextBundle(files, markdown, title, [], fileListHeading);
  if (conversion.mainOriginal && conversion.mainOriginal !== "text.md") {
    const own = (newInfo[TEXTPACK_INFO_KEY] as Record<string, unknown> | undefined) ?? {};
    newInfo[TEXTPACK_INFO_KEY] = { ...own, version: 1, originalTextName: conversion.mainOriginal.split("/").pop() };
  }
  const entries: StandardEntry[] = Object.entries(conversion.moves).map(([from, to]) =>
    conversion.texts[to] !== undefined ? { path: to, source: null, text: conversion.texts[to] } : { path: to, source: from }
  );
  if (!conversion.mainOriginal) entries.unshift({ path: "text.md", source: null, text: conversion.texts["text.md"] });
  return {
    entries,
    folders: folders.map((f) => (f === "assets" || f.startsWith("assets/") ? f : `assets/${f}`)),
    info: newInfo,
  };
}
