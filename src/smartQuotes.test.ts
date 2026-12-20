import assert from "node:assert/strict";
import { test } from "node:test";
import { Schema, Slice } from "@tiptap/pm/model";
import { EditorState, TextSelection } from "@tiptap/pm/state";
import { curlQuote, smartenIn, smartenSelectionIn, smartenSlice, smartenText, smartPunctuationPlugin, strayOpenings } from "./smartQuotes.ts";

const schema = new Schema({
  nodes: {
    doc: { content: "block+" },
    paragraph: { content: "inline*", group: "block" },
    hardBreak: { inline: true, group: "inline" },
    text: { group: "inline" },
  },
  marks: { italic: {} },
});

function paragraphs(...texts: string[]) {
  return schema.node(
    "doc",
    null,
    texts.map((text) => schema.node("paragraph", null, text ? [schema.text(text)] : [])),
  );
}

function settle(text: string): string {
  const stray = new Set(strayOpenings(text));
  return [...text].map((char, at) => (stray.has(at) ? "’" : char)).join("");
}

test("opens after nothing, space, brackets and opening quotes; closes everywhere else", () => {
  assert.equal(curlQuote("'", ""), "‘");
  assert.equal(curlQuote("'", " "), "‘");
  assert.equal(curlQuote("'", "("), "‘");
  assert.equal(curlQuote("'", "“"), "‘");
  assert.equal(curlQuote('"', "￼"), "“");
  assert.equal(curlQuote("'", "n"), "’");
  assert.equal(curlQuote("'", "—"), "’");
  assert.equal(curlQuote('"', "."), "”");
});

test("curls dialogue, apostrophes and cut-off speech", () => {
  assert.equal(smartenText("'Fergy,' she said. 'You took ages.'", ""), "‘Fergy,’ she said. ‘You took ages.’");
  assert.equal(smartenText("didn't hold Fergus' gaze", ""), "didn’t hold Fergus’ gaze");
  assert.equal(smartenText("'And if we go back--'", ""), "‘And if we go back—’");
  assert.equal(smartenText(`"He said 'no.'"`, ""), "“He said ‘no.’”");
  assert.equal(smartenText("'", "a"), "’");
});

test("two hyphens make an em dash; one stays a hyphen", () => {
  assert.equal(smartenText("well--maybe", ""), "well—maybe");
  assert.equal(smartenText("half-elf", ""), "half-elf");
  assert.equal(smartenText("-", "-"), "-");
});

test("an opening quote that never closes is an apostrophe", () => {
  assert.equal(settle("She said ‘allo to the ‘orrible man."), "She said ’allo to the ’orrible man.");
  assert.equal(settle("Back in the ‘90s."), "Back in the ’90s.");
  assert.equal(settle("‘90s music."), "’90s music.");
  assert.equal(settle("‘It’s ‘tis, not ‘twas,’ he said."), "‘It’s ’tis, not ’twas,’ he said.");
  assert.equal(settle("‘Come on, ‘em too,’ he said."), "‘Come on, ’em too,’ he said.");
  assert.equal(settle("‘Rock ‘n’ roll,’ he said."), "‘Rock ’n’ roll,’ he said.");
});

test("real quotes are left alone", () => {
  for (const text of ["‘Fergy,’ she said.", "‘And then they left.", "He said ‘no’ twice."]) {
    assert.deepEqual(strayOpenings(text), [], text);
  }
});

test("Smarten Punctuation fixes the selection only, keeps marks, and returns null when done", () => {
  const doc = schema.node("doc", null, [
    schema.node("paragraph", null, [schema.text("x--y "), schema.text("'hi'", [schema.marks.italic.create()]), schema.text(" in the '90s")]),
    schema.node("paragraph", null, [schema.text("'left'")]),
  ]);
  const tr = smartenIn(EditorState.create({ doc }), 0, doc.child(0).nodeSize);
  assert.ok(tr);
  assert.equal(tr.doc.child(0).textContent, "x—y ‘hi’ in the ’90s");
  assert.equal(tr.doc.child(0).child(1).marks[0]?.type.name, "italic");
  assert.equal(tr.doc.child(1).textContent, "'left'");
  const done = paragraphs("‘done’");
  assert.equal(smartenIn(EditorState.create({ doc: done }), 0, done.content.size), null);
});

test("reads context across a hard break", () => {
  const doc = schema.node("doc", null, [
    schema.node("paragraph", null, [schema.text("a"), schema.node("hardBreak"), schema.text("'b'")]),
  ]);
  assert.equal(smartenIn(EditorState.create({ doc }), 0, doc.content.size)?.doc.textContent, "a‘b’");
});

test("pasted text continues the cursor's word, then each paragraph starts fresh", () => {
  const slice = new Slice(paragraphs("'s end--", "'Next,' he said.").content, 1, 1);
  const smart = smartenSlice(slice, "s");
  assert.equal(smart.content.child(0).textContent, "’s end—");
  assert.equal(smart.content.child(1).textContent, "‘Next,’ he said.");
  assert.equal(smart.openStart, 1);
});

test("leaving a paragraph turns its stray openings into apostrophes", () => {
  const doc = paragraphs("Back in the ‘90s.", "‘Still talking.");
  let state = EditorState.create({ doc, plugins: [smartPunctuationPlugin()] });
  state = state.applyTransaction(state.tr.setSelection(TextSelection.create(state.doc, 3))).state;
  assert.equal(state.doc.child(0).textContent, "Back in the ‘90s.", "untouched while the caret is inside");
  state = state.applyTransaction(state.tr.setSelection(TextSelection.create(state.doc, doc.child(0).nodeSize + 2))).state;
  assert.equal(state.doc.child(0).textContent, "Back in the ’90s.");
  assert.equal(state.doc.child(1).textContent, "‘Still talking.");
});

test("smartens the selection, or the whole scene when nothing is selected", () => {
  const doc = paragraphs('"one"', '"two"');
  const whole = smartenSelectionIn(EditorState.create({ doc }));
  assert.equal(whole?.doc.textBetween(0, whole.doc.content.size, "|"), "“one”|“two”");
  const second = doc.child(0).nodeSize;
  const picked = EditorState.create({ doc, selection: TextSelection.create(doc, second + 1, second + 6) });
  const part = smartenSelectionIn(picked);
  assert.equal(part?.doc.textBetween(0, part.doc.content.size, "|"), '"one"|“two”');
});
