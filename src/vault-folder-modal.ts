import { App, FuzzySuggestModal, TFolder } from "obsidian";
import { t } from "./i18n";

/** Picks a folder of the vault (the suggested one first), e.g. as target for "In den Tresor kopieren". */
export class VaultFolderModal extends FuzzySuggestModal<TFolder> {
  constructor(app: App, private suggested: TFolder | null, private onChoose: (folder: TFolder) => void) {
    super(app);
    this.setPlaceholder(t("modal.vaultFolder.placeholder"));
  }

  getItems(): TFolder[] {
    const folders = this.app.vault.getAllLoadedFiles().filter((f): f is TFolder => f instanceof TFolder);
    folders.sort((a, b) => a.path.localeCompare(b.path));
    if (this.suggested) {
      const idx = folders.indexOf(this.suggested);
      if (idx > 0) folders.unshift(...folders.splice(idx, 1));
    }
    return folders;
  }

  getItemText(folder: TFolder): string {
    return folder.isRoot() ? "/" : folder.path;
  }

  onChooseItem(folder: TFolder): void {
    this.onChoose(folder);
  }
}
