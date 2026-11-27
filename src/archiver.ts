import { App, Notice, TFile, TFolder } from "obsidian";
import { t } from "./i18n";
import JSZip from "jszip";
import { FileEntry, TextPackSettings, TEXTPACK_EXTENSION } from "./types";
import { extractPdfText } from "./pdf";
import {
  isSafeArchivePath,
  SEARCH_INDEX_FILE,
  createPathResolver,
  createRestoreLinkResolver,
  planRestore,
  rewriteMarkdownLinks,
  rewriteWikiLinks,
  TEXTPACK_INFO_KEY,
} from "./utils";

interface TextBundleInfo {
  version: number;
  type: string;
  transient: boolean;
  creatorIdentifier: string;
  sourceURL?: string;
}

export class Archiver {
  private app: App;
  private settings: TextPackSettings;

  constructor(app: App, settings: TextPackSettings) {
    this.app = app;
    this.settings = settings;
  }

  updateSettings(settings: TextPackSettings): void {
    this.settings = settings;
  }

  private createInfoJson(sourceURL?: string): TextBundleInfo {
    return {
      version: 2,
      type: "net.daringfireball.markdown",
      transient: false,
      creatorIdentifier: "com.obsidian.textpack",
      sourceURL: sourceURL,
    };
  }

  async archiveFolder(folder: TFolder, targetZipPath: string): Promise<{ zipPath: string; entries: FileEntry[] }> {
    const zip = new JSZip();
    const entries: FileEntry[] = [];
    const basePath = folder.path;

    // Add info.json for TextBundle compatibility
    const info = this.createInfoJson(folder.path);
    zip.file("info.json", JSON.stringify(info, null, 2));

    // First pass: collect all files and build path mapping (original path -> archive path)
    const pathMapping = new Map<string, string>();
    await this.collectPathMapping(folder, basePath, pathMapping, false);

    // Second pass: add files to zip with corrected links
    await this.addFolderToZip(zip, folder, basePath, entries, false, pathMapping);

    // Create search index for fast full-text search
    const searchIndex = this.createSearchIndex(entries);
    zip.file(SEARCH_INDEX_FILE, JSON.stringify(searchIndex));

    const zipData = await zip.generateAsync({ type: "arraybuffer" });

    // Check if file already exists and overwrite
    const existingFile = this.app.vault.getAbstractFileByPath(targetZipPath);
    if (existingFile instanceof TFile) {
      await this.app.vault.modifyBinary(existingFile, zipData);
    } else {
      await this.app.vault.createBinary(targetZipPath, zipData);
    }

    if (this.settings.deleteOriginalAfterArchive) {
      await this.app.fileManager.trashFile(folder);
    }

    return { zipPath: targetZipPath, entries };
  }

  async archiveFile(file: TFile, targetZipPath: string): Promise<{ zipPath: string; entries: FileEntry[] }> {
    const zip = new JSZip();
    const entries: FileEntry[] = [];

    // Add info.json for TextBundle compatibility
    const info = this.createInfoJson(file.path);
    zip.file("info.json", JSON.stringify(info, null, 2));

    // For single file, use text.md as per TextBundle spec
    const content = await this.app.vault.read(file);
    zip.file("text.md", content);
    entries.push({
      path: "text.md",
      isMarkdown: true,
      content,
    });

    // If including attachments, find and add linked files to assets/
    if (this.settings.includeAttachments) {
      await this.addLinkedAttachments(zip, file, entries);
    }

    // Create search index for fast full-text search
    const searchIndex = this.createSearchIndex(entries);
    zip.file(SEARCH_INDEX_FILE, JSON.stringify(searchIndex));

    const zipData = await zip.generateAsync({ type: "arraybuffer" });

    // Check if file already exists and overwrite
    const existingFile = this.app.vault.getAbstractFileByPath(targetZipPath);
    if (existingFile instanceof TFile) {
      await this.app.vault.modifyBinary(existingFile, zipData);
    } else {
      await this.app.vault.createBinary(targetZipPath, zipData);
    }

    if (this.settings.deleteOriginalAfterArchive) {
      await this.app.fileManager.trashFile(file);
    }

    return { zipPath: targetZipPath, entries };
  }

  private async collectPathMapping(
    folder: TFolder,
    basePath: string,
    pathMapping: Map<string, string>,
    useAssetsFolder: boolean
  ): Promise<void> {
    for (const child of folder.children) {
      if (child instanceof TFile) {
        let relativePath = basePath ? child.path.replace(basePath + "/", "") : child.name;
        const isMarkdown = child.extension === "md";

        if (useAssetsFolder && !isMarkdown && this.isAssetFile(child.extension) && !relativePath.includes("/")) {
          relativePath = `assets/${child.name}`;
        }

        pathMapping.set(child.path, relativePath);
      } else if (child instanceof TFolder) {
        await this.collectPathMapping(child, basePath, pathMapping, useAssetsFolder);
      }
    }
  }

  private async addFolderToZip(
    zip: JSZip,
    folder: TFolder,
    basePath: string,
    entries: FileEntry[],
    useAssetsFolder: boolean = true,
    pathMapping?: Map<string, string>
  ): Promise<void> {
    for (const child of folder.children) {
      if (child instanceof TFile) {
        await this.addFileToZip(zip, child, basePath, entries, useAssetsFolder, pathMapping);
      } else if (child instanceof TFolder) {
        await this.addFolderToZip(zip, child, basePath, entries, useAssetsFolder, pathMapping);
      }
    }
  }

  private isAssetFile(extension: string): boolean {
    const assetExtensions = [
      "png", "jpg", "jpeg", "gif", "webp", "svg", "bmp", "ico",
      "pdf", "doc", "docx", "xls", "xlsx", "ppt", "pptx",
      "mp3", "wav", "ogg", "m4a", "flac",
      "mp4", "webm", "mov", "avi", "mkv",
      "zip", "rar", "7z", "tar", "gz"
    ];
    return assetExtensions.includes(extension.toLowerCase());
  }

  private async addFileToZip(
    zip: JSZip,
    file: TFile,
    basePath: string,
    entries: FileEntry[],
    useAssetsFolder: boolean = true,
    pathMapping?: Map<string, string>
  ): Promise<void> {
    let relativePath = basePath ? file.path.replace(basePath + "/", "") : file.name;
    const isMarkdown = file.extension === "md";
    const isPdf = file.extension === "pdf";

    // For TextBundle compatibility: put assets in assets/ folder (only for single-file archives)
    // For folder archives, preserve the original folder structure
    if (useAssetsFolder && !isMarkdown && this.isAssetFile(file.extension) && !relativePath.includes("/")) {
      // Only flatten if it's a top-level file (no subfolder)
      relativePath = `assets/${file.name}`;
    }

    let content: string | undefined;
    const binaryContent = await this.app.vault.readBinary(file);

    // Extract PDF text BEFORE adding to zip (pdf.js may consume the ArrayBuffer)
    if (isPdf) {
      try {
        content = await extractPdfText(binaryContent);
      } catch (e) {
        console.error(`Failed to extract PDF text from ${file.path}:`, e);
      }
    }

    if (isMarkdown) {
      content = await this.app.vault.read(file);
      // Fix internal links to use archive-relative paths
      if (pathMapping) {
        content = this.fixInternalLinks(content, file.path, pathMapping);
      }
      zip.file(relativePath, content);
    } else {
      zip.file(relativePath, binaryContent);
    }

    entries.push({
      path: relativePath,
      isMarkdown,
      isPdf,
      content: (isMarkdown || isPdf) ? content : undefined,
    });
  }

  private fixInternalLinks(
    content: string,
    currentFilePath: string,
    pathMapping: Map<string, string>
  ): string {
    // Fix Obsidian-style embeds and links: ![[file]] and [[file]]
    return rewriteWikiLinks(content, (linkPath) => {
      // Resolve the linked file using Obsidian's resolver
      const linkedFile = this.app.metadataCache.getFirstLinkpathDest(linkPath, currentFilePath);
      // Replace with archive-internal path if the file is in our archive, else keep original
      return linkedFile instanceof TFile ? pathMapping.get(linkedFile.path) ?? null : null;
    });
  }

  private async addLinkedAttachments(
    zip: JSZip,
    file: TFile,
    entries: FileEntry[]
  ): Promise<void> {
    const content = await this.app.vault.read(file);
    const linkRegex = /!\[\[([^\]|]+)(?:\|[^\]]+)?\]\]|!\[.*?\]\(([^)]+)\)/g;
    let match;

    const addedPaths = new Set(entries.map((e) => e.path));

    while ((match = linkRegex.exec(content)) !== null) {
      const linkedPath = match[1] || match[2];
      if (!linkedPath) continue;

      // Resolve the linked file
      const linkedFile = this.app.metadataCache.getFirstLinkpathDest(
        linkedPath,
        file.path
      );

      if (linkedFile && linkedFile instanceof TFile) {
        const assetPath = `assets/${linkedFile.name}`;
        if (!addedPaths.has(assetPath)) {
          const binaryContent = await this.app.vault.readBinary(linkedFile);
          zip.file(assetPath, binaryContent);
          entries.push({
            path: assetPath,
            isMarkdown: false,
          });
          addedPaths.add(assetPath);
        }
      }
    }
  }

  /**
   * Restores an archive into a folder next to it.
   * `confirmOverwrite` is called with the vault paths that already exist; returning false aborts
   * without touching anything. Returns the output folder, or null if aborted.
   */
  async restoreArchive(
    zipFile: TFile,
    confirmOverwrite: (existingPaths: string[]) => Promise<boolean>
  ): Promise<string | null> {
    const zipData = await this.app.vault.readBinary(zipFile);
    const zip = await JSZip.loadAsync(zipData);

    // Determine output folder
    const outputFolder = zipFile.path.replace(new RegExp(`\\.${TEXTPACK_EXTENSION}$`), "");
    // text.md gets the archive name, or the name it had before converting to the TextBundle standard
    let originalName = zipFile.basename;
    try {
      const info = JSON.parse((await zip.files["info.json"]?.async("string")) ?? "{}") as Record<string, Record<string, unknown> | undefined> | null;
      const stored = info?.[TEXTPACK_INFO_KEY]?.originalTextName;
      if (typeof stored === "string" && stored.trim() && !/[\\/:]/.test(stored)) {
        originalName = stored.replace(/\.md$/i, "");
      }
    } catch {
      // no or invalid info.json
    }

    const archivePaths = Object.keys(zip.files).filter((p) => !zip.files[p].dir);
    const items = planRestore(archivePaths, outputFolder, originalName);
    const unsafe = archivePaths.filter((p) => !isSafeArchivePath(p)).length;
    if (unsafe > 0) new Notice(t("plugin.restore.skippedUnsafe", { count: unsafe }));

    // Ask before overwriting anything that already exists
    const existingPaths = items
      .map((item) => item.vaultPath)
      .filter((path) => this.app.vault.getAbstractFileByPath(path) !== null);
    if (existingPaths.length > 0 && !(await confirmOverwrite(existingPaths))) {
      return null;
    }

    // Links pointing into the archive are rewritten to the restored vault paths
    const resolveLink = createRestoreLinkResolver(items);
    const resolvePath = createPathResolver(items.map((item) => [item.archivePath, item.vaultPath]));

    if (!this.app.vault.getAbstractFileByPath(outputFolder)) {
      await this.app.vault.createFolder(outputFolder);
    }

    for (const item of items) {
      const zipEntry = zip.files[item.archivePath];

      // Ensure parent directories exist
      const parentPath = item.vaultPath.substring(0, item.vaultPath.lastIndexOf("/"));
      if (parentPath && !this.app.vault.getAbstractFileByPath(parentPath)) {
        await this.createFolderRecursive(parentPath);
      }

      const existing = this.app.vault.getAbstractFileByPath(item.vaultPath);

      if (item.vaultPath.toLowerCase().endsWith(".md")) {
        const text = rewriteMarkdownLinks(rewriteWikiLinks(await zipEntry.async("string"), resolveLink), resolvePath);
        if (existing instanceof TFile) {
          await this.app.vault.modify(existing, text);
        } else {
          await this.app.vault.create(item.vaultPath, text);
        }
      } else {
        const content = await zipEntry.async("arraybuffer");
        if (existing instanceof TFile) {
          await this.app.vault.modifyBinary(existing, content);
        } else {
          await this.app.vault.createBinary(item.vaultPath, content);
        }
      }
    }

    if (this.settings.deleteArchiveAfterRestore) {
      // Find and delete index file (might be in different location)
      const indexFile = await this.findIndexFileForArchive(zipFile);
      if (indexFile) {
        await this.app.fileManager.trashFile(indexFile);
      }
      // Delete archive
      await this.app.fileManager.trashFile(zipFile);
    }

    return outputFolder;
  }

  async findIndexFileForArchive(zipFile: TFile): Promise<TFile | null> {
    // First check next to the zip file
    const indexPath = zipFile.path + ".index.md";
    const directIndex = this.app.vault.getAbstractFileByPath(indexPath);
    if (directIndex instanceof TFile) {
      return directIndex;
    }

    // Search all .index.md files for one that references this archive
    const archiveName = zipFile.name;
    const allFiles = this.app.vault.getMarkdownFiles();

    for (const file of allFiles) {
      if (file.path.endsWith(".textpack.index.md")) {
        const cache = this.app.metadataCache.getFileCache(file);
        if (cache?.frontmatter?.archive === archiveName ||
            cache?.frontmatter?.archive_path === zipFile.path) {
          return file;
        }
      }
    }

    return null;
  }

  private async createFolderRecursive(path: string): Promise<void> {
    const parts = path.split("/");
    let currentPath = "";

    for (const part of parts) {
      currentPath = currentPath ? `${currentPath}/${part}` : part;
      const exists = this.app.vault.getAbstractFileByPath(currentPath);
      if (!exists) {
        await this.app.vault.createFolder(currentPath);
      }
    }
  }

  private createSearchIndex(entries: FileEntry[]): Record<string, string> {
    const index: Record<string, string> = {};

    for (const entry of entries) {
      if (entry.content) {
        // Store full text content for searching
        index[entry.path] = entry.content;
      }
    }

    return index;
  }
}
