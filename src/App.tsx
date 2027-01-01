import { listen } from "@tauri-apps/api/event";
import { getAllWebviewWindows, getCurrentWebviewWindow } from "@tauri-apps/api/webviewWindow";
import { useEffect, useRef, useState } from "react";
import { installAppMenu } from "./appMenu";
import { insertScene, insertSection } from "./binderActions";
import { commands, registerCommands } from "./commands";
import Desk, { Gate, preloadSceneEditor, type DeskDialog } from "./Desk";
import FontRemapDialog from "./FontRemapDialog";
import Settings from "./Settings";
import { booksOnStartup, readSnapshotMinutes, type SnapshotMinutes } from "./filePrefs";
import { menuCommand, type MenuCommand } from "./menuCommand";
import { pageKey } from "./menuPlan";
import { removal } from "./model/binder";
import { leafAction } from "./model/project";
import { launchBooks } from "./storage";
import { useBookFile, type Checking } from "./useBookFile";
import { useNotice } from "./useNotice";
import { bookQuery, tauriAvailable, windowClose } from "./windows";
import "./App.css";
import "./editor.css";

export default function App() {
  const [notice, showNotice] = useNotice();
  const [binderOpen, setBinderOpen] = useState(true);
  const [pendingTrash, setPendingTrash] = useState<string | null>(null);
  const [dialog, setDialog] = useState<DeskDialog | null>(null);
  const [snapshotMinutes, setSnapshotMinutes] = useState<SnapshotMinutes>(() =>
    readSnapshotMinutes(localStorage),
  );
  const runMenu = useRef<(command: MenuCommand) => void>(() => undefined);
  const open = useRef({ dialog: null as DeskDialog | null, pendingTrash: null as string | null });
  open.current = { dialog, pendingTrash };

  const file = useBookFile(showNotice);
  const project = file.project;
  const checking = useRef<Checking | null>(null);
  checking.current = file.checking;

  useEffect(() => {
    if (file.checking && document.activeElement instanceof HTMLElement) {
      document.activeElement.blur();
    }
  }, [file.checking]);
  const selectedId = project?.view.selectedId ?? null;

  useEffect(() => {
    if (!tauriAvailable()) {
      return;
    }
    const name = project?.title.trim() ?? "";
    const title = name ? `Manuscriptic - ${name}` : "Manuscriptic";
    void getCurrentWebviewWindow().setTitle(title).catch((error: unknown) => {
      showNotice(error, "Could not retitle the window.");
    });
  }, [project?.title, showNotice]);
  const hadBook = useRef(false);

  useEffect(() => {
    if (project) {
      hadBook.current = true;
      return;
    }
    if (!hadBook.current) {
      return;
    }
    hadBook.current = false;
    setDialog(null);
    setPendingTrash(null);
  }, [project]);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const query = bookQuery();
        const launched = query || !tauriAvailable() ? [] : await launchBooks();
        if (cancelled) {
          return;
        }
        const first = launched[0] ?? booksOnStartup(localStorage, query);
        if (!first) {
          file.markReady();
          return;
        }
        preloadSceneEditor();
        try {
          await file.loadBook(first);
        } catch (error: unknown) {
          if (!cancelled) {
            showNotice(error, "Could not open that novel.");
            file.markReady();
          }
        }
      } catch {
        if (!cancelled) {
          file.markReady();
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    function onKey(event: KeyboardEvent) {
      const hit = pageKey({
        key: event.key,
        ctrl: event.ctrlKey,
        meta: event.metaKey,
        shift: event.shiftKey,
        alt: event.altKey,
      });
      if (hit) {
        event.preventDefault();
        switch (hit.name) {
          case "binder":
            setBinderOpen((value) => !value);
            return;
          case "ignore":
            return;
          case "open":
          case "save-as":
          case "settings":
          case "new":
            runMenu.current({ name: hit.name });
            return;
          default: {
            const unexpected: never = hit;
            return unexpected;
          }
        }
      }
      if (event.key === "Escape") {
        if (open.current.dialog) {
          setDialog(null);
          return;
        }
        if (open.current.pendingTrash) {
          setPendingTrash(null);
          return;
        }
        setBinderOpen(true);
      }
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  useEffect(() => {
    function onBlur() {
      file.onWindowBlur();
    }
    window.addEventListener("blur", onBlur);
    return () => window.removeEventListener("blur", onBlur);
  }, []);

  useEffect(() => {
    if (!tauriAvailable()) {
      return;
    }
    let stop = () => {};
    let cancelled = false;
    void getCurrentWebviewWindow()
      .onCloseRequested(async (event) => {
        event.preventDefault();
        const openWindows = (await getAllWebviewWindows()).length;
        if (windowClose(file.hasBook(), openWindows) === "leave") {
          await file.leaveBook();
          return;
        }
        await getCurrentWebviewWindow().destroy();
      })
      .then((unlisten) => {
        if (cancelled) {
          unlisten();
          return;
        }
        stop = unlisten;
      })
      .catch((error: unknown) => {
        showNotice(error, "Could not watch the window closing.");
      });
    return () => {
      cancelled = true;
      stop();
    };
  }, []);

  function askTrash(id: string | null) {
    if (!project || !id || !removal(project, id)) {
      return;
    }
    setPendingTrash(id);
  }

  function runMenuCommand(command: MenuCommand) {
    switch (command.name) {
      case "new":
        void file.createBook();
        return;
      case "open":
        void file.openNovelFile();
        return;
      case "open-recent":
        void file.openRecentBook(command.path);
        return;
      case "import":
        void file.importScrivener();
        return;
      case "save-as":
        void file.saveNovelFile();
        return;
      case "snapshot":
        setDialog("snapshots");
        file.recordSnapshot("manual");
        return;
      case "compile":
        if (!project) {
          return;
        }
        setDialog("compile");
        return;
      case "book-settings":
        if (!project) {
          return;
        }
        setDialog("book-settings");
        return;
      case "settings":
        setDialog("settings");
        return;
      case "new-scene":
        file.setProject((current) => (current ? insertScene(current, current.view.selectedId) : current));
        return;
      case "new-section":
        file.setProject((current) => (current ? insertSection(current, current.view.selectedId) : current));
        return;
      case "trash":
        askTrash(project?.view.selectedId ?? null);
        return;
      case "find":
        commands().find?.();
        return;
      case "find-next":
        commands().findNext?.();
        return;
      case "find-previous":
        commands().findPrevious?.();
        return;
      case "replace":
        commands().replace?.();
        return;
      case "smarten-punctuation":
        commands().smartenPunctuation?.();
        return;
      case "undo":
        commands().undo?.();
        return;
      case "redo":
        commands().redo?.();
        return;
      case "format":
        commands().format?.(command.command);
        return;
      case "align":
        commands().applyAlign?.(command.align);
        return;
      default: {
        const unexpected: never = command;
        return unexpected;
      }
    }
  }
  runMenu.current = runMenuCommand;

  // Every keystroke makes a new book. The commands only depend on whether a
  // book is open and on what the selection's trash and new-leaf items say, so
  // they are republished (and the menus updated) only when those change.
  const bookOpen = project !== null;
  const trashing = project && selectedId ? removal(project, selectedId) : null;
  const trashKey = trashing ? `${trashing.action}:${trashing.label}` : "";
  const leafLabel = project ? leafAction(project, selectedId).menuLabel : "New Scene";
  useEffect(() => {
    return registerCommands({
      openSettings: () => runMenu.current({ name: "settings" }),
      newProject: () => runMenu.current({ name: "new" }),
      takeSnapshot: bookOpen ? () => runMenu.current({ name: "snapshot" }) : null,
      compile: bookOpen ? () => runMenu.current({ name: "compile" }) : null,
      bookSettings: bookOpen ? () => runMenu.current({ name: "book-settings" }) : null,
      openNovel: () => runMenu.current({ name: "open" }),
      saveNovelAs: bookOpen ? () => runMenu.current({ name: "save-as" }) : null,
      newScene: bookOpen ? () => runMenu.current({ name: "new-scene" }) : null,
      newSection: bookOpen ? () => runMenu.current({ name: "new-section" }) : null,
      trash: bookOpen ? () => runMenu.current({ name: "trash" }) : null,
      removal: trashing,
      leafLabel,
    });
  }, [bookOpen, trashKey, leafLabel]);

  const menuBook = useRef<string | null>(null);
  menuBook.current = file.filePath;

  useEffect(() => {
    if (!document.hasFocus()) {
      return;
    }
    void installAppMenu(menuBook.current).catch((error: unknown) => {
      showNotice(error, "Could not install the menu.");
    });
  }, [file.filePath, showNotice]);

  useEffect(() => {
    if (!tauriAvailable()) {
      return;
    }
    function onFocus() {
      void installAppMenu(menuBook.current).catch((error: unknown) => {
        showNotice(error, "Could not install the menu.");
      });
      file.onWindowFocus();
    }
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  }, [showNotice]);

  useEffect(() => {
    if (!tauriAvailable()) {
      return;
    }
    let unlisten: (() => void) | undefined;
    void listen("manuscriptic-command", (event) => {
      const command = menuCommand(event.payload);
      if (!command || !document.hasFocus() || checking.current) {
        return;
      }
      runMenu.current(command);
    }).then((stop) => {
      unlisten = stop;
    });
    return () => {
      unlisten?.();
    };
  }, []);

  // Keyed on whether a book is open, not on the book itself, so typing does
  // not keep restarting the timer.
  useEffect(() => {
    if (!snapshotMinutes || !bookOpen) {
      return;
    }
    const timer = window.setInterval(() => {
      file.recordSnapshot("auto");
    }, snapshotMinutes * 60 * 1000);
    return () => {
      window.clearInterval(timer);
    };
  }, [snapshotMinutes, bookOpen]);

  const gateSettings = dialog === "settings" ? (
    <Settings onClose={() => setDialog(null)} />
  ) : null;
  const importMatter = file.answerImportMatter ? (
    <ImportMatterDialog onAnswer={file.answerImportMatter} />
  ) : null;
  const pendingFonts = file.fontRemap;
  const fontRemap = pendingFonts ? (
    <FontRemapDialog
      key={pendingFonts.ask.missing.join("\0")}
      ask={pendingFonts.ask}
      onRemap={pendingFonts.resolve}
      onCancel={() => pendingFonts.resolve(null)}
    />
  ) : null;

  if (!project) {
    return (
      <>
        <Gate
          notice={notice}
          ready={file.ready}
          settings={gateSettings}
          onOpen={() => {
            void file.openNovelFile();
          }}
          onOpenRecent={(path) => {
            void file.openRecentBook(path);
          }}
          onCreate={() => {
            void file.createBook();
          }}
          onImport={() => {
            void file.importScrivener();
          }}
        />
        {importMatter}
      </>
    );
  }

  return (
    <>
      <div className="desk-frame" inert={file.checking !== null}>
      <Desk
      project={project}
      history={file.history}
      binderOpen={binderOpen}
      onBinderOpen={setBinderOpen}
      pendingTrash={pendingTrash}
      onAskTrash={(id) => askTrash(id)}
      onPendingTrash={setPendingTrash}
      dialog={dialog}
      onDialog={setDialog}
      filePath={file.filePath}
      notice={notice}
      saveState={file.saveState}
      saveError={file.saveError}
      snapshotMinutes={snapshotMinutes}
      onSnapshotMinutes={setSnapshotMinutes}
      onProject={(update) => file.setProject((current) => (current ? update(current) : current))}
      onTakeSnapshot={() => file.recordSnapshot("manual")}
      onRestoreBook={file.restoreSnapshotBook}
      onRestoreScene={file.restoreSnapshotScene}
      onDeleteSnapshot={file.removeSnapshot}
    />
      </div>
      {file.checking ? <CheckingDialog reason={file.checking} /> : null}
      {importMatter}
      {fontRemap}
    </>
  );
}

const checkingMessages: Record<Checking, string> = {
  waking: "Checking this is the latest copy of the book. It will open for editing in a moment.",
  cloud: "iCloud has a newer version of this book. It will open for editing once that has downloaded.",
};

function CheckingDialog({ reason }: { reason: Checking }) {
  return (
    <div className="dialog-backdrop">
      <div className="dialog" role="alertdialog" aria-modal="true" aria-label="Checking the book">
        <p>{checkingMessages[reason]}</p>
      </div>
    </div>
  );
}

function ImportMatterDialog({ onAnswer }: { onAnswer: (keep: boolean | null) => void }) {
  const [keep, setKeep] = useState(true);
  return (
    <div className="dialog-backdrop">
      <div className="dialog" role="dialog" aria-modal="true" aria-label="Import Scrivener">
        <p>The Title page and the other starter pages stay beside the imported ones. Choose which pages compile in Contents.</p>
        <label className="preference">
          <input
            type="checkbox"
            checked={keep}
            onChange={(event) => setKeep(event.currentTarget.checked)}
          />
          Create Manuscriptic front and back matter
        </label>
        <div className="dialog-actions">
          <button type="button" onClick={() => onAnswer(keep)}>
            Import
          </button>
          <button type="button" onClick={() => onAnswer(null)}>Cancel</button>
        </div>
      </div>
    </div>
  );
}
