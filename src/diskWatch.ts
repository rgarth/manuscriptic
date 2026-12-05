import { historyFile, type BookFiles } from "./bookArchive.ts";

/** When the book file last changed and how big it is, as the operating system reports it. */
export type BookStamp = { modified: number; size: number };

/** How often an open window looks at the book file. */
export const watchEveryMs = 5_000;
/** A gap this long between two looks means the computer slept, or the window was frozen in the background. */
export const sleptAfterMs = 60_000;

/** After waking, the book stays read-only at least this long, so a sync service has time to bring a newer copy. */
export const settleAtLeastMs = 8_000;
/** The book file must have stopped changing for this long before the check ends. */
export const settleQuietMs = 3_000;
/** Never keep the book read-only longer than this. */
export const settleAtMostMs = 30_000;

export function sameStamp(left: BookStamp | null, right: BookStamp | null): boolean {
  return left !== null && right !== null && left.modified === right.modified && left.size === right.size;
}

export function slept(lastLook: number, now: number): boolean {
  return now - lastLook > sleptAfterMs;
}

/** True when two copies of the book hold the same pages and history, whatever order they were read in. */
export function sameFiles(left: BookFiles | null, right: BookFiles): boolean {
  return sameExcept(left, right, null);
}

/** True when two copies hold the same pages, even if one has snapshots the other lacks. */
export function samePages(left: BookFiles | null, right: BookFiles): boolean {
  return sameExcept(left, right, historyFile);
}

function sameExcept(left: BookFiles | null, right: BookFiles, skip: string | null): boolean {
  if (!left) {
    return false;
  }
  const names = Object.keys(right).filter((name) => name !== skip);
  const others = Object.keys(left).filter((name) => name !== skip);
  return names.length === others.length && names.every((name) => left[name] === right[name]);
}

/**
 * What a window does when the book on disk is not the copy it last read or wrote.
 * same: nothing changed after all. history: only snapshots changed, so take them and keep editing.
 * reload: show the newer copy. keep: keep this window's edits as a snapshot in the newer copy, then show it.
 */
export type DiskVerdict = "same" | "history" | "reload" | "keep";

export function diskVerdict(stored: BookFiles | null, onDisk: BookFiles, unsaved: boolean): DiskVerdict {
  if (sameFiles(stored, onDisk)) {
    return "same";
  }
  if (samePages(stored, onDisk)) {
    return "history";
  }
  return unsaved ? "keep" : "reload";
}

export type Settling = { startedAt: number; stamp: BookStamp | null; quietSince: number };

export function startSettling(now: number, stamp: BookStamp | null): Settling {
  return { startedAt: now, stamp, quietSince: now };
}

/** One look at the book file while waking. Done once the file has been quiet long enough, or the wait is over. */
export function settleStep(settling: Settling, now: number, stamp: BookStamp | null): { settling: Settling; done: boolean } {
  const quiet = sameStamp(settling.stamp, stamp) || (settling.stamp === null && stamp === null);
  const next = quiet ? settling : { ...settling, stamp, quietSince: now };
  const waited = now - next.startedAt;
  const done = waited >= settleAtMostMs || (waited >= settleAtLeastMs && now - next.quietSince >= settleQuietMs);
  return { settling: next, done };
}

export const reloadedNotice = "This book changed on another computer, so this window now shows the newer copy.";

export function keptNotice(at: string): string {
  return `This book changed on another computer. The edits from this window are kept in the snapshot from ${at}, and this window now shows the newer copy.`;
}
