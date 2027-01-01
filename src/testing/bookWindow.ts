import { mkdtempSync, existsSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { mock } from "node:test";
import { runHook } from "./hookRunner.ts";
import type { BookFiles } from "../bookArchive.ts";
import type { ProjectFile } from "../model/project.ts";

/**
 * Opens a book through the real useBookFile hook, with a throwaway file in a temp folder standing in for the
 * disk and a mocked clock. Only the Rust commands, the native dialogs and React itself are stand-ins.
 */
registerHooks({
  resolve(specifier, context, next) {
    if (specifier === "react") {
      return { url: new URL("./hookRunner.ts", import.meta.url).href, shortCircuit: true };
    }
    try {
      return next(specifier, context);
    } catch (error) {
      if (!specifier.startsWith(".")) {
        throw error;
      }
      return next(`${specifier}.ts`, context);
    }
  },
});

type Handler = (args: Record<string, unknown>) => unknown;

function memoryStorage() {
  const held = new Map<string, string>();
  return {
    getItem: (key: string) => held.get(key) ?? null,
    setItem: (key: string, value: string) => void held.set(key, value),
    removeItem: (key: string) => void held.delete(key),
  };
}

function define(name: string, value: unknown) {
  Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
}

let writtenAt = 1_000_000;

/** Puts a copy of the book on disk, as a sync service or the other computer would. */
export function putBook(path: string, files: BookFiles) {
  writeFileSync(path, JSON.stringify(files));
  writtenAt += 1;
  utimesSync(path, writtenAt, writtenAt);
}

export function bookOnDisk(path: string): BookFiles {
  return JSON.parse(readFileSync(path, "utf8")) as BookFiles;
}

export async function openBook(files: BookFiles, commands: Record<string, Handler> = {}) {
  const folder = mkdtempSync(join(tmpdir(), "manuscriptic-window-"));
  const path = join(folder, "Castus.manuscriptic");
  putBook(path, files);
  const notices: string[] = [];
  let writes = 0;
  const handlers: Record<string, Handler> = {
    claim_book_lock: () => ({ state: "ours" }),
    refresh_book_lock: () => true,
    release_book_lock: () => null,
    raise_book_window: () => false,
    list_fonts: () => [],
    cloud_copy: () => ({ state: "local", conflict: false }),
    fetch_cloud_copy: () => null,
    book_stamp: () => {
      const found = existsSync(path) ? statSync(path) : null;
      return found && { modified: found.mtimeMs, size: found.size };
    },
    read_book: () => {
      const { "history.json": _history, ...pages } = bookOnDisk(path);
      return pages;
    },
    read_history: () => bookOnDisk(path)["history.json"] ?? null,
    write_book: (args) => {
      writes += 1;
      const before = bookOnDisk(path);
      const kept = (args.keep as string[]).map((name) => [name, before[name]]);
      putBook(path, { ...Object.fromEntries(kept), ...(args.files as BookFiles) });
      return null;
    },
    ...commands,
  };

  mock.timers.enable({ apis: ["setTimeout", "setInterval", "Date"], now: 1_800_000_000_000 });
  define("window", globalThis);
  define("localStorage", memoryStorage());
  define("sessionStorage", memoryStorage());
  define("document", { hasFocus: () => true });
  define("location", { href: "http://localhost/", search: "" });
  define("__TAURI_INTERNALS__", {
    invoke: async (command: string, args: Record<string, unknown>) => {
      const handler = handlers[command];
      if (!handler) {
        throw new Error(`No stand-in for ${command}`);
      }
      return handler(args);
    },
  });

  const { useBookFile } = await import("../useBookFile.ts");
  const mounted = runHook(() =>
    useBookFile((error) => {
      if (error != null) {
        notices.push(error instanceof Error ? error.message : String(error));
      }
    }),
  );
  /** Lets promises and renders finish without moving the clock. */
  const settle = async () => {
    for (let turn = 0; turn < 5; turn += 1) {
      await new Promise((resolve) => setImmediate(resolve));
    }
  };
  const window = {
    path,
    notices,
    writes: () => writes,
    bytes: () => readFileSync(path, "utf8"),
    file: mounted.result,
    settle,
    /** Runs the clock the way an awake computer does, one second at a time. */
    async wait(ms: number) {
      for (let passed = 0; passed < ms; passed += 1_000) {
        mock.timers.tick(1_000);
        await settle();
      }
    },
    /** Jumps the clock without any timers running between, as closing the lid does. */
    async sleep(ms: number) {
      mock.timers.setTime(Date.now() + ms);
      await settle();
    },
    async change(edit: (project: ProjectFile) => ProjectFile) {
      mounted.result().setProject((current) => (current ? edit(current) : current));
      await settle();
    },
    async close() {
      mounted.result().onWindowBlur();
      await mounted.result().leaveBook();
      await settle();
    },
    cleanUp() {
      mounted.unmount();
      mock.timers.reset();
      rmSync(folder, { recursive: true, force: true });
    },
  };
  const opening = mounted.result().loadBook(path).catch((error: unknown) => {
    notices.push(error instanceof Error ? error.message : String(error));
  });
  await settle();
  return { ...window, opening };
}
