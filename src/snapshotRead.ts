import { emptyHistory, historyFile, historyFromFiles, takeSnapshot, type BookFiles, type BookHistory } from "./bookArchive.ts";
import { readHistory } from "./storage.ts";

const tries = 3;
const pauseMs = 500;

/**
 * The snapshots to use for a book. `text` is what the file holds for them, or null when it has none worth keeping.
 * `warning` is set when the ones in the file could not be read, and these replace them at the next save.
 */
export type SnapshotsRead = { history: BookHistory; text: string | null; warning: string | null };

/**
 * Reads a book's snapshots, trying again in case the failure was momentary. When they cannot be read, the ones this
 * window already has take their place, or else a new set that starts with a full snapshot of the book.
 */
export async function readSnapshots(path: string, pages: BookFiles, ours: BookHistory | null): Promise<SnapshotsRead> {
  for (let attempt = 1; attempt <= tries; attempt += 1) {
    if (attempt > 1) {
      await new Promise((resolve) => window.setTimeout(resolve, pauseMs));
    }
    try {
      const text = await readHistory(path);
      const history = text === null ? emptyHistory(pages) : historyFromFiles({ [historyFile]: text });
      if (history) {
        return { history, text, warning: null };
      }
    } catch {
      // Counted as a failed try, the same as snapshots that are damaged.
    }
  }
  return ours
    ? { history: ours, text: null, warning: snapshotsPutBack }
    : { history: startSnapshotsAgain(pages), text: null, warning: snapshotsStartedAgain };
}

/** A new set of snapshots whose first one is the whole book, so it can be restored without any older snapshot. */
function startSnapshotsAgain(pages: BookFiles): BookHistory {
  return takeSnapshot({ checkpoint: {}, snapshots: [] }, pages, "auto", Date.now(), crypto.randomUUID());
}

export const snapshotsStartedAgain =
  "This book's older snapshots could not be read. A new set starts now with a full snapshot of the book, and replaces them the next time the book saves.";

export const snapshotsPutBack =
  "The snapshots in this book's file could not be read. The ones in this window replace them the next time the book saves.";
