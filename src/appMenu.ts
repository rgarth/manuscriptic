import { getCurrentWindow } from "@tauri-apps/api/window";
import { Menu, MenuItem, Submenu } from "@tauri-apps/api/menu";
import { commands, onCommands } from "./commands";
import { editCommandItems } from "./editMenu";
import { recentMenuBooks, titleFromBookPath } from "./filePrefs";
import { createFormatMenu } from "./formatMenu";
import { sendMenuCommand } from "./menuCommand";
import { createViewMenu } from "./viewMenu";
import { onChange } from "./menuSync";
import { loadRecentBooks } from "./windows";

let installed: Menu | null = null;
// The listeners that keep the installed menu's items current. The menu is
// rebuilt on every window focus, so each rebuild must drop the previous
// rebuild's listeners or every keystroke would update every menu ever built.
let following: Array<() => void> = [];
let field: HTMLInputElement | HTMLTextAreaElement | null = null;
let watching = false;

export async function installAppMenu(openPath: string | null): Promise<void> {
  if (navigator.userAgent.includes("Windows")) {
    await installWindowsMenu(openPath);
    return;
  }
  await installMacMenu(openPath);
}

async function installMacMenu(openPath: string | null): Promise<void> {
  const listening: Array<() => void> = [];
  try {
    await buildMacMenu(openPath, listening);
  } catch (error) {
    stopAll(listening);
    throw error;
  }
}

async function buildMacMenu(openPath: string | null, listening: Array<() => void>): Promise<void> {
  const menu = await Menu.default();
  const file = await fileCommandItems("Cmd+Option+,", openPath);
  const edit = await editCommandItems();
  const format = await createFormatMenu();
  listening.push(followFocus(file.sync), followFocus(edit.sync), followFocus(format.sync));
  const bar = await menu.items();
  let fileMenu: Submenu | null = null;
  for (const item of bar) {
    if (item instanceof Submenu && (await item.text()) === "File") {
      fileMenu = item;
      break;
    }
  }
  if (fileMenu) {
    await fileMenu.insert(file.items, 0);
  } else {
    const submenu = await Submenu.new({ text: "File", items: file.items });
    const afterAppMenu = navigator.userAgent.includes("Mac") ? 1 : 0;
    await menu.insert(submenu, afterAppMenu);
  }
  const itemsAfterFile = await menu.items();
  for (const item of itemsAfterFile) {
    if (item instanceof Submenu && (await item.text()) === "Edit") {
      await item.insert(edit.items, 0);
      break;
    }
  }
  const view = await createViewMenu();
  listening.push(view.stop);
  await insertAfter(menu, "Edit", view.menu);
  await insertAfter(menu, "View", format.menu);
  if (!document.hasFocus()) {
    stopAll(listening);
    await menu.close();
    return;
  }
  const previous = await menu.setAsAppMenu();
  await previous?.close();
  if (!navigator.userAgent.includes("Mac")) {
    await menu.setAsWindowMenu();
  }
  await installed?.close();
  installed = menu;
  replaceFollowing(listening);
}

async function installWindowsMenu(openPath: string | null): Promise<void> {
  const listening: Array<() => void> = [];
  try {
    await buildWindowsMenu(openPath, listening);
  } catch (error) {
    stopAll(listening);
    throw error;
  }
}

async function buildWindowsMenu(openPath: string | null, listening: Array<() => void>): Promise<void> {
  rememberTextField();
  const file = await fileCommandItems("Ctrl+Alt+,", openPath);
  const edit = await editCommandItems();
  const format = await createFormatMenu({ strike: "CmdOrCtrl+Shift+X", subscript: "CmdOrCtrl+Shift+," });
  const view = await createViewMenu();
  listening.push(keepUpdated(file.sync), keepUpdated(edit.sync), keepUpdated(format.sync), view.stop);
  const menu = await Menu.new({
    items: [
      await Submenu.new({
        text: "File",
        items: [...file.items, { item: "Separator" }, { item: "CloseWindow" }, { item: "Quit" }],
      }),
      await Submenu.new({
        text: "Edit",
        items: [
          ...edit.items,
          await historyItem("undo"),
          await historyItem("redo"),
          { item: "Separator" },
          { item: "Cut" },
          { item: "Copy" },
          { item: "Paste" },
          { item: "SelectAll" },
        ],
      }),
      view.menu,
      format.menu,
      await Submenu.new({
        text: "Window",
        items: [{ item: "Minimize" }, { item: "Maximize" }, { item: "Separator" }, { item: "CloseWindow" }],
      }),
      await Submenu.new({
        text: "Help",
        items: [{ item: { About: null } }],
      }),
    ],
  });
  const previous = await menu.setAsWindowMenu(getCurrentWindow());
  await previous?.close();
  if (installed && installed !== previous) {
    await installed.close();
  }
  installed = menu;
  replaceFollowing(listening);
}

function replaceFollowing(listening: Array<() => void>) {
  const stale = following;
  following = listening;
  stopAll(stale);
}

function stopAll(listening: Array<() => void>) {
  for (const stop of listening) {
    stop();
  }
  listening.length = 0;
}

async function fileCommandItems(
  bookSettingsAccelerator: string,
  openPath: string | null,
): Promise<{ items: Array<MenuItem | Submenu>; sync: () => void }> {
  const newProject = await MenuItem.new({
    id: "new-project",
    text: "New Project…",
    accelerator: "CmdOrCtrl+N",
    action: () => {
      sendMenuCommand({ name: "new" });
    },
  });
  const openNovel = await MenuItem.new({
    id: "open-novel",
    text: "Open…",
    accelerator: "CmdOrCtrl+O",
    action: () => {
      sendMenuCommand({ name: "open" });
    },
  });
  const openRecent = await openRecentMenu(openPath);
  const importScrivener = await MenuItem.new({
    id: "import-scrivener",
    text: "Import Scrivener…",
    action: () => {
      sendMenuCommand({ name: "import" });
    },
  });
  const saveNovelAs = await MenuItem.new({
    id: "save-novel-as",
    text: "Save As…",
    accelerator: "CmdOrCtrl+Shift+S",
    enabled: false,
    action: () => {
      sendMenuCommand({ name: "save-as" });
    },
  });
  const takeSnapshot = await MenuItem.new({
    id: "take-snapshot",
    text: "Take Snapshot",
    enabled: false,
    action: () => {
      sendMenuCommand({ name: "snapshot" });
    },
  });
  const compileBook = await MenuItem.new({
    id: "compile-book",
    text: "Compile…",
    enabled: false,
    action: () => {
      sendMenuCommand({ name: "compile" });
    },
  });
  const bookSettings = await MenuItem.new({
    id: "book-settings",
    text: "Book Settings…",
    accelerator: bookSettingsAccelerator,
    enabled: false,
    action: () => {
      sendMenuCommand({ name: "book-settings" });
    },
  });
  const settings = await MenuItem.new({
    id: "settings",
    text: "Settings…",
    accelerator: "CmdOrCtrl+,",
    action: () => {
      sendMenuCommand({ name: "settings" });
    },
  });

  const sync = onChange(
    () => {
      const current = commands();
      return [current.saveNovelAs !== null, current.takeSnapshot !== null, current.compile !== null, current.bookSettings !== null];
    },
    ([save, snapshot, compile, settings]) => {
      void saveNovelAs.setEnabled(save === true);
      void takeSnapshot.setEnabled(snapshot === true);
      void compileBook.setEnabled(compile === true);
      void bookSettings.setEnabled(settings === true);
    },
  );

  return {
    items: [newProject, openNovel, openRecent, importScrivener, saveNovelAs, takeSnapshot, compileBook, bookSettings, settings],
    sync,
  };
}

async function openRecentMenu(openPath: string | null): Promise<Submenu> {
  const books = recentMenuBooks(await loadRecentBooks(localStorage), openPath);
  const items =
    books.length === 0
      ? [await MenuItem.new({ id: "open-recent-empty", text: "None", enabled: false })]
      : await Promise.all(
          books.map((path, index) =>
            MenuItem.new({
              id: `open-recent-${index}`,
              text: titleFromBookPath(path) || path,
              action: () => {
                sendMenuCommand({ name: "open-recent", path });
              },
            }),
          ),
        );
  return Submenu.new({ id: "open-recent", text: "Open Recent", items });
}

function followFocus(sync: () => void): () => void {
  function run() {
    if (!document.hasFocus()) {
      return;
    }
    sync();
  }
  const stop = onCommands(run);
  run();
  return stop;
}

function keepUpdated(sync: () => void): () => void {
  const stop = onCommands(sync);
  sync();
  return stop;
}

function historyItem(kind: "undo" | "redo") {
  return MenuItem.new({
    id: `edit-${kind}`,
    text: kind === "undo" ? "Undo" : "Redo",
    accelerator: kind === "undo" ? "CmdOrCtrl+Z" : "CmdOrCtrl+Y",
    action: () => {
      const target = field;
      if (target && target.isConnected) {
        target.focus();
        document.execCommand(kind);
        return;
      }
      sendMenuCommand({ name: kind });
    },
  });
}

function rememberTextField() {
  if (watching) {
    return;
  }
  watching = true;
  window.addEventListener("focusin", () => {
    const active = document.activeElement;
    field = active instanceof HTMLInputElement || active instanceof HTMLTextAreaElement ? active : null;
  });
}

async function insertAfter(menu: Menu, after: string, item: Submenu) {
  const bar = await menu.items();
  let index = bar.length;
  for (let position = 0; position < bar.length; position += 1) {
    const entry = bar[position];
    if (entry instanceof Submenu && (await entry.text()) === after) {
      index = position + 1;
      break;
    }
  }
  await menu.insert(item, index);
}
