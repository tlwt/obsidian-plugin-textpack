// Plain-text Markdown editor for files inside an archive (CodeMirror 6).
// @codemirror/* and @lezer/common|highlight are provided by Obsidian at runtime
// (externals in esbuild.config.mjs); only @lezer/markdown is bundled.

import { EditorState } from "@codemirror/state";
import { EditorView, keymap, drawSelection, highlightActiveLine } from "@codemirror/view";
import { defaultKeymap, history, historyKeymap, indentWithTab } from "@codemirror/commands";
import {
  HighlightStyle,
  Language,
  defineLanguageFacet,
  languageDataProp,
  syntaxHighlighting,
} from "@codemirror/language";
import { tags } from "@lezer/highlight";
import { GFM, parser as baseParser } from "@lezer/markdown";

const markdownData = defineLanguageFacet({ commentTokens: { block: { open: "<!--", close: "-->" } } });

const markdownLanguage = new Language(
  markdownData,
  baseParser.configure([GFM, { props: [languageDataProp.add({ Document: markdownData })] }]),
  [],
  "markdown"
);

const markdownHighlight = HighlightStyle.define([
  { tag: tags.heading1, fontWeight: "700", fontSize: "1.4em", color: "var(--h1-color, var(--text-normal))" },
  { tag: tags.heading2, fontWeight: "700", fontSize: "1.25em", color: "var(--h2-color, var(--text-normal))" },
  { tag: tags.heading3, fontWeight: "700", fontSize: "1.1em", color: "var(--h3-color, var(--text-normal))" },
  { tag: [tags.heading4, tags.heading5, tags.heading6], fontWeight: "700" },
  { tag: tags.strong, fontWeight: "700" },
  { tag: tags.emphasis, fontStyle: "italic" },
  { tag: tags.strikethrough, textDecoration: "line-through" },
  { tag: [tags.link, tags.url], color: "var(--text-accent)" },
  { tag: tags.monospace, fontFamily: "var(--font-monospace)", color: "var(--code-normal, var(--text-normal))" },
  { tag: tags.quote, color: "var(--text-muted)", fontStyle: "italic" },
  { tag: [tags.processingInstruction, tags.meta, tags.contentSeparator], color: "var(--text-faint)" },
  { tag: tags.list, color: "var(--text-normal)" },
]);

const obsidianTheme = EditorView.theme({
  "&": {
    height: "100%",
    color: "var(--text-normal)",
    backgroundColor: "transparent",
    fontSize: "var(--font-text-size, 16px)",
  },
  "&.cm-focused": { outline: "none" },
  ".cm-scroller": {
    fontFamily: "var(--font-text, inherit)",
    lineHeight: "var(--line-height-normal, 1.5)",
    overflow: "auto",
  },
  ".cm-content": { padding: "12px 0", caretColor: "var(--text-normal)" },
  ".cm-line": { padding: "0 4px" },
  ".cm-activeLine": { backgroundColor: "var(--background-secondary-alt, transparent)" },
  ".cm-cursor": { borderLeftColor: "var(--text-normal)" },
  "&.cm-focused .cm-selectionBackground, .cm-selectionBackground": {
    backgroundColor: "var(--text-selection) !important",
  },
});

export interface MarkdownEditorOptions {
  onChange: (text: string) => void;
  onSave: () => void;
  /** Something is dragged over the editor: return true to accept it as drop. */
  acceptsDrop?: (event: DragEvent) => boolean;
  /** Drop at document position `pos`; return true if handled (default handling is then skipped). */
  onDrop?: (event: DragEvent, pos: number) => boolean;
  /** Paste at the cursor; return true if handled (e.g. files/images). */
  onPaste?: (event: ClipboardEvent, pos: number) => boolean;
}

export function createMarkdownEditor(parent: HTMLElement, doc: string, options: MarkdownEditorOptions): EditorView {
  return new EditorView({
    parent,
    state: EditorState.create({
      doc,
      extensions: [
        history(),
        drawSelection(),
        highlightActiveLine(),
        EditorView.lineWrapping,
        markdownLanguage,
        syntaxHighlighting(markdownHighlight),
        obsidianTheme,
        keymap.of([
          {
            key: "Mod-s",
            preventDefault: true,
            run: () => {
              options.onSave();
              return true;
            },
          },
          indentWithTab,
          ...defaultKeymap,
          ...historyKeymap,
        ]),
        EditorView.domEventHandlers({
          dragover: (event) => {
            if (!options.acceptsDrop?.(event)) return false;
            event.preventDefault();
            return true;
          },
          drop: (event, view) => {
            if (!options.onDrop) return false;
            const pos = view.posAtCoords({ x: event.clientX, y: event.clientY }) ?? view.state.selection.main.head;
            return options.onDrop(event, pos);
          },
          paste: (event, view) => options.onPaste?.(event, view.state.selection.main.head) ?? false,
        }),
        EditorView.updateListener.of((update) => {
          if (update.docChanged) options.onChange(update.state.doc.toString());
        }),
      ],
    }),
  });
}
