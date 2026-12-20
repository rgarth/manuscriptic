import type { Editor } from "@tiptap/react";
import { formatCommands } from "./formatCommands";
import { smartenSelectionIn } from "./smartQuotes.ts";
import { clipboardContents, type ClipboardContents } from "./storage";
import { reportFailure } from "./failures";

/** The editing commands the scene's right-click menu offers, whatever was clicked. */
export type EditCommand = "cut" | "copy" | "paste" | "paste-plain" | "bold" | "italic" | "smarten";

export function runEditCommand(editor: Editor, command: EditCommand) {
  switch (command) {
    case "cut":
    case "copy":
      // The editor's own copy handling does the work, as it does for the keys.
      editor.commands.focus();
      document.execCommand(command);
      return;
    case "paste":
    case "paste-plain":
      void paste(editor, command === "paste-plain");
      return;
    case "bold":
    case "italic":
      formatCommands[command].apply(editor.chain().focus());
      return;
    case "smarten": {
      const tr = smartenSelectionIn(editor.state);
      if (tr) {
        editor.view.dispatch(tr);
      }
      editor.commands.focus();
      return;
    }
  }
}

// Pasting goes through the editor, so smart punctuation and the book's type
// apply just as they do for the keys.
async function paste(editor: Editor, plain: boolean) {
  try {
    const { html, text } = (await clipboardContents()) ?? (await webViewClipboard(plain));
    if (editor.isDestroyed) {
      return;
    }
    editor.commands.focus();
    if (!plain && html) {
      editor.view.pasteHTML(html);
    } else if (text) {
      editor.view.pasteText(text);
    }
  } catch (error: unknown) {
    reportFailure(error, "The clipboard could not be read.");
  }
}

async function webViewClipboard(plain: boolean): Promise<ClipboardContents> {
  if (plain) {
    return { html: null, text: await navigator.clipboard.readText() };
  }
  const items = await navigator.clipboard.read();
  const read = async (type: string) => {
    const item = items.find((entry) => entry.types.includes(type));
    return item ? (await item.getType(type)).text() : null;
  };
  return { html: await read("text/html"), text: await read("text/plain") };
}
