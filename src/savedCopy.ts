import {
  filesForBook,
  historyFile,
  planSave,
  rememberSave,
  sameWriting,
  withHistory,
  type BookFiles,
  type BookHistory,
  type BookPatch,
  type DiskHistory,
} from "./bookArchive.ts";
import { diskVerdict, type BookStamp, type DiskVerdict } from "./diskWatch.ts";
import type { ProjectFile } from "./model/project.ts";

/** A book as read from disk. `files` has no snapshots in it when the file had none that could be read. */
export type BookRead = { files: BookFiles; project: ProjectFile; history: BookHistory };

/** One save: what to write, and what to remember once it is written. */
export type Save = { patch: BookPatch; files: BookFiles; history: BookHistory; started: DiskHistory };

type Copy = {
  /** The book file's own text, and how far its snapshots have been read. Saves are planned against these. */
  files: BookFiles;
  disk: DiskHistory;
  stamp: BookStamp | null;
  /**
   * The book as this window opened or last saved it, in the form a save would write. Opening fills in settings an
   * older version did not have, so this can differ from `files` without anyone having edited the book.
   */
  point: { files: BookFiles; history: BookHistory };
  savedHere: boolean;
};

/** What this window knows of the book file: the one place that says what is on disk and whether there are edits to save. */
export function createSavedCopy() {
  let copy: Copy | null = null;

  function known(): Copy {
    if (!copy) {
      throw new Error("The book is not ready.");
    }
    return copy;
  }

  function diskHistory(files: BookFiles, history: BookHistory): DiskHistory {
    const text = files[historyFile];
    return text === undefined ? { phase: "absent" } : { phase: "ready", history, text };
  }

  function edited(project: ProjectFile, history: BookHistory): boolean {
    return copy !== null && (history !== copy.point.history || !sameWriting(copy.point.files, filesForBook(project)));
  }

  return {
    /** The book was read from disk, or written there by something other than an ordinary save. */
    opened({ files, project, history }: BookRead, stamp: BookStamp | null) {
      const point = { files: filesForBook(project), history };
      copy = { files, disk: diskHistory(files, history), stamp, point, savedHere: false };
    },

    /** The book was opened without its snapshots, which are still being read. */
    openedPages({ files, project, history }: BookRead, stamp: BookStamp | null) {
      copy = { files, disk: { phase: "unread" }, stamp, point: { files: filesForBook(project), history }, savedHere: false };
    },

    /** The snapshots were read from disk, so they are not an edit. Null text when the file has none to keep. */
    snapshotsRead(history: BookHistory, text: string | null) {
      const { [historyFile]: _old, ...pages } = known().files;
      const files = text === null ? pages : { ...pages, [historyFile]: text };
      copy = { ...known(), files, disk: diskHistory(files, history), point: { ...known().point, history } };
    },

    /** The snapshots on disk turned out to be damaged, so the next save writes this window's instead of keeping them. */
    snapshotsDamaged() {
      const { [historyFile]: _old, ...files } = known().files;
      copy = { ...known(), files, disk: { phase: "absent" } };
    },

    snapshotsPending: () => copy?.disk.phase === "unread",

    stamp: () => copy?.stamp ?? null,

    stamped(stamp: BookStamp | null) {
      copy = { ...known(), stamp };
    },

    compare: (onDisk: BookFiles, unsaved: boolean): DiskVerdict => diskVerdict(copy?.files ?? null, onDisk, unsaved),

    /** True when there is something of the writer's to save. What opening filled in and the view are saved along with it. */
    edited,

    /** True once anyone has changed the book in this window, saved or not. */
    changedHere: (project: ProjectFile, history: BookHistory) => copy?.savedHere || edited(project, history),

    plan(project: ProjectFile, history: BookHistory): Save {
      const { files: stored, disk } = known();
      const pages = filesForBook(project);
      const files =
        disk.phase === "ready" && history === disk.history
          ? { ...pages, [historyFile]: disk.text }
          : withHistory(pages, history);
      return { patch: planSave(stored, files, disk), files, history, started: disk };
    },

    saved({ files, history, started }: Save, stamp: BookStamp | null) {
      const before = known();
      const remembered = rememberSave(before.files, files, started, before.disk, history);
      // A save made while the snapshots were still being read did not write them, so they stay as they were read.
      const savedHistory = started.phase === "unread" ? before.point.history : history;
      copy = { ...remembered, stamp, point: { files, history: savedHistory }, savedHere: true };
    },

    /** The whole book was written to a file of the writer's choosing, which is the one this window saves to from now on. */
    savedAs(files: BookFiles, history: BookHistory, stamp: BookStamp | null) {
      copy = { files, disk: diskHistory(files, history), stamp, point: { files, history }, savedHere: true };
    },

    closed() {
      copy = null;
    },
  };
}
