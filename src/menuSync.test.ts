import assert from "node:assert/strict";
import { test } from "node:test";
import { onChange } from "./menuSync.ts";

test("a menu is only touched when what it shows has changed", () => {
  let state: readonly [boolean, string] = [true, "New Scene"];
  const applied: string[] = [];
  const sync = onChange(
    () => state,
    ([enabled, label]) => applied.push(`${enabled}:${label}`),
  );
  sync();
  sync();
  state = [true, "New Scene"];
  sync();
  state = [false, "New Scene"];
  sync();
  state = [false, "New Page"];
  sync();
  assert.deepEqual(applied, ["true:New Scene", "false:New Scene", "false:New Page"]);
});
