import { ask } from "@tauri-apps/plugin-dialog";
import { settleAtMostMs } from "./diskWatch.ts";
import { cloudCopy, fetchCloudCopy } from "./storage.ts";
import { tauriAvailable } from "./windows.ts";

/**
 * This computer's copy of a book in iCloud Drive. older: iCloud has told this Mac about a newer version that has
 * not been downloaded. absent: nothing is downloaded yet. local: the book is not in iCloud Drive.
 */
export type CloudCopy = { state: "local" | "current" | "older" | "absent"; conflict: boolean };

/** How long to wait for the system to say how a book stands in iCloud before carrying on without an answer. */
export const lookAtMostMs = 3_000;

/** How the book stands in iCloud Drive, or null when the system cannot say. It never throws and never hangs. */
async function lookInCloud(path: string): Promise<CloudCopy | null> {
  if (!tauriAvailable()) {
    return null;
  }
  return Promise.race([cloudCopy(path).catch(() => null), pause(lookAtMostMs).then(() => null)]);
}

/** Asks iCloud for the newest version and waits a limited time for a copy that will do. Returns the last answer it had. */
async function download(
  path: string,
  wanted: () => boolean,
  willDo: (copy: CloudCopy) => boolean,
): Promise<CloudCopy | null> {
  const giveUpAt = Date.now() + settleAtMostMs;
  let latest: CloudCopy | null = null;
  // Offline this fails or does nothing. Either way the version does not arrive, and that is what gets reported.
  void fetchCloudCopy(path).catch(() => undefined);
  while (wanted() && Date.now() < giveUpAt) {
    latest = (await lookInCloud(path)) ?? latest;
    if (latest && willDo(latest)) {
      break;
    }
    await pause(1_000);
  }
  return latest;
}

const isHere = ({ state }: CloudCopy) => state === "current" || state === "older";
const isNewest = ({ state }: CloudCopy) => state === "current";

/**
 * Makes sure there is a copy of the book on this computer to open, which may be an older one, and says how it stands.
 * Throws when the book is only in iCloud and does not come.
 */
export async function bringFromCloud(path: string, tell: (message: string | null) => void): Promise<CloudCopy | null> {
  const found = await lookInCloud(path);
  if (found?.state !== "absent") {
    return found;
  }
  tell(downloadingNotice);
  const copy = await download(path, () => true, isHere);
  if (!copy || !isHere(copy)) {
    throw new Error(notDownloaded);
  }
  tell(null);
  return copy;
}

/**
 * Waits until this computer has the newest version, the book is no longer `wanted`, or the writer has been told that
 * it has not come and chooses to edit the older copy. Returns how the book stands by then, starting from `copy`.
 */
export async function waitForNewest(path: string, copy: CloudCopy, wanted: () => boolean): Promise<CloudCopy> {
  let latest = copy;
  while (wanted()) {
    latest = (await download(path, wanted, isNewest)) ?? latest;
    if (isNewest(latest) || !wanted()) {
      break;
    }
    const editAnyway = await ask(olderCopyQuestion, {
      title: "A newer version is in iCloud",
      kind: "warning",
      okLabel: "Edit This Copy",
      cancelLabel: "Keep Waiting",
    });
    if (editAnyway) {
      break;
    }
  }
  return latest;
}

function pause(ms: number): Promise<void> {
  return new Promise((resolve) => window.setTimeout(resolve, ms));
}

export const downloadingNotice = "Downloading this book from iCloud…";

/** What to show when a book cannot open because it is only in iCloud. */
export const notDownloaded =
  "This book is in iCloud and has not downloaded to this Mac yet. Check the internet connection, then open it again.";

const olderCopyQuestion =
  "iCloud has a newer version of this book that has not downloaded to this Mac. This window shows an older copy. Anything you write here may clash with the newer version.";

export const conflictNotice =
  "iCloud is holding another version of this book that clashes with this one, because it changed on two computers. Check nothing is missing before you write.";
