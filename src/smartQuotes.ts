import { Extension } from "@tiptap/core";
import { Fragment, Slice, type Node as ProseNode } from "@tiptap/pm/model";
import { Plugin, PluginKey, type EditorState, type Transaction } from "@tiptap/pm/state";

const opensAfter = /[\s([{‘“￼]/u;
const wordChar = /[\p{L}\p{N}]/u;
const elisionStart = /[\p{Ll}\p{N}]/u;
const leaf = "￼";

/** Curl a straight quote, reading only the character before it. */
export function curlQuote(quote: "'" | '"', before: string): string {
  const opening = before === "" || opensAfter.test(before);
  if (quote === '"') {
    return opening ? "“" : "”";
  }
  return opening ? "‘" : "’";
}

/** Curl quotes and turn -- into an em dash, for pasted text. */
export function smartenText(text: string, before: string): string {
  let out = "";
  let previous = before;
  for (const char of text) {
    if (char === "-" && out.endsWith("-")) {
      out = `${out.slice(0, -1)}—`;
      previous = "—";
      continue;
    }
    const next = char === "'" || char === '"' ? curlQuote(char, previous) : char;
    out += next;
    previous = next;
  }
  return out;
}

/**
 * Offsets of opening single quotes in one paragraph that are really apostrophes
 * ('allo, 'tis, '90s). Single quotes never nest, so a second ‘ while one is open
 * is an elision, and so is one left open mid-paragraph before a lowercase letter
 * or a digit. A ‘ that opens a paragraph and never closes is kept, because speech
 * that runs on to the next paragraph is written that way.
 */
export function strayOpenings(text: string): number[] {
  const stray: number[] = [];
  const elided = (at: number) => elisionStart.test(text[at + 1] ?? "");
  let open = -1;
  for (let at = 0; at < text.length; at += 1) {
    const char = text[at];
    if (char === "‘") {
      if (open < 0) {
        open = at;
      } else if (elided(open) && !elided(at)) {
        stray.push(open);
        open = at;
      } else {
        stray.push(at);
      }
    } else if (char === "’" && open >= 0 && !(wordChar.test(text[at - 1] ?? "") && wordChar.test(text[at + 1] ?? ""))) {
      open = -1;
    }
  }
  if (open >= 0 && elided(open) && (open > 0 || /\p{N}/u.test(text[open + 1] ?? ""))) {
    stray.push(open);
  }
  return stray.sort((a, b) => a - b);
}

function charBefore(doc: ProseNode, pos: number): string {
  return doc.resolve(pos).parentOffset === 0 ? "" : doc.textBetween(pos - 1, pos, "", leaf);
}

/** Turn stray opening quotes between from and to into apostrophes, judging each whole paragraph. */
function settleParagraphs(tr: Transaction, from: number, to: number): void {
  tr.doc.nodesBetween(from, to, (node, pos) => {
    if (!node.isTextblock) {
      return true;
    }
    const text = node.textBetween(0, node.content.size, "", leaf);
    if (text.includes("‘")) {
      for (const offset of strayOpenings(text)) {
        const at = pos + 1 + offset;
        if (at >= from && at < to) {
          tr.insertText("’", at, at + 1);
        }
      }
    }
    return false;
  });
}

/** Smarten the selection, or the whole scene when nothing is selected; null when there is nothing to do. */
export function smartenSelectionIn(state: EditorState): Transaction | null {
  const { empty, from, to } = state.selection;
  return empty ? smartenIn(state, 0, state.doc.content.size) : smartenIn(state, from, to);
}

/** Smarten quotes and dashes between from and to as one change; null when there is nothing to do. */
export function smartenIn(state: EditorState, from: number, to: number): Transaction | null {
  const tr = state.tr;
  const dashes: number[] = [];
  state.doc.nodesBetween(from, to, (node, pos) => {
    if (!node.isText || !node.text) {
      return;
    }
    const found = /['"]|--/g;
    for (let match = found.exec(node.text); match; match = found.exec(node.text)) {
      const at = pos + match.index;
      if (at < from || at >= to) {
        continue;
      }
      if (match[0] === "--") {
        dashes.push(at);
      } else {
        tr.insertText(curlQuote(match[0] as "'" | '"', charBefore(tr.doc, at)), at, at + 1);
      }
    }
  });
  settleParagraphs(tr, from, to);
  for (const at of dashes.reverse()) {
    tr.insertText("—", at, at + 2);
  }
  return tr.docChanged ? tr : null;
}

function smartenFragment(fragment: Fragment, context: { before: string }): Fragment {
  const nodes: ProseNode[] = [];
  fragment.forEach((node) => {
    if (node.isText && node.text) {
      const text = smartenText(node.text, context.before);
      context.before = text.slice(-1);
      nodes.push(text === node.text ? node : node.type.schema.text(text, node.marks));
    } else if (node.isLeaf) {
      context.before = leaf;
      nodes.push(node);
    } else {
      nodes.push(node.copy(smartenFragment(node.content, context)));
      if (node.isTextblock) {
        context.before = "";
      }
    }
  });
  return Fragment.from(nodes);
}

export function smartenSlice(slice: Slice, before: string): Slice {
  return new Slice(smartenFragment(slice.content, { before }), slice.openStart, slice.openEnd);
}

type Undo = { from: number; to: number; typed: string } | null;

const smartKey = new PluginKey<Undo>("smart-punctuation");

/**
 * Typing reads one character. A paragraph is checked only when the caret leaves it
 * or text is pasted into it. Backspace straight after an automatic change brings
 * back what was typed.
 */
export function smartPunctuationPlugin(): Plugin<Undo> {
  return new Plugin<Undo>({
    key: smartKey,
    state: {
      init: () => null,
      apply: (tr) => (tr.getMeta(smartKey) as Undo | undefined) ?? null,
    },
    props: {
      handleTextInput(view, from, to, text) {
        const before = charBefore(view.state.doc, from);
        let tr: Transaction;
        if (text === "-" && before === "-" && from === to) {
          tr = view.state.tr.insertText("—", from - 1, to);
          tr.setMeta(smartKey, { from: from - 1, to: from, typed: "--" });
        } else if (text === "'" || text === '"') {
          tr = view.state.tr.insertText(curlQuote(text, before), from, to);
          tr.setMeta(smartKey, { from, to: from + 1, typed: text });
        } else {
          return false;
        }
        view.dispatch(tr);
        return true;
      },
      handleKeyDown(view, event) {
        const undo = smartKey.getState(view.state);
        const { empty, from } = view.state.selection;
        if (event.key !== "Backspace" || !undo || !empty || from !== undo.to) {
          return false;
        }
        view.dispatch(view.state.tr.insertText(undo.typed, undo.from, undo.to));
        return true;
      },
      transformPasted(slice, view) {
        return smartenSlice(slice, charBefore(view.state.doc, view.state.selection.from));
      },
    },
    appendTransaction(trs, oldState, newState) {
      const skip = trs.some((tr) => tr.getMeta(smartKey) || tr.getMeta("history$"));
      if (skip || !trs.some((tr) => tr.docChanged || tr.selectionSet)) {
        return null;
      }
      const map = (pos: number, assoc: number) => trs.reduce((at, tr) => tr.mapping.map(at, assoc), pos);
      const tr = newState.tr;
      if (trs.some((tr) => tr.getMeta("paste"))) {
        settleParagraphs(tr, map(oldState.selection.from, -1), newState.selection.to);
      }
      const left = oldState.selection.$head;
      if (left.parent.isTextblock) {
        const $start = newState.doc.resolve(Math.min(map(left.start(), 1), newState.doc.content.size));
        if ($start.parent.isTextblock && $start.start() !== newState.selection.$head.start()) {
          settleParagraphs(tr, $start.start(), $start.end());
        }
      }
      return tr.docChanged ? tr : null;
    },
  });
}

export const smartPunctuation = Extension.create({
  name: "smartPunctuation",
  addProseMirrorPlugins() {
    return [smartPunctuationPlugin()];
  },
});
