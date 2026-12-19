import { MenuItem, PredefinedMenuItem } from "@tauri-apps/api/menu";
import { commands } from "./commands";
import { onChange } from "./menuSync";
import { sendMenuCommand } from "./menuCommand";

function commandItem(
  id: string,
  text: string,
  name: "new-scene" | "new-section" | "trash" | "find" | "find-next" | "find-previous" | "replace" | "smarten-punctuation",
  accelerator?: string,
) {
  return MenuItem.new({
    id,
    text,
    accelerator,
    enabled: false,
    action: () => {
      sendMenuCommand({ name });
    },
  });
}

export async function editCommandItems(): Promise<{ items: Array<MenuItem | PredefinedMenuItem>; sync: () => void }> {
  const scene = await commandItem("edit-new-scene", "New Scene", "new-scene");
  const section = await commandItem("edit-new-section", "New Section", "new-section");
  const trash = await commandItem("edit-trash", "Move to Trash", "trash");
  const find = await commandItem("edit-find", "Find…", "find", "CmdOrCtrl+F");
  const findNext = await commandItem("edit-find-next", "Find Next", "find-next", "CmdOrCtrl+G");
  const findPrevious = await commandItem("edit-find-previous", "Find Previous", "find-previous", "CmdOrCtrl+Shift+G");
  const replace = await commandItem("edit-replace", "Replace…", "replace", "CmdOrCtrl+Alt+F");
  const smarten = await commandItem("edit-smarten-punctuation", "Smarten Punctuation", "smarten-punctuation");

  const sync = onChange(
    () => {
      const current = commands();
      return [
        current.newScene !== null,
        current.leafLabel,
        current.removal !== null,
        current.removal?.label ?? "Move to Trash",
        current.find !== null,
        current.smartenPunctuation !== null,
      ] as const;
    },
    ([open, leafLabel, removable, removalLabel, searching, smartens]) => {
      void scene.setEnabled(open);
      void scene.setText(leafLabel);
      void section.setEnabled(open);
      void trash.setEnabled(removable);
      void trash.setText(removalLabel);
      void find.setEnabled(searching);
      void findNext.setEnabled(searching);
      void findPrevious.setEnabled(searching);
      void replace.setEnabled(searching);
      void smarten.setEnabled(smartens);
    },
  );


  const separator = await PredefinedMenuItem.new({ item: "Separator" });
  const quotesSeparator = await PredefinedMenuItem.new({ item: "Separator" });
  return {
    items: [scene, section, trash, separator, find, findNext, findPrevious, replace, quotesSeparator, smarten],
    sync,
  };
}
