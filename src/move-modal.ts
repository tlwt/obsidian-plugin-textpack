import { App, SuggestModal } from "obsidian";
import { normalizeFolderPath } from "./utils";
import { t } from "./i18n";

interface FolderChoice {
  /** Folder inside the archive, "" = top level */
  folder: string;
  isNew: boolean;
}

/** "Verschieben nach …": pick a folder of the archive or type a new one. */
export class MoveToFolderModal extends SuggestModal<FolderChoice> {
  constructor(
    app: App,
    private folders: string[],
    private currentFolder: string,
    private onChoose: (folder: string) => void
  ) {
    super(app);
    this.setPlaceholder(t("modal.move.placeholder"));
    this.setInstructions([
      { command: "↑↓", purpose: t("modal.move.instrSelect") },
      { command: "↵", purpose: t("modal.move.instrMove") },
      { command: "esc", purpose: t("modal.move.instrCancel") },
    ]);
  }

  getSuggestions(query: string): FolderChoice[] {
    const q = query.trim().toLowerCase();
    const choices: FolderChoice[] = ["", ...this.folders]
      .filter((f) => f !== this.currentFolder)
      .filter((f) => !q || f.toLowerCase().includes(q) || (f === "" && t("modal.move.topLevel").toLowerCase().includes(q)))
      .map((folder) => ({ folder, isNew: false }));

    const typed = normalizeFolderPath(query);
    if (typed && typed !== this.currentFolder && !this.folders.includes(typed)) {
      choices.push({ folder: typed, isNew: true });
    }
    return choices;
  }

  renderSuggestion(choice: FolderChoice, el: HTMLElement): void {
    if (choice.isNew) {
      el.createSpan({ text: t("modal.move.newFolder"), cls: "u-muted" });
      el.createSpan({ text: choice.folder });
    } else {
      el.setText(choice.folder ? `📁 ${choice.folder}` : `📦 ${t("modal.move.topLevel")}`);
    }
  }

  onChooseSuggestion(choice: FolderChoice): void {
    this.onChoose(choice.folder);
  }
}
