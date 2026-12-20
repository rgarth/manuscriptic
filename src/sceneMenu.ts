import type { ContextMenuItem, LabelLook } from "./ContextMenu.tsx";
import { formatCommands, type SceneCommand } from "./formatCommands.ts";
import type { EditCommand } from "./editCommands.ts";
import { suggestionCase } from "./spellcheck.ts";

export type SpellWord = {
  word: string;
  from: number;
  to: number;
  suggestions: string[];
};

// What a right-click found: the word under the pointer, if any, and the block
// the scene would split before, if it can split there.
export type MenuTarget = {
  x: number;
  y: number;
  spell: SpellWord | null;
  splitIndex: number | null;
};

export type SceneMenuActions = {
  known: (word: string) => boolean;
  replace: (spell: SpellWord, suggestion: string) => void;
  addWord: (word: string) => void;
  removeWord: (word: string) => void;
  split: (blockIndex: number) => void;
  hasSelection: boolean;
  edit: (command: EditCommand) => void;
  format: (command: SceneCommand) => void;
};

// The type styles the menu offers, each drawn in its own style.
const looks: LabelLook[] = ["bold", "italic", "underline"];

// Spelling first, as on the Mac, then the clipboard, type, punctuation and the
// scene itself, each group ruled off from the one before.
export function sceneMenuItems(target: MenuTarget, act: SceneMenuActions): ContextMenuItem[] {
  const edit = (command: EditCommand, label: string, disabled = false): ContextMenuItem => ({
    key: command,
    label,
    onSelect: () => act.edit(command),
    disabled,
  });
  return ruled([
    suggestionItems(target.spell, act),
    dictionaryItems(target.spell, act),
    [
      edit("cut", "Cut", !act.hasSelection),
      edit("copy", "Copy", !act.hasSelection),
      edit("paste", "Paste"),
      edit("paste-plain", "Paste and Match Style"),
    ],
    looks.map((look) => ({
      key: look,
      label: formatCommands[look].label,
      look,
      onSelect: () => act.format(look),
    })),
    [edit("smarten", "Smarten Punctuation")],
    target.splitIndex === null ? [] : [splitItem(target.splitIndex, act)],
  ]);
}

function suggestionItems(spell: SpellWord | null, act: SceneMenuActions): ContextMenuItem[] {
  if (!spell) {
    return [];
  }
  const suggestions = new Set(spell.suggestions.map((suggestion) => suggestionCase(suggestion, spell.word)));
  return [...suggestions].map((suggestion) => ({
    key: `suggest:${suggestion}`,
    label: suggestion,
    onSelect: () => act.replace(spell, suggestion),
  }));
}

function dictionaryItems(spell: SpellWord | null, act: SceneMenuActions): ContextMenuItem[] {
  if (!spell) {
    return [];
  }
  const { word } = spell;
  return act.known(word)
    ? [{ key: "dictionary", label: `Remove “${word}” from this project`, onSelect: () => act.removeWord(word) }]
    : [{ key: "dictionary", label: `Add “${word}” to this project`, onSelect: () => act.addWord(word) }];
}

function splitItem(blockIndex: number, act: SceneMenuActions): ContextMenuItem {
  return { key: "split", label: "Split scene here", onSelect: () => act.split(blockIndex) };
}

// Join the non-empty groups, with a rule above the first item of each after the first.
function ruled(groups: ContextMenuItem[][]): ContextMenuItem[] {
  return groups
    .filter((group) => group.length > 0)
    .flatMap((group, index) => group.map((item, at) => (index > 0 && at === 0 ? { ...item, separated: true } : item)));
}
