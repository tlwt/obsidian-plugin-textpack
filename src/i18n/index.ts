import { getLanguage } from "obsidian";
import * as plugin from "./plugin";
import * as viewer from "./viewer";
import * as modals from "./modals";

// English texts are the base; the German table is used when Obsidian's language is German.
const en = { ...plugin.en, ...viewer.en, ...modals.en };
const de: Partial<Record<keyof typeof en, string>> = { ...plugin.de, ...viewer.de, ...modals.de };

export type TranslationKey = keyof typeof en;

function isGerman(): boolean {
  try {
    return typeof getLanguage === "function" && getLanguage().toLowerCase().startsWith("de");
  } catch {
    return false;
  }
}

/** Locale for numbers and dates in the app language. */
export function locale(): string {
  return isGerman() ? "de-DE" : "en-US";
}

/**
 * Text for `key` in the app language. Placeholders like `{name}` are filled from `vars`.
 * Example: t("viewer.notice.renamed", { from: "a.md", to: "b.md" })
 */
export function t(key: TranslationKey, vars?: Record<string, string | number>): string {
  const text: string = (isGerman() ? de[key] : undefined) ?? en[key];
  if (!vars) return text;
  return text.replace(/\{(\w+)\}/g, (match, name: string) => (name in vars ? String(vars[name]) : match));
}
