import { App, Modal } from "obsidian";
import { t, type TranslationKey } from "./i18n";

export interface ArchiveInfo {
  path: string;
  size: string;
  modified: string;
  fileCount: number;
  folderCount: number;
  standard: boolean;
  indexEntries: number;
  /** Parsed info.json (null if missing or broken) */
  info: Record<string, unknown> | null;
  /** info.json as stored in the archive */
  infoRaw: string | null;
}

const INFO_LABELS: Record<string, TranslationKey> = {
  version: "modal.info.label.version",
  type: "modal.info.label.type",
  transient: "modal.info.label.transient",
  creatorIdentifier: "modal.info.label.creatorIdentifier",
  creatorURL: "modal.info.label.creatorURL",
  sourceURL: "modal.info.label.sourceURL",
};

/** "Archiv-Infos": read-only overview of the archive and its info.json. */
export class ArchiveInfoModal extends Modal {
  constructor(app: App, private data: ArchiveInfo) {
    super(app);
  }

  onOpen(): void {
    const { contentEl, data } = this;
    this.titleEl.setText(t("modal.info.title"));
    contentEl.addClass("textpack-info-modal");

    const table = contentEl.createEl("table", { cls: "textpack-info-table" });
    const row = (label: string, value: string) => {
      const tr = table.createEl("tr");
      tr.createEl("th", { text: label });
      tr.createEl("td", { text: value });
    };

    row(t("modal.info.rowArchive"), data.path);
    row(t("modal.info.rowSize"), data.size);
    row(t("modal.info.rowModified"), data.modified);
    row(t("modal.info.rowContent"), t("modal.info.content", {
      files: data.fileCount === 1 ? t("modal.info.fileOne") : t("modal.info.fileMany", { count: data.fileCount }),
      folders: data.folderCount === 1 ? t("modal.info.folderOne") : t("modal.info.folderMany", { count: data.folderCount }),
    }));
    row(t("modal.info.rowStandard"), data.standard ? t("modal.info.standardYes") : t("modal.info.standardNo"));
    row(t("modal.info.rowIndex"), data.indexEntries === 1 ? t("modal.info.entryOne") : t("modal.info.entryMany", { count: data.indexEntries }));

    contentEl.createEl("h4", { text: "info.json" });
    if (!data.info) {
      contentEl.createEl("p", {
        text: data.infoRaw === null ? t("modal.info.noInfoJson") : t("modal.info.infoJsonUnreadable"),
        cls: "textpack-info-missing",
      });
    } else {
      const infoTable = contentEl.createEl("table", { cls: "textpack-info-table" });
      for (const [key, value] of Object.entries(data.info)) {
        const tr = infoTable.createEl("tr");
        tr.createEl("th", { text: INFO_LABELS[key] ? t(INFO_LABELS[key]) : key, attr: { title: key } });
        tr.createEl("td", { text: typeof value === "object" && value !== null ? JSON.stringify(value) : String(value) });
      }
    }

    if (data.infoRaw !== null) {
      const details = contentEl.createEl("details");
      details.createEl("summary", { text: t("modal.info.rawData") });
      details.createEl("pre", { text: data.infoRaw, cls: "textpack-info-raw" });
    }
  }

  onClose(): void {
    this.contentEl.empty();
  }
}
