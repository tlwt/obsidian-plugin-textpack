import { App, TFile } from "obsidian";
import { ArchiveMetadata, FileEntry, TextPackSettings } from "./types";
import { t } from "./i18n";
import { buildOpenUri, fenceText } from "./utils";

export class Indexer {
  private app: App;
  private settings: TextPackSettings;

  constructor(app: App, settings: TextPackSettings) {
    this.app = app;
    this.settings = settings;
  }

  updateSettings(settings: TextPackSettings): void {
    this.settings = settings;
  }

  async createIndex(
    zipPath: string,
    indexPath: string,
    entries: FileEntry[],
    sourceFolder: string
  ): Promise<string> {
    const archiveName = zipPath.split("/").pop() || zipPath;
    const metadata: ArchiveMetadata = {
      archive: archiveName,
      archivePath: zipPath,
      created: new Date().toISOString().split("T")[0],
      files: entries.length,
      sourceFolder,
    };

    const indexContent = this.generateIndexContent(metadata, entries);

    await this.app.vault.create(indexPath, indexContent);
    return indexPath;
  }

  /** Rewrites an existing index file (e.g. after the archive was edited in the viewer). */
  async updateIndex(indexFile: TFile, zipPath: string, entries: FileEntry[], sourceFolder: string): Promise<void> {
    const archiveName = zipPath.split("/").pop() || zipPath;
    const metadata: ArchiveMetadata = {
      archive: archiveName,
      archivePath: zipPath,
      created: new Date().toISOString().split("T")[0],
      files: entries.length,
      sourceFolder,
    };
    await this.app.vault.modify(indexFile, this.generateIndexContent(metadata, entries));
  }

  private generateIndexContent(
    metadata: ArchiveMetadata,
    entries: FileEntry[]
  ): string {
    const lines: string[] = [];

    // Frontmatter
    lines.push("---");
    lines.push(`archive: ${JSON.stringify(metadata.archive)}`);
    lines.push(`archive_path: ${JSON.stringify(metadata.archivePath)}`);
    lines.push(`created: ${metadata.created}`);
    lines.push(`files: ${metadata.files}`);
    lines.push(`source_folder: ${JSON.stringify(metadata.sourceFolder)}`);
    lines.push("---");
    lines.push("");

    // Title
    const titleName = metadata.archive.replace(".textpack", "");
    lines.push(`# ${t("plugin.index.title", { name: titleName })}`);
    lines.push("");

    // Link to archive
    lines.push(`> [!archive] [[${metadata.archivePath}|${t("plugin.index.openArchive")}]]`);
    lines.push("");

    // File list
    lines.push(`## ${t("plugin.index.fileList")}`);
    lines.push("");

    // Group files by directory
    const dirs = new Map<string, string[]>();
    for (const entry of entries) {
      const parts = entry.path.split("/");
      if (parts.length === 1) {
        // Root level
        if (!dirs.has("")) dirs.set("", []);
        dirs.get("")!.push(entry.path);
      } else {
        const dir = parts.slice(0, -1).join("/");
        if (!dirs.has(dir)) dirs.set(dir, []);
        dirs.get(dir)!.push(parts[parts.length - 1]);
      }
    }

    // Output tree structure
    const sortedDirs = Array.from(dirs.keys()).sort();
    for (const dir of sortedDirs) {
      if (dir) {
        lines.push(`- 📁 **${dir}/**`);
      }
      const files = dirs.get(dir)!.sort();
      for (const file of files) {
        const indent = dir ? "  " : "";
        const icon = this.getFileIcon(file);
        lines.push(`${indent}- ${icon} ${file}`);
      }
    }

    lines.push("");

    // Searchable content (Markdown and PDF)
    const textEntries = entries.filter((e) => (e.isMarkdown || e.isPdf) && e.content);
    if (textEntries.length > 0) {
      lines.push(`## ${t("plugin.index.content")}`);
      lines.push("");

      for (const entry of textEntries) {
        const icon = entry.isPdf ? "📄" : "📝";
        lines.push(`### ${icon} ${entry.path}`);
        lines.push("");
        // URI link: opens the file inside the archive, but is no wiki link (no graph/backlink noise)
        lines.push(`[${t("plugin.index.openInArchive")}](${buildOpenUri(metadata.archivePath, entry.path)})`);
        lines.push("");

        let content = entry.content || "";
        // Truncate if too long
        if (content.length > this.settings.maxIndexContentLength) {
          content =
            content.substring(0, this.settings.maxIndexContentLength) +
            `\n\n${t("plugin.index.truncated")}`;
        }

        // Code block: still found by full-text search (e.g. Omnisearch), but Obsidian,
        // Tasks and Dataview ignore links, tags and tasks of the archived text
        lines.push(fenceText(content));
        lines.push("");
        lines.push("---");
        lines.push("");
      }
    }

    return lines.join("\n");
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
}
