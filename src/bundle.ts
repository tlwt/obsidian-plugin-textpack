import { App, TFile, TFolder, Vault } from "obsidian";
import JSZip from "jszip";
import { extractPdfText } from "./pdf";
import { t } from "./i18n";
import {
  INFO_FILE,
  SEARCH_INDEX_FILE,
  archivePathForBundle,
  bundlePathForArchive,
  planStandardLayout,
} from "./utils";

/**
 * Converts between .textpack (zip, opened in the archive view) and .textbundle (a normal folder
 * in the vault with text.md, assets/ and info.json; Obsidian indexes its notes like any other).
 * The source goes to the system trash afterwards.
 */
export class BundleConverter {
  constructor(private app: App) {}

  /** .textpack -> .textbundle folder next to it. Non-standard archives are standardized on the way. */
  async textpackToBundle(file: TFile): Promise<TFolder> {
    const { vault } = this.app;
    const targetPath = bundlePathForArchive(file.path);
    if (vault.getAbstractFileByPath(targetPath)) throw new Error(t("plugin.convert.errorExists", { path: targetPath }));

    const zip = await JSZip.loadAsync(await vault.readBinary(file));
    const paths = Object.keys(zip.files).filter((p) => !zip.files[p].dir);
    const folderEntries = Object.keys(zip.files).filter((p) => zip.files[p].dir);
    const layout = await this.planLayout(zip, paths, folderEntries, file.basename);

    await this.ensureFolder(targetPath);
    for (const folder of layout.folders) await this.ensureFolder(`${targetPath}/${folder}`);
    await vault.create(`${targetPath}/${INFO_FILE}`, JSON.stringify(layout.info, null, 2));
    for (const entry of layout.entries) {
      const path = `${targetPath}/${entry.path}`;
      await this.ensureFolder(path.substring(0, path.lastIndexOf("/")));
      if (entry.text !== undefined) {
        await vault.create(path, entry.text);
      } else if (entry.source) {
        await vault.createBinary(path, await zip.files[entry.source].async("arraybuffer"));
      }
    }

    const folder = vault.getAbstractFileByPath(targetPath);
    if (!(folder instanceof TFolder)) throw new Error(t("plugin.convert.errorNoFolder"));
    return folder;
  }

  /**
   * Brings a .textpack into the TextBundle standard layout in place (text.md + assets/, links adjusted,
   * search index carried over). Returns false if the archive already was standard.
   */
  async standardizeTextpack(file: TFile): Promise<boolean> {
    const zip = await JSZip.loadAsync(await this.app.vault.readBinary(file));
    const paths = Object.keys(zip.files).filter((p) => !zip.files[p].dir);
    const folderEntries = Object.keys(zip.files).filter((p) => zip.files[p].dir);
    const layout = await this.planLayout(zip, paths, folderEntries, file.basename);
    if (layout.entries.every((e) => e.source === e.path && e.text === undefined)) return false;

    let oldIndex: Record<string, string> = {};
    try {
      const parsed: unknown = JSON.parse((await zip.files[SEARCH_INDEX_FILE]?.async("string")) ?? "{}");
      if (parsed && typeof parsed === "object") oldIndex = parsed as Record<string, string>;
    } catch {
      oldIndex = {};
    }

    const newZip = new JSZip();
    for (const folder of layout.folders) newZip.folder(folder);
    newZip.file(INFO_FILE, JSON.stringify(layout.info, null, 2));
    const index: Record<string, string> = {};
    for (const entry of layout.entries) {
      if (entry.text !== undefined) {
        newZip.file(entry.path, entry.text);
        index[entry.path] = entry.text;
      } else if (entry.source) {
        newZip.file(entry.path, await zip.files[entry.source].async("arraybuffer"));
        if (typeof oldIndex[entry.source] === "string") index[entry.path] = oldIndex[entry.source];
      }
    }
    newZip.file(SEARCH_INDEX_FILE, JSON.stringify(index));
    await this.app.vault.modifyBinary(file, await newZip.generateAsync({ type: "arraybuffer" }));
    return true;
  }

  /** .textbundle folder -> .textpack next to it (with search index for the archive view). */
  async bundleToTextpack(folder: TFolder): Promise<TFile> {
    const { vault } = this.app;
    const targetPath = archivePathForBundle(folder.path);
    if (vault.getAbstractFileByPath(targetPath)) throw new Error(t("plugin.convert.errorExists", { path: targetPath }));

    const zip = new JSZip();
    const index: Record<string, string> = {};
    const files: TFile[] = [];
    const emptyFolders: string[] = [];
    Vault.recurseChildren(folder, (child) => {
      if (child instanceof TFile) files.push(child);
      else if (child instanceof TFolder && child !== folder && child.children.length === 0) emptyFolders.push(child.path);
    });

    const relative = (path: string) => path.substring(folder.path.length + 1);
    for (const dir of emptyFolders) zip.folder(relative(dir));
    for (const file of files) {
      const path = relative(file.path);
      if (path === SEARCH_INDEX_FILE) continue;
      const data = await vault.readBinary(file);
      zip.file(path, data);
      const ext = file.extension.toLowerCase();
      if (ext === "md" || ext === "txt") {
        index[path] = new TextDecoder().decode(data);
      } else if (ext === "pdf") {
        try {
          index[path] = await extractPdfText(data);
        } catch (e) {
          console.error("TextPack: Failed to extract PDF text:", path, e);
        }
      }
    }
    if (!zip.files[INFO_FILE]) {
      zip.file(INFO_FILE, JSON.stringify({ version: 2, type: "net.daringfireball.markdown", transient: false }, null, 2));
    }
    zip.file(SEARCH_INDEX_FILE, JSON.stringify(index));

    return vault.createBinary(targetPath, await zip.generateAsync({ type: "arraybuffer" }));
  }

  /** Standard layout of a zip's content (see planStandardLayout). */
  private async planLayout(zip: JSZip, paths: string[], folderEntries: string[], title: string) {
    const markdown: Record<string, string> = {};
    for (const p of paths) {
      if (p.toLowerCase().endsWith(".md")) markdown[p] = await zip.files[p].async("string");
    }
    let info: Record<string, unknown> | null = null;
    try {
      const parsed: unknown = JSON.parse((await zip.files[INFO_FILE]?.async("string")) ?? "null");
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) info = parsed as Record<string, unknown>;
    } catch {
      info = null;
    }

    return planStandardLayout(paths, folderEntries, markdown, title, info, t("plugin.fileListHeading"));
  }

  private async ensureFolder(path: string): Promise<void> {
    if (!path || this.app.vault.getAbstractFileByPath(path)) return;
    const parent = path.substring(0, path.lastIndexOf("/"));
    if (parent) await this.ensureFolder(parent);
    await this.app.vault.createFolder(path);
  }
}
