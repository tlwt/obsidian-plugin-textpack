import { App, PluginSettingTab, Setting, requireApiVersion, type SettingDefinition, type SettingDefinitionItem } from "obsidian";
import { t } from "./i18n";
import type TextPackPlugin from "./main";
import type { TextPackSettings } from "./types";

type SettingKey = keyof TextPackSettings;

/**
 * Settings tab in two forms:
 * - Obsidian 1.13 and later: declarative (`getSettingDefinitions`), also found by Obsidian's settings search
 * - older versions: imperative fallback (`display`), same settings and texts
 */
export class TextPackSettingTab extends PluginSettingTab {
  plugin: TextPackPlugin;

  constructor(app: App, plugin: TextPackPlugin) {
    super(app, plugin);
    this.plugin = plugin;
  }

  // --- Obsidian 1.13+ ---------------------------------------------------------------------

  getSettingDefinitions(): SettingDefinitionItem[] {
    const settings = this.plugin.settings;
    return [
      {
        type: "group",
        items: [
          {
            name: t("settings.archiveFormat.name"),
            desc: t("settings.archiveFormat.desc"),
            control: {
              type: "dropdown",
              key: "archiveFormat",
              options: {
                textpack: t("settings.archiveFormat.textpack"),
                textbundle: t("settings.archiveFormat.textbundle"),
              },
            },
          },
          this.toggle("standardizeNewArchives", "settings.standardize.name", "settings.standardize.desc"),
          this.toggle("deleteOriginalAfterArchive", "settings.deleteOriginal.name", "settings.deleteOriginal.desc"),
          this.toggle("deleteArchiveAfterRestore", "settings.deleteArchive.name", "settings.deleteArchive.desc"),
          this.toggle("includeAttachments", "settings.includeAttachments.name", "settings.includeAttachments.desc"),
          {
            name: t("settings.maxIndexLength.name"),
            desc: t("settings.maxIndexLength.desc"),
            control: {
              type: "number",
              key: "maxIndexContentLength",
              defaultValue: 50000,
              validate: (value: number) => (Number.isInteger(value) && value > 0 ? undefined : t("settings.maxIndexLength.invalid")),
            },
          },
        ],
      },
      {
        type: "group",
        heading: t("settings.heading.index"),
        items: [
          this.toggle("createIndexFile", "settings.createIndex.name", "settings.createIndex.desc"),
          {
            ...this.toggle("useArchiveFolder", "settings.useArchiveFolder.name", "settings.useArchiveFolder.desc"),
            visible: () => settings.createIndexFile,
          },
          {
            name: t("settings.archiveFolderPath.name"),
            desc: t("settings.archiveFolderPath.desc"),
            visible: () => settings.createIndexFile && settings.useArchiveFolder,
            control: { type: "text", key: "archiveFolderPath", placeholder: "_Archive" },
          },
        ],
      },
      {
        type: "group",
        heading: t("settings.heading.indexManagement"),
        items: [
          this.bulkAction("settings.bulkCreate", false, () => this.plugin.showCreateAllIndexesConfirmation()),
          this.bulkAction("settings.bulkDelete", true, () => this.plugin.showDeleteAllIndexesConfirmation()),
          this.bulkAction("settings.bulkRegenerate", true, () => this.plugin.showRegenerateAllIndexesConfirmation()),
        ],
      },
    ];
  }

  getControlValue(key: string): unknown {
    return this.plugin.settings[key as SettingKey];
  }

  async setControlValue(key: string, value: unknown): Promise<void> {
    const settings = this.plugin.settings;
    switch (key as SettingKey) {
      case "archiveFormat":
        settings.archiveFormat = value === "textbundle" ? "textbundle" : "textpack";
        break;
      case "maxIndexContentLength":
        if (typeof value !== "number" || !Number.isInteger(value) || value <= 0) return;
        settings.maxIndexContentLength = value;
        break;
      case "archiveFolderPath":
        settings.archiveFolderPath = (typeof value === "string" ? value.trim() : "") || "_Archive";
        break;
      case "standardizeNewArchives":
      case "deleteOriginalAfterArchive":
      case "deleteArchiveAfterRestore":
      case "includeAttachments":
      case "createIndexFile":
      case "useArchiveFolder":
        settings[key as "createIndexFile"] = value === true;
        break;
      default:
        return;
    }
    await this.plugin.saveSettings();
    // The archive folder settings depend on the two index toggles. setControlValue is only
    // called by Obsidian 1.13+, the guard keeps the API check (minAppVersion 1.8.7) satisfied
    if (requireApiVersion("1.13.0")) this.refreshDomState();
  }

  private toggle(key: SettingKey, name: Parameters<typeof t>[0], desc: Parameters<typeof t>[0]) {
    return { name: t(name), desc: t(desc), control: { type: "toggle" as const, key } };
  }

  /** A row with a button (the bulk operations on index files); destructive ones in red. */
  private bulkAction(
    prefix: "settings.bulkCreate" | "settings.bulkDelete" | "settings.bulkRegenerate",
    destructive: boolean,
    run: () => Promise<void>
  ): SettingDefinition {
    return {
      name: t(`${prefix}.name`),
      desc: t(`${prefix}.desc`),
      render: (setting: Setting) => {
        setting.addButton((button) => {
          button.setButtonText(t(`${prefix}.button`)).onClick(() => void run());
          if (!destructive) return;
          // Declarative settings only run on 1.13+, the guard is for the linter and safety
          if (requireApiVersion("1.13.0")) button.setDestructive();
          else button.buttonEl.addClass("mod-warning");
        });
      },
    };
  }

  // --- Fallback for Obsidian before 1.13 ---------------------------------------------------

  display(): void {
    const { containerEl } = this;
    containerEl.empty();
    const settings = this.plugin.settings;
    const save = () => this.plugin.saveSettings();

    new Setting(containerEl)
      .setName(t("settings.archiveFormat.name"))
      .setDesc(t("settings.archiveFormat.desc"))
      .addDropdown((dropdown) =>
        dropdown
          .addOption("textpack", t("settings.archiveFormat.textpack"))
          .addOption("textbundle", t("settings.archiveFormat.textbundle"))
          .setValue(settings.archiveFormat)
          .onChange(async (value) => {
            settings.archiveFormat = value === "textbundle" ? "textbundle" : "textpack";
            await save();
          })
      );

    const legacyToggle = (key: "standardizeNewArchives" | "deleteOriginalAfterArchive" | "deleteArchiveAfterRestore" | "includeAttachments" | "createIndexFile" | "useArchiveFolder",
      name: Parameters<typeof t>[0], desc: Parameters<typeof t>[0], after?: () => void) =>
      new Setting(containerEl)
        .setName(t(name))
        .setDesc(t(desc))
        .addToggle((toggle) =>
          toggle.setValue(settings[key]).onChange(async (value) => {
            settings[key] = value;
            await save();
            after?.();
          })
        );

    legacyToggle("standardizeNewArchives", "settings.standardize.name", "settings.standardize.desc");
    legacyToggle("deleteOriginalAfterArchive", "settings.deleteOriginal.name", "settings.deleteOriginal.desc");
    legacyToggle("deleteArchiveAfterRestore", "settings.deleteArchive.name", "settings.deleteArchive.desc");
    legacyToggle("includeAttachments", "settings.includeAttachments.name", "settings.includeAttachments.desc");

    new Setting(containerEl)
      .setName(t("settings.maxIndexLength.name"))
      .setDesc(t("settings.maxIndexLength.desc"))
      .addText((text) =>
        text
          .setPlaceholder("50000")
          .setValue(String(settings.maxIndexContentLength))
          .onChange(async (value) => {
            const num = parseInt(value, 10);
            if (!isNaN(num) && num > 0) {
              settings.maxIndexContentLength = num;
              await save();
            }
          })
      );

    new Setting(containerEl).setName(t("settings.heading.index")).setHeading();

    // The archive folder settings are shown only when they apply (no re-render needed)
    let useFolderSetting: Setting | null = null;
    let folderPathSetting: Setting | null = null;
    const updateVisibility = () => {
      useFolderSetting?.settingEl.toggle(settings.createIndexFile);
      folderPathSetting?.settingEl.toggle(settings.createIndexFile && settings.useArchiveFolder);
    };

    legacyToggle("createIndexFile", "settings.createIndex.name", "settings.createIndex.desc", updateVisibility);
    useFolderSetting = legacyToggle("useArchiveFolder", "settings.useArchiveFolder.name", "settings.useArchiveFolder.desc", updateVisibility);
    folderPathSetting = new Setting(containerEl)
      .setName(t("settings.archiveFolderPath.name"))
      .setDesc(t("settings.archiveFolderPath.desc"))
      .addText((text) =>
        text
          .setPlaceholder("_Archive")
          .setValue(settings.archiveFolderPath)
          .onChange(async (value) => {
            settings.archiveFolderPath = value.trim() || "_Archive";
            await save();
          })
      );
    updateVisibility();

    new Setting(containerEl).setName(t("settings.heading.indexManagement")).setHeading();

    const legacyButton = (prefix: "settings.bulkCreate" | "settings.bulkDelete" | "settings.bulkRegenerate", warning: boolean, run: () => Promise<void>) =>
      new Setting(containerEl)
        .setName(t(`${prefix}.name`))
        .setDesc(t(`${prefix}.desc`))
        .addButton((button) => {
          button.setButtonText(t(`${prefix}.button`)).onClick(() => void run());
          // Red like Obsidian's warning buttons (setWarning is deprecated, setDestructive needs 1.13)
          if (warning) button.buttonEl.addClass("mod-warning");
        });

    legacyButton("settings.bulkCreate", false, () => this.plugin.showCreateAllIndexesConfirmation());
    legacyButton("settings.bulkDelete", true, () => this.plugin.showDeleteAllIndexesConfirmation());
    legacyButton("settings.bulkRegenerate", true, () => this.plugin.showRegenerateAllIndexesConfirmation());
  }
}
