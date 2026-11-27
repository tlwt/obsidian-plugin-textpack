import { App, Modal } from "obsidian";
import { t } from "./i18n";

export class ConfirmModal extends Modal {
  private title: string;
  private message: string;
  private files: string[];
  private confirmText: string;
  private onConfirm: () => Promise<void>;
  private confirmed = false;
  private onClosed?: (confirmed: boolean) => void;

  /** Opens the dialog and resolves to true if the user confirmed, false if cancelled/closed. */
  static ask(app: App, title: string, message: string, files: string[], confirmText: string): Promise<boolean> {
    return new Promise((resolve) => {
      const modal = new ConfirmModal(app, title, message, files, confirmText, async () => {});
      modal.onClosed = resolve;
      modal.open();
    });
  }

  constructor(
    app: App,
    title: string,
    message: string,
    files: string[],
    confirmText: string,
    onConfirm: () => Promise<void>
  ) {
    super(app);
    this.title = title;
    this.message = message;
    this.files = files;
    this.confirmText = confirmText;
    this.onConfirm = onConfirm;
  }

  onOpen(): void {
    const { contentEl } = this;
    contentEl.addClass("textpack-confirm-modal");

    // Title
    contentEl.createEl("h2", { text: this.title });

    // Message
    contentEl.createEl("p", { text: this.message });

    // File count
    contentEl.createEl("p", {
      text: t("modal.confirm.filesAffected", { count: this.files.length }),
      cls: "textpack-confirm-count",
    });

    // File list (scrollable)
    const listContainer = contentEl.createDiv({ cls: "textpack-confirm-list" });
    const list = listContainer.createEl("ul");
    for (const file of this.files.slice(0, 50)) {
      list.createEl("li", { text: file });
    }
    if (this.files.length > 50) {
      list.createEl("li", {
        text: t("modal.confirm.andMore", { count: this.files.length - 50 }),
        cls: "textpack-confirm-more",
      });
    }

    // Buttons
    const buttonContainer = contentEl.createDiv({ cls: "textpack-confirm-buttons" });

    const cancelBtn = buttonContainer.createEl("button", {
      text: t("modal.confirm.cancel"),
      cls: "textpack-confirm-cancel",
    });
    cancelBtn.addEventListener("click", () => this.close());

    const confirmBtn = buttonContainer.createEl("button", {
      text: this.confirmText,
      cls: "textpack-confirm-confirm",
    });
    confirmBtn.addEventListener("click", () => {
      this.confirmed = true;
      this.close();
      void this.onConfirm();
    });

    // Styles
  }

  onClose(): void {
    this.contentEl.empty();
    this.onClosed?.(this.confirmed);
  }

}
