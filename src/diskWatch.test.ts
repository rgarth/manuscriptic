import assert from "node:assert/strict";
import { test } from "node:test";
import { filesForBook } from "./bookArchive.ts";
import { newBook, recordedSnapshot, restoredBook } from "./bookSession.ts";
import { firstDocumentId, setDocumentContent } from "./model/project.ts";
import {
  diskVerdict,
  sameFiles,
  samePages,
  sameStamp,
  settleAtLeastMs,
  settleAtMostMs,
  settleQuietMs,
  settleStep,
  slept,
  sleptAfterMs,
  startSettling,
  watchEveryMs,
} from "./diskWatch.ts";

const one = { modified: 1_000, size: 10 };

test("a stamp matches only the same time and size", () => {
  assert.equal(sameStamp(one, { ...one }), true);
  assert.equal(sameStamp(one, { modified: 1_000, size: 11 }), false);
  assert.equal(sameStamp(one, { modified: 2_000, size: 10 }), false);
  assert.equal(sameStamp(one, null), false);
  assert.equal(sameStamp(null, null), false);
});

test("a long gap between looks means the computer slept", () => {
  assert.equal(slept(0, watchEveryMs), false);
  assert.equal(slept(0, sleptAfterMs + 1), true);
});

test("copies match on pages and history, and pages alone can match", () => {
  const disk = { "binder.json": "b", "scenes/a.prose": "p A\n", "history.json": "{}" };
  assert.equal(sameFiles({ ...disk }, disk), true);
  assert.equal(sameFiles({ ...disk, "history.json": "{ }" }, disk), false);
  assert.equal(samePages({ ...disk, "history.json": "{ }" }, disk), true);
  assert.equal(samePages({ "binder.json": "b", "scenes/a.prose": "p A\n" }, disk), true);
  assert.equal(samePages({ ...disk, "scenes/a.prose": "p B\n" }, disk), false);
  assert.equal(samePages({ ...disk, "scenes/b.prose": "p B\n" }, disk), false);
  assert.equal(sameFiles(null, disk), false);
});

test("waking waits the minimum, then for the file to go quiet", () => {
  let settling = startSettling(0, one);
  let step = settleStep(settling, settleAtLeastMs - 1, one);
  assert.equal(step.done, false, "too soon");
  step = settleStep(step.settling, settleAtLeastMs, one);
  assert.equal(step.done, true, "quiet the whole time");

  settling = startSettling(0, one);
  const arriving = { modified: 9_000, size: 20 };
  step = settleStep(settling, settleAtLeastMs - 1_000, arriving);
  step = settleStep(step.settling, settleAtLeastMs, arriving);
  assert.equal(step.done, false, "the newer copy only just landed");
  step = settleStep(step.settling, settleAtLeastMs - 1_000 + settleQuietMs, arriving);
  assert.equal(step.done, true);
});

test("a file that keeps changing still frees the window in the end", () => {
  let step = settleStep(startSettling(0, one), 1_000, { modified: 1, size: 1 });
  for (let now = 2_000; now < settleAtMostMs; now += 1_000) {
    step = settleStep(step.settling, now, { modified: now, size: 1 });
    assert.equal(step.done, false);
  }
  assert.equal(settleStep(step.settling, settleAtMostMs, { modified: 0, size: 2 }).done, true);
});

test("a missing file is quiet, not changing", () => {
  const step = settleStep(startSettling(0, null), settleAtLeastMs, null);
  assert.equal(step.done, true);
});

test("the verdict reloads a clean window and keeps an edited one", () => {
  const stored = { "binder.json": "b", "scenes/a.prose": "p A\n", "history.json": "{}" };
  const newer = { ...stored, "scenes/a.prose": "p A, rewritten on the other computer\n" };
  assert.equal(diskVerdict(stored, { ...stored }, true), "same");
  assert.equal(diskVerdict(stored, { ...stored, "history.json": "{ }" }, true), "history");
  assert.equal(diskVerdict(stored, newer, false), "reload");
  assert.equal(diskVerdict(stored, newer, true), "keep");
});

test("edits kept on a clash come back whole from the snapshot", () => {
  const start = newBook("Castus");
  assert.ok(start);
  const scene = firstDocumentId(start.project.publishing);
  assert.ok(scene);
  const words = (text: string) => ({
    type: "doc" as const,
    content: [{ type: "paragraph" as const, content: [{ type: "text" as const, text }] }],
  });
  const elsewhere = setDocumentContent(start.project, scene, words("Written on the MacBook Pro."));
  const here = setDocumentContent(start.project, scene, words("Written on the Neo before the lid closed."));
  const kept = recordedSnapshot(start.history, here, "manual", 5_000, "kept");
  assert.ok(kept);
  const restored = restoredBook(kept, "kept");
  assert.equal(restored.kind, "ready");
  if (restored.kind === "ready") {
    assert.deepEqual(filesForBook(restored.project), filesForBook(here));
  }
  assert.notDeepEqual(filesForBook(elsewhere), filesForBook(here));
});
