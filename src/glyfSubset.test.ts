import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { create, type FontkitFont } from "fontkit";
import { subsetFont } from "./glyfSubset.ts";

const liberation = new URL("./fonts/liberation/", import.meta.url);
const sample = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789.,;:'\"!?-‘’“”—";

type Path = { commands: { command: string; args: number[] }[] };
type OutlinedFont = FontkitFont & {
  glyphForCodePoint(codePoint: number): { id: number; path: Path };
  getGlyph(id: number): { path: Path };
};

function load(file: string): OutlinedFont {
  return create(readFileSync(new URL(file, liberation))) as OutlinedFont;
}

function outline(path: Path): string {
  return path.commands.map((step) => `${step.command} ${step.args.map(Math.round).join(" ")}`).join("; ");
}

for (const file of ["LiberationSerif-Regular.ttf", "LiberationSans-Regular.ttf", "LiberationSerif-Italic.ttf", "LiberationMono-Bold.ttf"]) {
  test(`every sample glyph of ${file} survives subsetting with its outline intact`, () => {
    const font = load(file);
    const subset = subsetFont(font);
    const characters = [...sample];
    const ids = characters.map((character) => subset.includeGlyph(font.glyphForCodePoint(character.codePointAt(0) ?? 0).id));
    const embedded = create(Buffer.from(subset.encode())) as OutlinedFont;
    const broken = characters.filter((character, index) => {
      const original = outline(font.glyphForCodePoint(character.codePointAt(0) ?? 0).path);
      return outline(embedded.getGlyph(ids[index] ?? 0).path) !== original;
    });
    assert.deepEqual(broken, []);
  });
}
