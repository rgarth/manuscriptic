import assert from "node:assert/strict";
import { test } from "node:test";
import { bookFromFiles, filesForBook, historyFile, historyFromFiles, type BookFiles } from "./bookArchive.ts";
import { filesToSave, newBook, recordedSnapshot, restoredBook } from "./bookSession.ts";
import { conflictNotice, downloadingNotice, lookAtMostMs, notDownloaded } from "./cloudCopy.ts";
import { reloadedNotice, settleAtMostMs } from "./diskWatch.ts";
import { addLeaf } from "./model/binder.ts";
import { snapshotsPutBack, snapshotsStartedAgain } from "./snapshotRead.ts";
import type { EditorDoc } from "./model/editorDoc.ts";
import { renameProject, setBookCompile, setDocumentContent, setView } from "./model/project.ts";
import { bookOnDisk, openBook, putBook } from "./testing/bookWindow.ts";

const minute = 60_000;

function words(text: string): EditorDoc {
  return { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text }] }] };
}

/** A book with two scenes, as this version of the app saves it. */
function savedBook() {
  const created = newBook("Castus");
  assert.ok(created);
  const one = addLeaf(created.project, created.project.manuscript.id);
  const two = addLeaf(one.project, created.project.manuscript.id);
  const project = setView(setDocumentContent(two.project, one.id, words("The long road.")), { selectedId: one.id });
  return { files: filesToSave(project, created.history), one: one.id, two: two.id };
}

/** The same book as an older version saved it: no furniture settings, and page numbers under their old key. */
function olderFormat(files: BookFiles): BookFiles {
  const binder = JSON.parse(files["binder.json"] ?? "");
  for (const preset of binder.compile.presets) {
    for (const key of ["headerAlign", "footerAlign", "furnitureFont", "furniturePoints", "passFront", "passBack"]) {
      delete preset.format[key];
    }
    preset.format.pageNumbers = "header";
  }
  return { ...files, "binder.json": `${JSON.stringify(binder, null, 2)}\n` };
}

function sceneText(files: BookFiles, id: string): string | undefined {
  return files[`scenes/${id}.prose`];
}

test("open, select a scene, open and close a folder, close: the file's bytes are unchanged", async (t) => {
  const book = savedBook();
  const window = await openBook(book.files);
  t.after(window.cleanUp);
  const before = window.bytes();
  await window.change((project) => setView(project, { selectedId: book.two }));
  await window.wait(3_000);
  await window.change((project) => setView(project, { expanded: [] }));
  await window.wait(3_000);
  await window.close();
  assert.equal(window.writes(), 0);
  assert.equal(window.bytes(), before);
});

test("an older-format book is not rewritten until it is edited", async (t) => {
  const book = savedBook();
  const window = await openBook(olderFormat(book.files));
  t.after(window.cleanUp);
  const before = window.bytes();
  await window.change((project) => setView(project, { selectedId: book.two }));
  await window.wait(10_000);
  assert.equal(window.bytes(), before, "after selecting a scene");

  await window.change((project) => setDocumentContent(project, book.one, words("The longer road.")));
  await window.wait(2_000);
  const saved = bookOnDisk(window.path);
  assert.match(sceneText(saved, book.one) ?? "", /The longer road\./);
  const binder = JSON.parse(saved["binder.json"] ?? "");
  assert.equal(binder.view.selectedId, book.two, "the selected scene is saved along with the edit");
  assert.equal(binder.compile.presets[0].format.headerAlign, "left");
  assert.equal("pageNumbers" in binder.compile.presets[0].format, false);
  assert.equal(window.writes(), 1);
});

test("a book from before snapshots is not rewritten just to add its history", async (t) => {
  const { [historyFile]: _history, ...pages } = savedBook().files;
  const window = await openBook(pages);
  t.after(window.cleanUp);
  await window.change((project) => setView(project, { selectedId: null }));
  await window.wait(3_000);
  await window.close();
  assert.equal(window.writes(), 0);
});

test("waking the computer does not write a book nobody edited", async (t) => {
  const window = await openBook(olderFormat(savedBook().files));
  t.after(window.cleanUp);
  await window.sleep(60 * minute);
  await window.wait(40_000);
  assert.equal(window.file().checking, null);
  assert.equal(window.writes(), 0);
});

test("the snapshot timer does not write a book nobody edited, and still records an edited one", async (t) => {
  const book = savedBook();
  const window = await openBook(olderFormat(book.files));
  t.after(window.cleanUp);
  await window.change((project) => setView(project, { selectedId: book.two }));
  window.file().recordSnapshot("auto");
  await window.wait(3_000);
  assert.equal(window.writes(), 0);

  await window.change((project) => setDocumentContent(project, book.one, words("The longer road.")));
  await window.wait(3_000);
  window.file().recordSnapshot("auto");
  await window.wait(3_000);
  const history = () => JSON.parse(bookOnDisk(window.path)[historyFile] ?? "");
  assert.equal(history().snapshots.length, 1);

  const writes = window.writes();
  await window.change((project) => setView(project, { selectedId: book.one }));
  window.file().recordSnapshot("auto");
  await window.wait(3_000);
  assert.equal(window.writes(), writes, "looking at another scene is not worth a snapshot");
});

test("a snapshot taken by hand is saved even when nothing else changed", async (t) => {
  const book = savedBook();
  const window = await openBook(book.files);
  t.after(window.cleanUp);
  window.file().recordSnapshot("manual");
  await window.wait(3_000);
  assert.equal(JSON.parse(bookOnDisk(window.path)[historyFile] ?? "").snapshots.length, 1);
});

test("a setting, a title, and an undone edit that was already saved all save", async (t) => {
  const book = savedBook();
  const window = await openBook(book.files);
  t.after(window.cleanUp);
  await window.change((project) => {
    const [first, ...rest] = project.compile.presets;
    assert.ok(first);
    return setBookCompile(project, { ...project.compile, presets: [{ ...first, format: { ...first.format, headerAlign: "right" } }, ...rest] });
  });
  await window.wait(2_000);
  assert.equal(JSON.parse(bookOnDisk(window.path)["binder.json"] ?? "").compile.presets[0].format.headerAlign, "right");

  await window.change((project) => renameProject(project, "Castus Revised"));
  await window.wait(2_000);
  assert.equal(bookFromFiles(bookOnDisk(window.path))?.title, "Castus Revised");

  await window.change((project) => renameProject(project, "Castus"));
  await window.wait(2_000);
  assert.equal(bookFromFiles(bookOnDisk(window.path))?.title, "Castus");
});

test("an edit made just before closing is saved", async (t) => {
  const book = savedBook();
  const window = await openBook(book.files);
  t.after(window.cleanUp);
  await window.change((project) => setDocumentContent(project, book.one, words("Last words.")));
  await window.close();
  assert.match(sceneText(bookOnDisk(window.path), book.one) ?? "", /Last words\./);
});

test("a newer copy replaces an older-format one that was only looked at, and is not written over", async (t) => {
  const book = savedBook();
  const window = await openBook(olderFormat(book.files));
  t.after(window.cleanUp);
  await window.change((project) => setView(project, { selectedId: book.two }));
  const newer = { ...book.files, [`scenes/${book.one}.prose`]: "p Written on the other Mac.\n" };
  putBook(window.path, newer);
  await window.wait(10_000);
  assert.deepEqual(bookOnDisk(window.path), newer);
  assert.equal(window.writes(), 0);
  assert.deepEqual(window.notices, [reloadedNotice]);
});

/** iCloud Drive as the book's window sees it: `state` is what the system answers, and `answers` what the dialog gets. */
function cloud(state: string, conflict = false) {
  const drive = { state, fetched: 0, asked: 0, answers: [] as string[] };
  const commands = {
    cloud_copy: () => ({ state: drive.state, conflict }),
    fetch_cloud_copy: () => {
      drive.fetched += 1;
      return null;
    },
    "plugin:dialog|message": () => {
      drive.asked += 1;
      return drive.answers.shift() ?? "Edit This Copy";
    },
  };
  return { drive, commands };
}

test("a book that is not in iCloud, or is up to date, opens for editing at once", async (t) => {
  for (const state of ["local", "current"]) {
    const { drive, commands } = cloud(state);
    const window = await openBook(savedBook().files, commands);
    t.after(window.cleanUp);
    assert.ok(window.file().project, state);
    assert.equal(window.file().checking, null, state);
    assert.equal(drive.fetched, 0, state);
    assert.deepEqual(window.notices, [], state);
    window.cleanUp();
  }
});

test("a newer version in iCloud is downloaded and shown before the book can be edited", async (t) => {
  const book = savedBook();
  const { drive, commands } = cloud("older");
  const window = await openBook(book.files, commands);
  t.after(window.cleanUp);
  assert.ok(window.file().project, "the older copy can be read meanwhile");
  assert.equal(window.file().checking, "cloud");
  assert.equal(drive.fetched, 1);
  await window.wait(5_000);
  assert.equal(window.file().checking, "cloud");

  const newer = { ...book.files, [`scenes/${book.one}.prose`]: "p Written on the other Mac.\n" };
  putBook(window.path, newer);
  drive.state = "current";
  await window.wait(2_000);
  assert.equal(window.file().checking, null);
  assert.equal(drive.asked, 0);
  assert.deepEqual(window.notices, [reloadedNotice]);
  assert.deepEqual(bookOnDisk(window.path), newer);
  await window.change((project) => setDocumentContent(project, book.two, words("And then mine.")));
  await window.wait(2_000);
  const saved = bookOnDisk(window.path);
  assert.match(sceneText(saved, book.one) ?? "", /Written on the other Mac\./);
  assert.match(sceneText(saved, book.two) ?? "", /And then mine\./);
});

test("when the newer version does not arrive, the older copy is edited only if the writer says so", async (t) => {
  const { drive, commands } = cloud("older");
  drive.answers = ["Keep Waiting", "Edit This Copy"];
  const window = await openBook(savedBook().files, commands);
  t.after(window.cleanUp);
  await window.wait(settleAtMostMs + 2_000);
  assert.equal(drive.asked, 1);
  assert.equal(window.file().checking, "cloud", "still waiting, still read-only");
  await window.wait(settleAtMostMs + 2_000);
  assert.equal(drive.asked, 2);
  assert.equal(window.file().checking, null);
  assert.equal(window.writes(), 0);
});

test("closing the book while it waits for iCloud ends the wait", async (t) => {
  const { drive, commands } = cloud("older");
  const window = await openBook(savedBook().files, commands);
  t.after(window.cleanUp);
  await window.close();
  await window.wait(settleAtMostMs * 2);
  await window.opening;
  assert.equal(window.file().checking, null);
  assert.equal(window.file().project, null);
  assert.equal(drive.asked, 0);
  assert.equal(window.writes(), 0);
});

test("a book that is only in iCloud is not read until it has downloaded", async (t) => {
  const { drive, commands } = cloud("absent");
  let reads = 0;
  const book = savedBook();
  const { [historyFile]: _history, ...pages } = book.files;
  const window = await openBook(book.files, { ...commands, read_book: () => ((reads += 1), pages) });
  t.after(window.cleanUp);
  await window.wait(3_000);
  assert.equal(reads, 0);
  assert.deepEqual(window.notices, [downloadingNotice]);
  drive.state = "current";
  await window.wait(2_000);
  assert.ok(window.file().project);
});

test("a book that is only in iCloud says so when it cannot download, and gives the lock back", async (t) => {
  let released = 0;
  const window = await openBook(savedBook().files, {
    ...cloud("absent").commands,
    fetch_cloud_copy: () => {
      throw new Error("offline");
    },
    release_book_lock: () => ((released += 1), null),
  });
  t.after(window.cleanUp);
  await window.wait(settleAtMostMs + 2_000);
  await window.opening;
  assert.equal(window.file().project, null);
  assert.equal(window.notices[window.notices.length - 1], notDownloaded);
  assert.equal(released, 1);
});

test("a system that never answers about iCloud only delays opening a little", async (t) => {
  const window = await openBook(savedBook().files, { cloud_copy: () => new Promise(() => undefined) });
  t.after(window.cleanUp);
  assert.equal(window.file().project, null);
  await window.wait(lookAtMostMs);
  assert.ok(window.file().project);
  assert.equal(window.file().checking, null);
});

test("an unresolved iCloud conflict is reported, and the book still opens", async (t) => {
  const window = await openBook(savedBook().files, cloud("current", true).commands);
  t.after(window.cleanUp);
  assert.ok(window.file().project);
  assert.deepEqual(window.notices, [conflictNotice]);
});

test("selecting a scene just before the lid closes does not leave the book marked unsaved", async (t) => {
  const book = savedBook();
  const window = await openBook(book.files);
  t.after(window.cleanUp);
  await window.change((project) => setView(project, { selectedId: book.two }));
  assert.equal(window.file().saveState, "dirty");
  await window.sleep(60 * minute);
  await window.wait(40_000);
  assert.equal(window.file().saveState, "saved");
  assert.equal(window.writes(), 0);
});

test("one failed or odd answer from iCloud does not let the older copy be edited", async (t) => {
  const { drive, commands } = cloud("older");
  let looks = 0;
  const window = await openBook(savedBook().files, {
    ...commands,
    cloud_copy: () => {
      looks += 1;
      if (looks === 3) {
        throw new Error("The file is being replaced.");
      }
      return { state: looks === 5 ? "local" : "older", conflict: false };
    },
  });
  t.after(window.cleanUp);
  await window.wait(10_000);
  assert.ok(looks > 5);
  assert.equal(window.file().checking, "cloud");
  assert.equal(drive.asked, 0);
});

test("an edit that gets in while the book is held is saved when the hold ends", async (t) => {
  const book = savedBook();
  const window = await openBook(book.files, cloud("older").commands);
  t.after(window.cleanUp);
  await window.change((project) => renameProject(project, "Castus Revised"));
  await window.wait(5_000);
  assert.equal(window.writes(), 0);
  await window.wait(settleAtMostMs);
  assert.equal(bookFromFiles(bookOnDisk(window.path))?.title, "Castus Revised");
});

test("reopening a book closed while the older-copy question was up waits once, not twice", async (t) => {
  const { drive, commands } = cloud("older");
  let answerFirst: (answer: string) => void = () => undefined;
  const window = await openBook(savedBook().files, {
    ...commands,
    "plugin:dialog|message": () => {
      drive.asked += 1;
      return new Promise((resolve) => (answerFirst = drive.asked === 1 ? resolve : answerFirst));
    },
  });
  t.after(window.cleanUp);
  await window.wait(settleAtMostMs + 2_000);
  assert.equal(drive.asked, 1);
  await window.close();
  void window.file().loadBook(window.path);
  await window.settle();
  answerFirst("Keep Waiting");
  await window.wait(settleAtMostMs + 2_000);
  assert.equal(drive.asked, 2);
  assert.equal(window.file().checking, "cloud");
});

test("a missing book that arrives as an older version opens read-only and keeps waiting", async (t) => {
  const { drive, commands } = cloud("absent");
  const window = await openBook(savedBook().files, commands);
  t.after(window.cleanUp);
  await window.wait(2_000);
  drive.state = "older";
  await window.wait(2_000);
  assert.ok(window.file().project);
  assert.equal(window.file().checking, "cloud");
});

function bookFromArchive(files: BookFiles) {
  const project = bookFromFiles(files);
  const history = historyFromFiles(files);
  assert.ok(project && history);
  return { project, history };
}

/** A saved book with one snapshot in it. */
function bookWithSnapshot() {
  const book = savedBook();
  const opened = bookFromArchive(book.files);
  const history = recordedSnapshot(opened.history, opened.project, "manual", 1_000, "kept");
  assert.ok(history);
  return { ...book, files: filesToSave(opened.project, history) };
}

test("a momentary failure to read the snapshots is tried again, and nothing is lost", async (t) => {
  const book = bookWithSnapshot();
  let failures = 2;
  const window = await openBook(book.files, {
    read_history: () => {
      if (failures-- > 0) {
        throw new Error("Input/output error");
      }
      return book.files[historyFile];
    },
  });
  t.after(window.cleanUp);
  await window.change((project) => setDocumentContent(project, book.one, words("Typed meanwhile.")));
  await window.wait(4_000);
  assert.deepEqual(window.notices, []);
  assert.equal(window.file().history?.snapshots[0]?.id, "kept");
  const saved = bookOnDisk(window.path);
  assert.match(sceneText(saved, book.one) ?? "", /Typed meanwhile\./);
  assert.equal(saved[historyFile], book.files[historyFile]);
});

test("unreadable snapshots are replaced by a full one, and new snapshots and Save As carry on", async (t) => {
  const book = savedBook();
  let copiedTo = "";
  const window = await openBook(
    { ...book.files, [historyFile]: "{ damaged" },
    { "plugin:dialog|save": () => (copiedTo = window.path), documents_directory: () => "/" },
  );
  t.after(window.cleanUp);
  const before = window.bytes();
  await window.wait(5_000);
  assert.deepEqual(window.notices, [snapshotsStartedAgain]);
  assert.equal(window.file().history?.snapshots.length, 1, "a full snapshot straight away");
  assert.equal(window.file().history?.snapshots[0]?.kind, "auto", "the writer did not take it");
  assert.equal(window.bytes(), before, "opening still writes nothing");

  await window.change((project) => setDocumentContent(project, book.one, words("A new ending.")));
  await window.wait(2_000);
  window.file().recordSnapshot("manual");
  await window.wait(2_000);
  const history = bookFromArchive(bookOnDisk(window.path)).history;
  assert.equal(history.snapshots.length, 2);
  const full = restoredBook(history, history.snapshots[0]?.id ?? "");
  assert.equal(full.kind, "ready");
  if (full.kind === "ready") {
    assert.match(sceneText(filesForBook(full.project), book.one) ?? "", /The long road\./);
    assert.match(sceneText(filesForBook(full.project), book.two) ?? "", /^p/);
  }

  await window.file().saveNovelFile();
  assert.equal(copiedTo, window.path);
  assert.equal(bookFromArchive(bookOnDisk(window.path)).history.snapshots.length, 2);
});

test("a newer copy whose snapshots are damaged still shows, and this window's snapshots go back in", async (t) => {
  const book = bookWithSnapshot();
  const window = await openBook(book.files);
  t.after(window.cleanUp);
  putBook(window.path, {
    ...book.files,
    [`scenes/${book.one}.prose`]: "p Written on the other Mac.\n",
    [historyFile]: "{ damaged",
  });
  await window.wait(10_000);
  assert.deepEqual(window.notices, [`${reloadedNotice} ${snapshotsPutBack}`]);
  await window.change((project) => setDocumentContent(project, book.two, words("And then mine.")));
  await window.wait(3_000);
  const saved = bookOnDisk(window.path);
  assert.match(sceneText(saved, book.one) ?? "", /other Mac/);
  assert.equal(bookFromArchive(saved).history.snapshots[0]?.id, "kept");
});

test("a conflict that turns up while waiting for the newer version is reported, and one that clears is not", async (t) => {
  for (const turnsUp of [true, false]) {
    const { drive, commands } = cloud("older");
    let conflict = !turnsUp;
    const window = await openBook(savedBook().files, {
      ...commands,
      cloud_copy: () => ({ state: drive.state, conflict }),
    });
    t.after(window.cleanUp);
    await window.wait(3_000);
    drive.state = "current";
    conflict = turnsUp;
    await window.wait(5_000);
    assert.equal(window.file().checking, null);
    assert.deepEqual(window.notices, turnsUp ? [conflictNotice] : []);
    window.cleanUp();
  }
});

test("everything there is to say about a book as it opens is said together", async (t) => {
  const book = savedBook();
  const { commands } = cloud("current", true);
  const window = await openBook({ ...book.files, [historyFile]: "{ damaged" }, commands);
  t.after(window.cleanUp);
  await window.wait(5_000);
  assert.deepEqual(window.notices, [`${snapshotsStartedAgain} ${conflictNotice}`]);
});

test("a newer version with good snapshots leaves nothing to say about the older copy's damaged ones", async (t) => {
  const book = bookWithSnapshot();
  const { drive, commands } = cloud("older", true);
  const window = await openBook({ ...book.files, [historyFile]: "{ damaged" }, commands);
  t.after(window.cleanUp);
  await window.wait(4_000);
  putBook(window.path, { ...book.files, [`scenes/${book.one}.prose`]: "p Written on the other Mac.\n" });
  drive.state = "current";
  await window.wait(5_000);
  assert.deepEqual(window.notices, [`${reloadedNotice} ${conflictNotice}`]);
  assert.equal(window.file().history?.snapshots[0]?.id, "kept");
});

test("when only the snapshots on disk are damaged, this window's go back in, with anything not yet saved", async (t) => {
  for (const edit of ["snapshot", "text"]) {
    const book = bookWithSnapshot();
    const window = await openBook(book.files);
    t.after(window.cleanUp);
    putBook(window.path, { ...book.files, [historyFile]: "{ damaged" });
    if (edit === "snapshot") {
      await window.change((project) => setDocumentContent(project, book.one, words("Changed.")));
      window.file().recordSnapshot("manual");
    } else {
      await window.change((project) => setDocumentContent(project, book.one, words("Changed.")));
    }
    await window.wait(20_000);
    const saved = bookOnDisk(window.path);
    assert.match(sceneText(saved, book.one) ?? "", /Changed\./, edit);
    assert.equal(bookFromArchive(saved).history.snapshots.length, edit === "snapshot" ? 2 : 1, edit);
    assert.deepEqual(window.notices, [snapshotsPutBack], edit);
    window.cleanUp();
  }
});

test("a book that cannot be read gives its lock back", async (t) => {
  let released = 0;
  const window = await openBook(savedBook().files, {
    read_book: () => {
      throw new Error("Not a book");
    },
    release_book_lock: () => {
      released += 1;
      return null;
    },
  });
  t.after(window.cleanUp);
  assert.deepEqual(window.notices, ["Not a book"]);
  assert.equal(window.file().project, null);
  assert.equal(released, 1);
});

test("snapshots that finish loading while a save is under way are not written over", async (t) => {
  const book = bookWithSnapshot();
  let loaded = (_text: string) => {};
  let lockChecked = (_ours: boolean) => {};
  const window = await openBook(book.files, {
    read_history: () => new Promise<string>((resolve) => (loaded = resolve)),
    refresh_book_lock: () => new Promise<boolean>((resolve) => (lockChecked = resolve)),
  });
  t.after(window.cleanUp);
  await window.change((project) => setDocumentContent(project, book.one, words("Typed early.")));
  await window.wait(1_000);
  loaded(book.files[historyFile] ?? "");
  await window.settle();
  lockChecked(true);
  await window.settle();
  const saved = bookOnDisk(window.path);
  assert.match(sceneText(saved, book.one) ?? "", /Typed early\./);
  assert.equal(bookFromArchive(saved).history.snapshots[0]?.id, "kept");
});
