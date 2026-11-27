import { App, PluginSettingTab, Setting } from "obsidian";
import { t } from "./i18n";
import type TextPackPlugin from "./main";

export class TextPackSettingTab extends PluginSettingTab {
  plugin: TextPackPlugin;

  constructor(app: App, plugin: TextPackPlugin) {
    super(app, plugin);
    this.plugin = plugin;
  }

  display(): void {
    const { containerEl } = this;
    containerEl.empty();

    new Setting(containerEl)
      .setName(t("settings.archiveFormat.name"))
      .setDesc(t("settings.archiveFormat.desc"))
      .addDropdown((dropdown) =>
        dropdown
          .addOption("textpack", t("settings.archiveFormat.textpack"))
          .addOption("textbundle", t("settings.archiveFormat.textbundle"))
          .setValue(this.plugin.settings.archiveFormat)
          .onChange(async (value) => {
            this.plugin.settings.archiveFormat = value === "textbundle" ? "textbundle" : "textpack";
            await this.plugin.saveSettings();
          })
      );

    new Setting(containerEl)
      .setName(t("settings.standardize.name"))
      .setDesc(t("settings.standardize.desc"))
      .addToggle((toggle) =>
        toggle.setValue(this.plugin.settings.standardizeNewArchives).onChange(async (value) => {
          this.plugin.settings.standardizeNewArchives = value;
          await this.plugin.saveSettings();
        })
      );

    new Setting(containerEl)
      .setName(t("settings.deleteOriginal.name"))
      .setDesc(t("settings.deleteOriginal.desc"))
      .addToggle((toggle) =>
        toggle
          .setValue(this.plugin.settings.deleteOriginalAfterArchive)
          .onChange(async (value) => {
            this.plugin.settings.deleteOriginalAfterArchive = value;
            await this.plugin.saveSettings();
          })
      );

    new Setting(containerEl)
      .setName(t("settings.deleteArchive.name"))
      .setDesc(t("settings.deleteArchive.desc"))
      .addToggle((toggle) =>
        toggle
          .setValue(this.plugin.settings.deleteArchiveAfterRestore)
          .onChange(async (value) => {
            this.plugin.settings.deleteArchiveAfterRestore = value;
            await this.plugin.saveSettings();
          })
      );

    new Setting(containerEl)
      .setName(t("settings.includeAttachments.name"))
      .setDesc(t("settings.includeAttachments.desc"))
      .addToggle((toggle) =>
        toggle
          .setValue(this.plugin.settings.includeAttachments)
          .onChange(async (value) => {
            this.plugin.settings.includeAttachments = value;
            await this.plugin.saveSettings();
          })
      );

    new Setting(containerEl)
      .setName(t("settings.maxIndexLength.name"))
      .setDesc(t("settings.maxIndexLength.desc"))
      .addText((text) =>
        text
          .setPlaceholder("50000")
          .setValue(String(this.plugin.settings.maxIndexContentLength))
          .onChange(async (value) => {
            const num = parseInt(value, 10);
            if (!isNaN(num) && num > 0) {
              this.plugin.settings.maxIndexContentLength = num;
              await this.plugin.saveSettings();
            }
          })
      );

    new Setting(containerEl).setName(t("settings.heading.index")).setHeading();

    new Setting(containerEl)
      .setName(t("settings.createIndex.name"))
      .setDesc(t("settings.createIndex.desc"))
      .addToggle((toggle) =>
        toggle
          .setValue(this.plugin.settings.createIndexFile)
          .onChange(async (value) => {
            this.plugin.settings.createIndexFile = value;
            await this.plugin.saveSettings();
            this.display(); // Refresh to show/hide dependent settings
          })
      );

    if (this.plugin.settings.createIndexFile) {
      new Setting(containerEl)
        .setName(t("settings.useArchiveFolder.name"))
        .setDesc(t("settings.useArchiveFolder.desc"))
        .addToggle((toggle) =>
          toggle
            .setValue(this.plugin.settings.useArchiveFolder)
            .onChange(async (value) => {
              this.plugin.settings.useArchiveFolder = value;
              await this.plugin.saveSettings();
              this.display(); // Refresh to show/hide path setting
            })
        );

      if (this.plugin.settings.useArchiveFolder) {
        new Setting(containerEl)
          .setName(t("settings.archiveFolderPath.name"))
          .setDesc(t("settings.archiveFolderPath.desc"))
          .addText((text) =>
            text
              .setPlaceholder("_Archive")
              .setValue(this.plugin.settings.archiveFolderPath)
              .onChange(async (value) => {
                this.plugin.settings.archiveFolderPath = value.trim() || "_Archive";
                await this.plugin.saveSettings();
              })
          );
      }
    }

    // Bulk operations section
    new Setting(containerEl).setName(t("settings.heading.indexManagement")).setHeading();

    new Setting(containerEl)
      .setName(t("settings.bulkCreate.name"))
      .setDesc(t("settings.bulkCreate.desc"))
      .addButton((button) =>
        button
          .setButtonText(t("settings.bulkCreate.button"))
          .onClick(async () => {
            await this.plugin.showCreateAllIndexesConfirmation();
          })
      );

    new Setting(containerEl)
      .setName(t("settings.bulkDelete.name"))
      .setDesc(t("settings.bulkDelete.desc"))
      .addButton((button) =>
        button
          .setButtonText(t("settings.bulkDelete.button"))
          // Red like Obsidian's warning buttons (setWarning is deprecated, setDestructive needs 1.13)
          .then((b) => b.buttonEl.addClass("mod-warning"))
          .onClick(async () => {
            await this.plugin.showDeleteAllIndexesConfirmation();
          })
      );

    new Setting(containerEl)
      .setName(t("settings.bulkRegenerate.name"))
      .setDesc(t("settings.bulkRegenerate.desc"))
      .addButton((button) =>
        button
          .setButtonText(t("settings.bulkRegenerate.button"))
          // Red like Obsidian's warning buttons (setWarning is deprecated, setDestructive needs 1.13)
          .then((b) => b.buttonEl.addClass("mod-warning"))
          .onClick(async () => {
            await this.plugin.showRegenerateAllIndexesConfirmation();
          })
      );
  }
}
