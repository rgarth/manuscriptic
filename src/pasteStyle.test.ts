import assert from "node:assert/strict";
import { test } from "node:test";
import { getSchema } from "@tiptap/core";
import { Fragment, Slice } from "@tiptap/pm/model";
import { documentExtensions } from "./editorExtensions.ts";
import { withoutTypeface } from "./pasteStyle.ts";

const schema = getSchema(documentExtensions);

test("a paste from another app loses its fonts and sizes but keeps its bold", () => {
  const styled = schema.marks.textStyle.create({ fontFamily: "Copernicus", fontSize: "16px" });
  const paragraph = schema.nodes.paragraph.create(null, [
    schema.text("There is a ", [styled]),
    schema.text("god of odds", [styled, schema.marks.bold.create()]),
  ]);
  const cleaned = withoutTypeface(new Slice(Fragment.from(paragraph), 0, 0));
  assert.deepEqual(cleaned.content.toJSON(), [
    {
      type: "paragraph",
      attrs: paragraph.attrs,
      content: [
        { type: "text", text: "There is a " },
        { type: "text", text: "god of odds", marks: [{ type: "bold" }] },
      ],
    },
  ]);
});
