import { App, Modal, Setting } from "obsidian";
import { t } from "./i18n";

/** Small input dialog: PromptModal.ask(...) resolves to the entered text, or null if cancelled. */
export class PromptModal extends Modal {
  private value: string;
  private submitted = false;
  private onClosed: (value: string | null) => void = () => {};

  private constructor(
    app: App,
    private titleText: string,
    initialValue: string,
    private confirmText: string,
    private hint?: string
  ) {
    super(app);
    this.value = initialValue;
  }

  static ask(app: App, title: string, initialValue: string, confirmText: string, hint?: string): Promise<string | null> {
    return new Promise((resolve) => {
      const modal = new PromptModal(app, title, initialValue, confirmText, hint);
      modal.onClosed = resolve;
      modal.open();
    });
  }

  onOpen(): void {
    const { contentEl } = this;
    this.titleEl.setText(this.titleText);
    if (this.hint) contentEl.createEl("p", { text: this.hint, cls: "setting-item-description" });

    const input = contentEl.createEl("input", { type: "text", value: this.value, cls: "textpack-prompt-input" });
    input.addEventListener("input", () => (this.value = input.value));
    input.addEventListener("keydown", (e) => {
      if (e.key === "Enter" && !e.isComposing) {
        e.preventDefault();
        this.submit();
      }
    });

    new Setting(contentEl)
      .addButton((btn) => btn.setButtonText(t("modal.prompt.cancel")).onClick(() => this.close()))
      .addButton((btn) => btn.setButtonText(this.confirmText).setCta().onClick(() => this.submit()));

    // Select the name without extension, like Obsidian's rename
    window.setTimeout(() => {
      input.focus();
      const dot = this.value.lastIndexOf(".");
      input.setSelectionRange(0, dot > 0 ? dot : this.value.length);
    }, 0);
  }

  private submit(): void {
    this.submitted = true;
    this.close();
  }

  onClose(): void {
    this.contentEl.empty();
    this.onClosed(this.submitted ? this.value : null);
  }
}
