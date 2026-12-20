import assert from "node:assert/strict";
import { test } from "node:test";
import { sceneMenuItems, type MenuTarget, type SceneMenuActions } from "./sceneMenu.ts";

const none = () => {};

function actions(overrides: Partial<SceneMenuActions> = {}): SceneMenuActions {
  return {
    known: () => false,
    replace: none,
    addWord: none,
    removeWord: none,
    split: none,
    hasSelection: false,
    edit: none,
    format: none,
    ...overrides,
  };
}

const plain: MenuTarget = { x: 0, y: 0, spell: null, splitIndex: null };

test("a right-click on plain text offers the clipboard, type and punctuation", () => {
  const items = sceneMenuItems(plain, actions());
  assert.deepEqual(
    items.map((item) => item.label),
    ["Cut", "Copy", "Paste", "Paste and Match Style", "Bold", "Italic", "Underline", "Smarten Punctuation"],
  );
  assert.deepEqual(
    items.filter((item) => item.separated).map((item) => item.label),
    ["Bold", "Smarten Punctuation"],
  );
});

test("cut and copy wait for a selection, paste does not", () => {
  const empty = sceneMenuItems(plain, actions());
  assert.deepEqual(
    empty.filter((item) => item.disabled).map((item) => item.label),
    ["Cut", "Copy"],
  );
  const selected = sceneMenuItems(plain, actions({ hasSelection: true }));
  assert.equal(selected.some((item) => item.disabled), false);
});

test("spelling comes first and splitting last, each ruled off", () => {
  const target: MenuTarget = {
    x: 0,
    y: 0,
    spell: { word: "teh", from: 1, to: 4, suggestions: ["the", "ten"] },
    splitIndex: 2,
  };
  const items = sceneMenuItems(target, actions());
  assert.deepEqual(
    items.map((item) => item.label),
    [
      "the",
      "ten",
      "Add “teh” to this project",
      "Cut",
      "Copy",
      "Paste",
      "Paste and Match Style",
      "Bold",
      "Italic",
      "Underline",
      "Smarten Punctuation",
      "Split scene here",
    ],
  );
  assert.deepEqual(
    items.filter((item) => item.separated).map((item) => item.label),
    ["Add “teh” to this project", "Cut", "Bold", "Smarten Punctuation", "Split scene here"],
  );
});

test("each item runs its own action", () => {
  const ran: string[] = [];
  const items = sceneMenuItems(
    { ...plain, splitIndex: 3 },
    actions({
      edit: (command) => ran.push(command),
      format: (command) => ran.push(`format ${command}`),
      split: (index) => ran.push(`split ${index}`),
    }),
  );
  for (const item of items) {
    item.onSelect();
  }
  assert.deepEqual(ran, ["cut", "copy", "paste", "paste-plain", "format bold", "format italic", "format underline", "smarten", "split 3"]);
});

test("a known word offers to leave the project dictionary, with no rule when there are no suggestions", () => {
  const removed: string[] = [];
  const items = sceneMenuItems(
    { ...plain, spell: { word: "Castus", from: 1, to: 7, suggestions: [] } },
    actions({ known: () => true, removeWord: (word) => removed.push(word) }),
  );
  assert.equal(items[0].label, "Remove “Castus” from this project");
  assert.equal(items[0].separated, undefined);
  items[0].onSelect();
  assert.deepEqual(removed, ["Castus"]);
});

test("bold, italic and underline are each drawn in their own style", () => {
  const items = sceneMenuItems(plain, actions());
  assert.deepEqual(
    items.filter((item) => item.look).map((item) => [item.label, item.look]),
    [
      ["Bold", "bold"],
      ["Italic", "italic"],
      ["Underline", "underline"],
    ],
  );
});
