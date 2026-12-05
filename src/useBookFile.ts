import { ask } from "@tauri-apps/plugin-dialog";
import { useEffect, useRef, useState } from "react";
import {
  bookFromFiles,
  emptyHistory,
  filesForBook,
  historyFile,
  historyFromFiles,
  planSave,
  rememberSave,
  withHistory,
  type BookFiles,
  type BookHistory,
  type DiskHistory,
} from "./bookArchive";
import {
  bookFromArchive,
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
  diskVerdict,
  sameStamp,
  settleStep,
  slept,
  startSettling,
  watchEveryMs,
  type BookStamp,
} from "./diskWatch";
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
import {
  bookIsOpen,
  bookStamp,
  fileExists,
  raiseBookWindow,
  readBook,
  readHistory,
  readScrivener,
  writeBook,
} from "./storage";
import { clearBookQuery, openBookWindow, tauriAvailable } from "./windows";

export type SaveState = "saved" | "dirty" | "saving" | "error";

type Notice = (error: unknown, fallback?: string) => void;

export function useBookFile(showNotice: Notice) {
  const [project, setProject] = useState<ProjectFile | null>(null);
  const [filePath, setFilePath] = useState<string | null>(null);
  const [ready, setReady] = useState(false);
  const [saveState, setSaveState] = useState<SaveState>("saved");
  const [saveError, setSaveError] = useState<string | null>(null);
  const [history, setHistory] = useState<BookHistory | null>(null);
  const [answerImportMatter, setAnswerImportMatter] = useState<((choice: boolean | null) => void) | null>(null);
  const [fontRemap, setFontRemap] = useState<FontRemapPending | null>(null);
  const [checking, setChecking] = useState(false);

  const skipNextSave = useRef(true);
  const generation = useRef(0);
  const pendingSave = useRef<number | null>(null);
  const saveQueue = useRef<Promise<void>>(Promise.resolve());
  const projectRef = useRef<ProjectFile | null>(null);
  const filePathRef = useRef<string | null>(null);
  const historyRef = useRef<BookHistory | null>(null);
  const storedFiles = useRef<BookFiles | null>(null);
  const disk = useRef<DiskHistory>({ phase: "absent" });
  const fileBusy = useRef(false);
  const stamp = useRef<BookStamp | null>(null);
  const lastLook = useRef(Date.now());
  const checkingRef = useRef(false);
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
      historySettled: () => disk.current.phase !== "unread",
      applyProject: (next) => setProject(next),
      setPending: setFontRemap,
    });
  }
  const fontRemapCtl = fonts.current;

  function filesForSave(current: ProjectFile, bookHistory: BookHistory): BookFiles {
    const pages = filesForBook(current);
    const onDisk = disk.current;
    if (onDisk.phase === "ready" && bookHistory === onDisk.history) {
      return { ...pages, [historyFile]: onDisk.text };
    }
    return withHistory(pages, bookHistory);
  }

  function rememberDisk(files: BookFiles, bookHistory: BookHistory) {
    storedFiles.current = files;
    const text = files[historyFile];
    disk.current = text !== undefined ? { phase: "ready", history: bookHistory, text } : { phase: "absent" };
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

  async function noteStamp(path: string) {
    stamp.current = await stampOf(path);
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
    if (!current || !bookHistory) {
      return false;
    }
    return planSave(storedFiles.current, filesForSave(current, bookHistory), disk.current).rewrite;
  }

  /**
   * Compares the book on disk with the copy this window last read or wrote. When another computer has
   * replaced it, a window with nothing unsaved shows the newer copy. A window with unsaved edits keeps
   * them as a snapshot in the newer copy before showing it, so neither computer's work is lost.
   * Returns true when the book on disk was the one this window expected.
   */
  async function matchDisk(path: string, force = false): Promise<boolean> {
    if (!tauriAvailable() || filePathRef.current !== path || disk.current.phase === "unread") {
      return true;
    }
    const seen = await stampOf(path);
    if (seen === null || (!force && sameStamp(seen, stamp.current))) {
      return true;
    }
    const opened = await readWholeBook(path);
    if (filePathRef.current !== path) {
      return true;
    }
    const current = projectRef.current;
    const bookHistory = historyRef.current;
    const verdict = diskVerdict(storedFiles.current, opened.files, hasUnsavedEdits());
    if (verdict === "same") {
      stamp.current = seen;
      return true;
    }
    if (verdict === "history") {
      // Only the snapshots changed elsewhere. Take them, and keep any edits made here for the next save.
      rememberDisk(opened.files, opened.history);
      stamp.current = seen;
      historyRef.current = opened.history;
      setHistory(opened.history);
      return false;
    }
    if (!force && bookLock.lost()) {
      return false;
    }
    if (verdict === "reload" || !current || !bookHistory) {
      cancelSave();
      rememberDisk(opened.files, opened.history);
      stamp.current = seen;
      showBook(opened.project, path, opened.history);
      noteSaved();
      noticeRef.current(reloadedNotice);
      return false;
    }
    const at = Date.now();
    const kept = recordedSnapshot(opened.history, current, "manual", at, crypto.randomUUID()) ?? opened.history;
    const files = filesToSave(opened.project, kept);
    cancelSave();
    await writeBook(path, files, [], true);
    rememberDisk(files, kept);
    await noteStamp(path);
    showBook(opened.project, path, kept);
    noteSaved();
    noticeRef.current(keptNotice(new Date(at).toLocaleString([], { dateStyle: "medium", timeStyle: "short" })));
    return false;
  }

  /**
   * After the computer wakes, the window is read-only until the book file has been quiet for a moment, so a
   * sync service has a chance to bring a newer copy before anything typed here can be saved over it.
   */
  async function checkAfterWake(path: string) {
    if (checkingRef.current) {
      return;
    }
    checkingRef.current = true;
    lastLook.current = Date.now();
    setChecking(true);
    let expected = false;
    try {
      let settling = startSettling(Date.now(), await stampOf(path));
      for (;;) {
        await new Promise((resolve) => window.setTimeout(resolve, 1_000));
        const step = settleStep(settling, Date.now(), await stampOf(path));
        settling = step.settling;
        if (step.done) {
          break;
        }
      }
      expected = await serial(() => matchDisk(path));
    } catch (error: unknown) {
      noticeRef.current(error, "Could not check the book on disk.");
    } finally {
      lastLook.current = Date.now();
      checkingRef.current = false;
      setChecking(false);
    }
    if (expected && filePathRef.current === path && hasUnsavedEdits()) {
      // Edits made before the lid closed, on the copy that is still the latest.
      void enqueueSave(generation.current);
    }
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
    if (checkingRef.current) {
      return Promise.resolve();
    }
    if (tauriAvailable() && slept(lastLook.current, Date.now())) {
      // A save timer that was waiting when the lid closed fires first thing on waking. Check the disk before it writes.
      void checkAfterWake(path);
      return Promise.resolve();
    }
    const started = disk.current;
    const next = filesForSave(current, bookHistory);
    const patch = planSave(storedFiles.current, next, started);
    if (!patch.rewrite) {
      setSaveState("saved");
      setSaveError(null);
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
      if (!(await matchDisk(path))) {
        return;
      }
      await writeBook(path, patch.files, patch.keep, true);
      await noteStamp(path);
      const remembered = rememberSave(storedFiles.current, next, started, disk.current, bookHistory);
      storedFiles.current = remembered.files;
      disk.current = remembered.disk;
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

  function rememberThisBook(path: string) {
    try {
      rememberRecentBook(localStorage, path);
    } catch (error: unknown) {
      noticeRef.current(error, "Could not remember this open book.");
    }
  }

  function showBook(next: ProjectFile, path: string, bookHistory: BookHistory) {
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
    fontRemapCtl.invalidate();
    historyRef.current = null;
    filePathRef.current = null;
    storedFiles.current = null;
    stamp.current = null;
    disk.current = { phase: "absent" };
    setHistory(null);
    setFilePath(null);
    setProject(null);
    setReady(true);
    setSaveState("saved");
    setSaveError(null);
  }

  async function readWholeBook(path: string) {
    const files = await readBook(path);
    const text = await readHistory(path);
    const all = text == null ? files : { ...files, [historyFile]: text };
    return { ...bookFromArchive(all), files: all };
  }

  async function reloadSavedBook(path: string) {
    if (hasUnsavedEdits()) {
      // Taking the lock back must not throw away what was typed here. Keep it, as a snapshot if the book moved on.
      if (await matchDisk(path, true)) {
        window.setTimeout(() => void enqueueSave(generation.current), 0);
      }
      await fontRemapCtl.settle(path);
      return;
    }
    const seen = await stampOf(path);
    const opened = await readWholeBook(path);
    if (filePathRef.current !== path) {
      return;
    }
    rememberDisk(opened.files, opened.history);
    stamp.current = seen;
    showBook(opened.project, path, opened.history);
    await fontRemapCtl.settle(path);
  }

  async function attachHistory(path: string) {
    try {
      const text = await readHistory(path);
      if (filePathRef.current !== path) {
        return;
      }
      if (text == null) {
        disk.current = { phase: "absent" };
        return;
      }
      const loaded = historyFromFiles({ ...(storedFiles.current ?? {}), [historyFile]: text });
      if (!loaded) {
        throw new Error("That book could not be read.");
      }
      if (filePathRef.current !== path) {
        return;
      }
      storedFiles.current = { ...(storedFiles.current ?? {}), [historyFile]: text };
      disk.current = { phase: "ready", history: loaded, text };
      skipNextSave.current = true;
      historyRef.current = loaded;
      setHistory(loaded);
    } finally {
      if (filePathRef.current === path && disk.current.phase === "unread") {
        disk.current = { phase: "absent" };
      }
    }
  }

  async function loadBook(path: string) {
    if (!(await bookLock.ensure(path))) {
      setReady(true);
      return;
    }
    const seen = await stampOf(path);
    const files = await readBook(path);
    const opened = bookFromFiles(files);
    if (!opened) {
      throw new Error("That book could not be read.");
    }
    const pending = emptyHistory(files);
    disk.current = { phase: "unread" };
    storedFiles.current = files;
    stamp.current = seen;
    showBook(opened, path, pending);
    bookLock.held();
    try {
      await attachHistory(path);
    } catch (error: unknown) {
      noticeRef.current(error, "Could not read the book's history.");
    }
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
    rememberDisk(created.files, created.history);
    await noteStamp(path);
    showBook(created.project, path, created.history);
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
    if (!current || !bookHistory || !filePathRef.current || disk.current.phase === "unread" || bookLock.lost()) {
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
      if (disk.current.phase === "unread" || !historyRef.current) {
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
      rememberDisk(files, historyRef.current);
      await noteStamp(path);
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
      if (checkingRef.current) {
        return;
      }
      void serial(() => matchDisk(filePath)).catch((error: unknown) => {
        noticeRef.current(error, "Could not check the book on disk.");
      });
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
      if (path && !checkingRef.current) {
        if (slept(lastLook.current, Date.now())) {
          void checkAfterWake(path);
        } else {
          void serial(() => matchDisk(path)).catch((error: unknown) => {
            noticeRef.current(error, "Could not check the book on disk.");
          });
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
