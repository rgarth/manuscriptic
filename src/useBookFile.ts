import { ask } from "@tauri-apps/plugin-dialog";
import { useEffect, useRef, useState } from "react";
import {
  bookFromFiles,
  emptyHistory,
  historyFile,
  type BookFiles,
  type BookHistory,
} from "./bookArchive";
import {
  filesToSave,
  importedBook,
  importReplaceQuestion,
  newBook,
  recordedSnapshot,
  restoredBook,
  restoredScene,
  withoutSnapshot,
} from "./bookSession";
import {
  keptNotice,
  reloadedNotice,
  sameStamp,
  settleStep,
  slept,
  startSettling,
  watchEveryMs,
  type BookStamp,
} from "./diskWatch";
import { bringFromCloud, conflictNotice, waitForNewest } from "./cloudCopy";
import { failureMessage } from "./failures";
import { createBookLock, heldElsewhere } from "./bookLock";
import {
  bookFileName,
  folderFromBookPath,
  readDialogDirectory,
  rememberRecentBook,
  titleFromBookPath,
  readFilePreferences,
  writeDialogDirectory,
} from "./filePrefs";
import { createFontRemap, type FontRemapPending } from "./fontRemap.ts";
import { findNode, firstDocumentId, openFolders, setView, type ProjectFile } from "./model/project";
import { pickNovelSaveAs, pickNovelToOpen, pickScrivenerProject, resolveDirectory } from "./novelFile";
import { projectFromScrivener, scrivenerTitle } from "./scrivener/import";
import { createSavedCopy, type BookRead } from "./savedCopy";
import { readSnapshots } from "./snapshotRead";
import {
  bookIsOpen,
  bookStamp,
  fileExists,
  raiseBookWindow,
  readBook,
  readScrivener,
  writeBook,
} from "./storage";
import { clearBookQuery, openBookWindow, tauriAvailable } from "./windows";

export type SaveState = "saved" | "dirty" | "saving" | "error";

/** Why a book is read-only for the moment: making sure of the file after waking, or waiting for iCloud. */
export type Checking = "waking" | "cloud";

type Notice = (error: unknown, fallback?: string) => void;

/** What a look at the book file found: whether it was the copy this window expected, and anything to tell the writer. */
type DiskCheck = { expected: boolean; notice: string | null };

export function useBookFile(showNotice: Notice) {
  const [project, setProject] = useState<ProjectFile | null>(null);
  const [filePath, setFilePath] = useState<string | null>(null);
  const [ready, setReady] = useState(false);
  const [saveState, setSaveState] = useState<SaveState>("saved");
  const [saveError, setSaveError] = useState<string | null>(null);
  const [history, setHistory] = useState<BookHistory | null>(null);
  const [answerImportMatter, setAnswerImportMatter] = useState<((choice: boolean | null) => void) | null>(null);
  const [fontRemap, setFontRemap] = useState<FontRemapPending | null>(null);
  const [checking, setChecking] = useState<Checking | null>(null);

  const skipNextSave = useRef(true);
  const generation = useRef(0);
  const pendingSave = useRef<number | null>(null);
  const saveQueue = useRef<Promise<void>>(Promise.resolve());
  const projectRef = useRef<ProjectFile | null>(null);
  const filePathRef = useRef<string | null>(null);
  const historyRef = useRef<BookHistory | null>(null);
  const savedCopy = useRef(createSavedCopy()).current;
  const fileBusy = useRef(false);
  const lastLook = useRef(Date.now());
  const hold = useRef<{ reason: Checking } | null>(null);
  const noticeRef = useRef(showNotice);
  noticeRef.current = showNotice;
  const api = useRef({
    reload: async (_path: string) => {},
    drop: () => {},
    cancelSave: () => {},
    noteSaved: () => {},
    noteSaveError: (_message: string) => {},
  });
  const lock = useRef<ReturnType<typeof createBookLock> | null>(null);
  if (!lock.current) {
    lock.current = createBookLock({
      showNotice: (error, fallback) => noticeRef.current(error, fallback),
      currentPath: () => filePathRef.current,
      reload: (path) => api.current.reload(path),
      drop: () => api.current.drop(),
      cancelSave: () => api.current.cancelSave(),
      setSaved: () => api.current.noteSaved(),
      setSaveError: (message) => api.current.noteSaveError(message),
    });
  }
  const bookLock = lock.current;
  projectRef.current = project;
  filePathRef.current = filePath;
  historyRef.current = history;

  const fonts = useRef<ReturnType<typeof createFontRemap> | null>(null);
  if (!fonts.current) {
    fonts.current = createFontRemap({
      notice: (error, fallback) => noticeRef.current(error, fallback),
      currentPath: () => filePathRef.current,
      currentProject: () => projectRef.current,
      historySettled: () => !savedCopy.snapshotsPending(),
      applyProject: (next) => setProject(next),
      setPending: setFontRemap,
    });
  }
  const fontRemapCtl = fonts.current;

  /** Says everything at once, because a second notice would take the place of the first. */
  function tell(...messages: (string | null)[]) {
    const said = joined(...messages);
    if (said) {
      noticeRef.current(said);
    }
  }

  async function stampOf(path: string): Promise<BookStamp | null> {
    if (!tauriAvailable()) {
      return null;
    }
    try {
      return await bookStamp(path);
    } catch {
      return null;
    }
  }

  /** Runs a disk task in turn with saves, so a window never mistakes its own save for someone else's. */
  function serial<T>(task: () => Promise<T>): Promise<T> {
    const run = saveQueue.current.then(task, task);
    saveQueue.current = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  function hasUnsavedEdits(): boolean {
    const current = projectRef.current;
    const bookHistory = historyRef.current;
    return current !== null && bookHistory !== null && savedCopy.edited(current, bookHistory);
  }

  /**
   * Compares the book on disk with the copy this window last read or wrote. When another computer has
   * replaced it, a window with nothing unsaved shows the newer copy. A window with unsaved edits keeps
   * them as a snapshot in the newer copy before showing it, so neither computer's work is lost.
   */
  async function matchDisk(path: string, force = false): Promise<DiskCheck> {
    const asExpected = { expected: true, notice: null };
    if (!tauriAvailable() || filePathRef.current !== path || savedCopy.snapshotsPending()) {
      return asExpected;
    }
    const seen = await stampOf(path);
    if (seen === null || (!force && sameStamp(seen, savedCopy.stamp()))) {
      return asExpected;
    }
    const { warning, ...opened } = await readWholeBook(path);
    if (filePathRef.current !== path) {
      return asExpected;
    }
    const current = projectRef.current;
    const bookHistory = historyRef.current;
    const verdict = savedCopy.compare(opened.files, hasUnsavedEdits());
    if (verdict === "same") {
      savedCopy.stamped(seen);
      return { expected: true, notice: warning };
    }
    if (verdict === "history") {
      savedCopy.stamped(seen);
      if (warning) {
        // The writing is the same and the snapshots are no use, so this window's copy is still the one to save.
        savedCopy.snapshotsDamaged();
        return { expected: true, notice: warning };
      }
      // Only the snapshots changed elsewhere. Take them, and keep any edits made here for the next save.
      takeHistory(opened.history, opened.files[historyFile] ?? null);
      return { expected: false, notice: null };
    }
    if (!force && bookLock.lost()) {
      return { expected: false, notice: null };
    }
    if (verdict === "reload" || !current || !bookHistory) {
      cancelSave();
      savedCopy.opened(opened, seen);
      showBook(opened, path);
      noteSaved();
      return { expected: false, notice: joined(reloadedNotice, warning) };
    }
    const at = Date.now();
    const history = recordedSnapshot(opened.history, current, "manual", at, crypto.randomUUID()) ?? opened.history;
    const kept = { project: opened.project, history, files: filesToSave(opened.project, history) };
    cancelSave();
    await writeBook(path, kept.files, [], true);
    savedCopy.opened(kept, await stampOf(path));
    showBook(kept, path);
    noteSaved();
    const when = new Date(at).toLocaleString([], { dateStyle: "medium", timeStyle: "short" });
    return { expected: false, notice: joined(keptNotice(when), warning) };
  }

  /** Brings this window in line with the disk and says what changed. True when the disk held what was expected. */
  async function checkDisk(path: string, force = false): Promise<boolean> {
    const { expected, notice } = await matchDisk(path, force);
    tell(notice);
    return expected;
  }

  function lookAtDisk(path: string) {
    void serial(() => checkDisk(path)).catch((error: unknown) => {
      noticeRef.current(error, "Could not check the book on disk.");
    });
  }

  function endHold() {
    hold.current = null;
    setChecking(null);
  }

  /**
   * Keeps the book read-only until `wait` is over, then shows the copy on disk if it is a newer one. `wait` is told
   * when the hold no longer matters because the book was closed. What there is to say is left to the caller.
   */
  async function holdReadOnly(
    path: string,
    reason: Checking,
    wait: (held: () => boolean) => Promise<void>,
  ): Promise<DiskCheck> {
    const mine = { reason };
    hold.current = mine;
    lastLook.current = Date.now();
    setChecking(reason);
    let check: DiskCheck;
    try {
      await wait(() => hold.current === mine && filePathRef.current === path);
      check = await serial(() => matchDisk(path));
    } catch (error: unknown) {
      check = { expected: false, notice: failureMessage(error, "Could not check the book on disk.") };
    }
    lastLook.current = Date.now();
    if (hold.current === mine) {
      endHold();
    }
    if (filePathRef.current !== path || hold.current) {
      return check;
    }
    if (!hasUnsavedEdits()) {
      noteSaved();
    } else if (check.expected) {
      // Edits made before the hold, on the copy that is still the latest.
      void enqueueSave(generation.current);
    }
    return check;
  }

  /**
   * After the computer wakes, the window is read-only until the book file has been quiet for a moment, so a
   * sync service has a chance to bring a newer copy before anything typed here can be saved over it.
   */
  async function checkAfterWake(path: string) {
    if (hold.current) {
      return;
    }
    const { notice } = await holdReadOnly(path, "waking", async () => {
      let settling = startSettling(Date.now(), await stampOf(path));
      for (;;) {
        await new Promise((resolve) => window.setTimeout(resolve, 1_000));
        const step = settleStep(settling, Date.now(), await stampOf(path));
        settling = step.settling;
        if (step.done) {
          return;
        }
      }
    });
    tell(notice);
  }

  function enqueueSave(saveGeneration: number): Promise<void> {
    const path = filePathRef.current;
    const current = projectRef.current;
    const bookHistory = historyRef.current;
    if (!path || !current || !bookHistory) {
      const message = "Could not save. The book is not ready.";
      setSaveState("error");
      setSaveError(message);
      noticeRef.current(message);
      return Promise.resolve();
    }
    if (bookLock.blockSave()) {
      noticeRef.current(heldElsewhere);
      return Promise.resolve();
    }
    if (hold.current) {
      return Promise.resolve();
    }
    if (tauriAvailable() && slept(lastLook.current, Date.now())) {
      // A save timer that was waiting when the lid closed fires first thing on waking. Check the disk before it writes.
      void checkAfterWake(path);
      return Promise.resolve();
    }
    if (!savedCopy.edited(current, bookHistory)) {
      noteSaved();
      return Promise.resolve();
    }
    setSaveState("saving");
    const pending = saveQueue.current.then(async () => {
      if (saveGeneration !== generation.current) {
        throw new Error("Save was superseded.");
      }
      if (!(await bookLock.stillOurs(path))) {
        throw new Error(heldElsewhere);
      }
      if (!(await checkDisk(path))) {
        return;
      }
      // Planned only now, because looking at the disk can change what has to be written.
      // The snapshots may have finished loading since this save was queued, and the ones it started with were a stand-in.
      const save = savedCopy.plan(current, historyRef.current ?? bookHistory);
      if (save.patch.rewrite) {
        await writeBook(path, save.patch.files, save.patch.keep, true);
      }
      savedCopy.saved(save, await stampOf(path));
      if (saveGeneration !== generation.current) {
        throw new Error("Save was superseded.");
      }
    });
    saveQueue.current = pending.then(
      () => {
        if (saveGeneration === generation.current) {
          setSaveState("saved");
          setSaveError(null);
        }
      },
      (error: unknown) => {
        if (error instanceof Error && error.message === "Save was superseded.") {
          return;
        }
        setSaveState("error");
        setSaveError(failureMessage(error, "Could not save."));
        noticeRef.current(error, "Could not save.");
      },
    );
    return pending;
  }

  function flushSave(): Promise<void> {
    if (projectRef.current && pendingSave.current !== null) {
      window.clearTimeout(pendingSave.current);
      pendingSave.current = null;
      return enqueueSave(generation.current);
    }
    return saveQueue.current;
  }

  async function leaveBook() {
    const path = filePathRef.current;
    if (!path) {
      return;
    }
    try {
      await flushSave();
    } catch (error: unknown) {
      noticeRef.current(error, "Could not save.");
    }
    try {
      await bookLock.release(path);
    } catch (error: unknown) {
      noticeRef.current(error, "Could not release the book lock.");
    }
    clearBookQuery();
    dropBook();
  }

  function openProject(next: ProjectFile) {
    const selected =
      next.view.selectedId && findNode(next, next.view.selectedId)
        ? next.view.selectedId
        : firstDocumentId(next.manuscript);
    skipNextSave.current = true;
    setProject(
      setView(next, {
        selectedId: selected,
        expanded: openFolders(next),
      }),
    );
  }

  /** Shows snapshots read from disk. They are already saved, so they are not an edit. */
  function takeHistory(loaded: BookHistory, text: string | null) {
    savedCopy.snapshotsRead(loaded, text);
    historyRef.current = loaded;
    setHistory(loaded);
  }

  function rememberThisBook(path: string) {
    try {
      rememberRecentBook(localStorage, path);
    } catch (error: unknown) {
      noticeRef.current(error, "Could not remember this open book.");
    }
  }

  function showBook({ project: next, history: bookHistory }: Pick<BookRead, "project" | "history">, path: string) {
    if (pendingSave.current !== null) {
      window.clearTimeout(pendingSave.current);
      pendingSave.current = null;
    }
    fontRemapCtl.invalidate();
    historyRef.current = bookHistory;
    filePathRef.current = path;
    setHistory(bookHistory);
    setFilePath(path);
    openProject(next);
    setReady(true);
    rememberThisBook(path);
  }

  function markReady() {
    setReady(true);
  }

  function noteSaved() {
    setSaveState("saved");
    setSaveError(null);
  }

  function noteSaveError(message: string) {
    setSaveState("error");
    setSaveError(message);
  }

  function cancelSave() {
    generation.current += 1;
    if (pendingSave.current !== null) {
      window.clearTimeout(pendingSave.current);
      pendingSave.current = null;
    }
  }

  function dropBook() {
    cancelSave();
    endHold();
    fontRemapCtl.invalidate();
    historyRef.current = null;
    filePathRef.current = null;
    savedCopy.closed();
    setHistory(null);
    setFilePath(null);
    setProject(null);
    setReady(true);
    setSaveState("saved");
    setSaveError(null);
  }

  async function readPages(path: string): Promise<{ files: BookFiles; project: ProjectFile }> {
    const files = await readBook(path);
    const project = bookFromFiles(files);
    if (!project) {
      throw new Error("That book could not be read.");
    }
    return { files, project };
  }

  async function readWholeBook(path: string): Promise<BookRead & { warning: string | null }> {
    const { files: pages, project } = await readPages(path);
    const ours = savedCopy.snapshotsPending() ? null : historyRef.current;
    const { history, text, warning } = await readSnapshots(path, pages, ours);
    return { project, history, files: text === null ? pages : { ...pages, [historyFile]: text }, warning };
  }

  async function reloadSavedBook(path: string) {
    if (hasUnsavedEdits()) {
      // Taking the lock back must not throw away what was typed here. Keep it, as a snapshot if the book moved on.
      if (await checkDisk(path, true)) {
        window.setTimeout(() => void enqueueSave(generation.current), 0);
      }
      await fontRemapCtl.settle(path);
      return;
    }
    const seen = await stampOf(path);
    const { warning, ...opened } = await readWholeBook(path);
    if (filePathRef.current !== path) {
      return;
    }
    savedCopy.opened(opened, seen);
    showBook(opened, path);
    tell(warning);
    await fontRemapCtl.settle(path);
  }

  /** Reads the snapshots of a book that is already on screen. Returns anything there is to tell the writer about them. */
  async function attachHistory(path: string, pages: BookFiles): Promise<string | null> {
    const { history: loaded, text, warning } = await readSnapshots(path, pages, null);
    if (filePathRef.current !== path || !savedCopy.snapshotsPending()) {
      return null;
    }
    skipNextSave.current = true;
    takeHistory(loaded, text);
    return warning;
  }

  async function loadBook(path: string) {
    if (!(await bookLock.ensure(path))) {
      setReady(true);
      return;
    }
    try {
      await openLockedBook(path);
    } catch (error: unknown) {
      if (filePathRef.current !== path) {
        await bookLock.release(path);
      }
      throw error;
    }
  }

  async function openLockedBook(path: string) {
    let cloud = await bringFromCloud(path, noticeRef.current);
    const seen = await stampOf(path);
    const pages = await readPages(path);
    const opened = { ...pages, history: emptyHistory(pages.files) };
    savedCopy.openedPages(opened, seen);
    showBook(opened, path);
    bookLock.held();
    const snapshots = attachHistory(path, pages.files);
    let check: DiskCheck = { expected: true, notice: null };
    if (cloud?.state === "older") {
      const older = cloud;
      check = await holdReadOnly(path, "cloud", async (held) => {
        await snapshots;
        cloud = await waitForNewest(path, older, held);
      });
    }
    const warning = await snapshots;
    if (filePathRef.current !== path) {
      return;
    }
    // A newer copy brought its own snapshots, so a warning about the older copy's no longer holds.
    tell(check.notice, check.expected ? warning : null, cloud?.conflict ? conflictNotice : null);
    await fontRemapCtl.settle(path);
  }

  async function refuseOpenBook(path: string): Promise<boolean> {
    if (!tauriAvailable() || !(await bookIsOpen(path))) {
      return false;
    }
    noticeRef.current("That book is open. Choose a different file.");
    return true;
  }

  async function placeNewBook(path: string, created: { title: string; files: BookFiles; project: ProjectFile; history: BookHistory }) {
    if (await refuseOpenBook(path)) {
      return;
    }
    await writeBook(path, created.files, [], true);
    writeDialogDirectory(localStorage, path, path);
    noticeRef.current(null);
    if (projectRef.current) {
      await openBookWindow(path, created.title);
      return;
    }
    if (!(await bookLock.ensure(path))) {
      return;
    }
    savedCopy.opened(created, await stampOf(path));
    showBook(created, path);
    bookLock.held();
    await fontRemapCtl.settle(path);
  }

  async function createBook() {
    if (fileBusy.current) {
      return;
    }
    fileBusy.current = true;
    try {
      const directory = await resolveDirectory(readFilePreferences(localStorage).directory);
      const path = await pickNovelSaveAs(directory, bookFileName("Untitled Novel"), "New Book");
      if (!path) {
        return;
      }
      const created = newBook(titleFromBookPath(path));
      if (!created) {
        noticeRef.current("A book needs a name.");
        return;
      }
      await placeNewBook(path, created);
    } catch (error: unknown) {
      noticeRef.current(error, "Could not create a novel.");
    } finally {
      fileBusy.current = false;
    }
  }

  function askManuscripticMatter(): Promise<boolean | null> {
    return new Promise((resolve) => {
      setAnswerImportMatter(() => (choice: boolean | null) => {
        setAnswerImportMatter(null);
        resolve(choice);
      });
    });
  }

  async function importScrivener() {
    if (fileBusy.current) {
      return;
    }
    fileBusy.current = true;
    try {
      const directory = await resolveDirectory(readDialogDirectory(localStorage, filePathRef.current));
      const picked = await pickScrivenerProject(directory);
      if (!picked) {
        return;
      }
      const files = await readScrivener(picked);
      const keep = await askManuscripticMatter();
      if (keep === null) {
        return;
      }
      const imported = projectFromScrivener(scrivenerTitle(picked), files, keep);
      if (!imported) {
        noticeRef.current("That Scrivener project has no binder.");
        return;
      }
      const created = importedBook(imported);
      if (!created) {
        noticeRef.current("A book needs a name.");
        return;
      }
      const saveIn = await resolveDirectory(folderFromBookPath(picked) || null);
      const path = await pickNovelSaveAs(saveIn, created.fileName, "Import Scrivener Project");
      if (!path) {
        return;
      }
      if (await refuseOpenBook(path)) {
        return;
      }
      if (await fileExists(path)) {
        if (!(await confirmImportReplace(path))) {
          return;
        }
      }
      await placeNewBook(path, created);
    } catch (error: unknown) {
      noticeRef.current(error, "Could not import that Scrivener project.");
    } finally {
      fileBusy.current = false;
    }
  }

  function recordSnapshot(kind: "manual" | "auto") {
    const current = projectRef.current;
    const bookHistory = historyRef.current;
    if (!current || !bookHistory || !filePathRef.current || savedCopy.snapshotsPending() || bookLock.lost()) {
      return;
    }
    if (kind === "auto" && !savedCopy.changedHere(current, bookHistory)) {
      // Nobody has changed this book in this window, so the timer must not be what writes it.
      return;
    }
    const next = recordedSnapshot(bookHistory, current, kind, Date.now(), crypto.randomUUID());
    if (!next) {
      return;
    }
    historyRef.current = next;
    setHistory(next);
  }

  function restoreSnapshotBook(id: string) {
    const bookHistory = historyRef.current;
    if (!bookHistory) {
      return;
    }
    const restored = restoredBook(bookHistory, id);
    switch (restored.kind) {
      case "absent":
        return;
      case "unreadable":
        noticeRef.current("That snapshot could not be read.");
        return;
      case "ready":
        noticeRef.current(null);
        setProject(restored.project);
        return;
      default: {
        const unexpected: never = restored;
        return unexpected;
      }
    }
  }

  function restoreSnapshotScene(id: string) {
    const bookHistory = historyRef.current;
    const current = projectRef.current;
    if (!bookHistory || !current) {
      noticeRef.current("Select a scene to restore.");
      return;
    }
    const restored = restoredScene(bookHistory, current, id);
    switch (restored.kind) {
      case "notice":
        noticeRef.current(restored.message);
        return;
      case "ready":
        noticeRef.current(null);
        setProject(restored.project);
        return;
      default: {
        const unexpected: never = restored;
        return unexpected;
      }
    }
  }

  function removeSnapshot(id: string) {
    const bookHistory = historyRef.current;
    if (!bookHistory) {
      return;
    }
    const next = withoutSnapshot(bookHistory, id);
    historyRef.current = next;
    setHistory(next);
  }

  async function openKnownBook(path: string, title: string) {
    if (projectRef.current) {
      await openBookWindow(path, title);
      return;
    }
    if (tauriAvailable() && (await raiseBookWindow(path))) {
      return;
    }
    await loadBook(path);
  }

  async function openRecentBook(path: string) {
    if (fileBusy.current) {
      return;
    }
    fileBusy.current = true;
    try {
      if (tauriAvailable() && (await raiseBookWindow(path))) {
        return;
      }
      if (filePathRef.current === path) {
        return;
      }
      await openKnownBook(path, titleFromBookPath(path));
    } catch (error: unknown) {
      noticeRef.current(error, "Could not open that novel.");
    } finally {
      fileBusy.current = false;
    }
  }

  async function openNovelFile() {
    if (fileBusy.current) {
      return;
    }
    fileBusy.current = true;
    try {
      const directory = await resolveDirectory(readFilePreferences(localStorage).directory);
      const picked = await pickNovelToOpen(directory);
      if (!picked) {
        return;
      }
      await openKnownBook(picked, picked);
    } catch (error: unknown) {
      noticeRef.current(error, "Could not open that novel.");
    } finally {
      fileBusy.current = false;
    }
  }

  async function saveNovelFile() {
    const current = projectRef.current;
    if (!current || fileBusy.current) {
      return;
    }
    fileBusy.current = true;
    try {
      if (savedCopy.snapshotsPending() || !historyRef.current) {
        noticeRef.current("This book is still opening.");
        return;
      }
      const directory = await resolveDirectory(readDialogDirectory(localStorage, filePathRef.current));
      const path = await pickNovelSaveAs(directory, bookFileName(current.title));
      if (!path) {
        return;
      }
      const previous = filePathRef.current;
      if (previous !== path && !(await bookLock.ensure(path))) {
        return;
      }
      const files = filesToSave(current, historyRef.current);
      await writeBook(path, files, [], true);
      writeDialogDirectory(localStorage, path, path);
      if (previous && previous !== path) {
        await bookLock.release(previous);
      }
      savedCopy.savedAs(files, historyRef.current, await stampOf(path));
      filePathRef.current = path;
      skipNextSave.current = true;
      setFilePath(path);
      bookLock.held();
      setSaveState("saved");
      setSaveError(null);
      rememberThisBook(path);
    } catch (error: unknown) {
      noticeRef.current(error, "Could not save.");
    } finally {
      fileBusy.current = false;
    }
  }

  useEffect(() => {
    if (!filePath) {
      return;
    }
    return bookLock.watch(filePath);
  }, [filePath]);

  useEffect(() => {
    if (!filePath || !tauriAvailable()) {
      return;
    }
    lastLook.current = Date.now();
    const timer = window.setInterval(() => {
      const now = Date.now();
      const asleep = slept(lastLook.current, now);
      lastLook.current = now;
      if (asleep) {
        void checkAfterWake(filePath);
        return;
      }
      if (!hold.current) {
        lookAtDisk(filePath);
      }
    }, watchEveryMs);
    return () => window.clearInterval(timer);
  }, [filePath]);

  useEffect(() => {
    if (!project || !filePath) {
      return;
    }
    if (skipNextSave.current) {
      skipNextSave.current = false;
      return;
    }
    const nextGeneration = ++generation.current;
    setSaveState("dirty");
    setSaveError(null);
    if (pendingSave.current !== null) {
      window.clearTimeout(pendingSave.current);
    }
    pendingSave.current = window.setTimeout(() => {
      pendingSave.current = null;
      void enqueueSave(nextGeneration);
    }, 1000);
  }, [project, history, filePath]);

  api.current = {
    reload: reloadSavedBook,
    drop: dropBook,
    cancelSave,
    noteSaved,
    noteSaveError,
  };

  return {
    project,
    setProject,
    filePath,
    ready,
    history,
    saveState,
    saveError,
    checking,
    loadBook,
    openRecentBook,
    createBook,
    importScrivener,
    answerImportMatter,
    fontRemap,
    openNovelFile,
    saveNovelFile,
    onWindowBlur() {
      bookLock.onBlur();
      flushSave();
    },
    onWindowFocus() {
      bookLock.onFocus();
      const path = filePathRef.current;
      if (path && !hold.current) {
        if (slept(lastLook.current, Date.now())) {
          void checkAfterWake(path);
        } else {
          lookAtDisk(path);
        }
      }
    },
    hasBook: () => filePathRef.current !== null,
    leaveBook,
    markReady,
    recordSnapshot,
    restoreSnapshotBook,
    restoreSnapshotScene,
    removeSnapshot,
  };
}

function confirmImportReplace(path: string): Promise<boolean> {
  return ask(importReplaceQuestion(path), {
    title: "Import Scrivener",
    kind: "warning",
    okLabel: "Replace",
    cancelLabel: "Cancel",
  });
}

function joined(...messages: (string | null)[]): string | null {
  return messages.filter((message) => message !== null).join(" ") || null;
}
