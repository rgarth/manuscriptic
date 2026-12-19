import assert from "node:assert/strict";
import { test } from "node:test";
import { pastedFromOutside, withoutOutsideType } from "./pasteStyle.ts";

test("a paste from a web page loses its fonts and sizes but keeps its other styling", () => {
  const html =
    '<p style="font-family: &quot;Copernicus&quot;, Georgia, serif; font-size: 16px; text-align: center">She sat <span style="font-family:Styrene">on</span> the <em style="color: red; font: 12px Arial">sand</em>.</p>';
  assert.equal(
    withoutOutsideType(html),
    '<p style="text-align: center">She sat <span>on</span> the <em style="color: red">sand</em>.</p>',
  );
});

test("old font tags from other apps are dropped and their text kept", () => {
  assert.equal(withoutOutsideType('<p><font face="Comic Sans MS">Odds</font></p>'), "<p>Odds</p>");
});

test("a copy made inside the editor keeps its own type", () => {
  assert.equal(pastedFromOutside('<p data-pm-slice="1 1 []">Odds</p>'), false);
  assert.equal(pastedFromOutside("<p>Odds</p>"), true);
});
