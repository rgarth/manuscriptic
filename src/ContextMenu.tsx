import { createElement, useLayoutEffect, useRef } from "react";

/** A style a menu item can draw its label in, as Bold is drawn bold. */
export type LabelLook = "bold" | "italic" | "underline";

const lookTag = { bold: "b", italic: "i", underline: "u" } as const satisfies Record<LabelLook, string>;

export type ContextMenuItem = {
  key: string;
  label: string;
  onSelect: () => void;
  /** Draw a rule above this item, to set it apart from the ones before. */
  separated?: boolean;
  disabled?: boolean;
  look?: LabelLook;
};

export default function ContextMenu({
  x,
  y,
  items,
  onClose,
}: {
  x: number;
  y: number;
  items: readonly ContextMenuItem[];
  onClose: () => void;
}) {
  const panel = useRef<HTMLDivElement>(null);
  const shape = items.map((item) => item.label).join("\n");
  useLayoutEffect(() => {
    const node = panel.current;
    if (!node) {
      return;
    }
    const rect = node.getBoundingClientRect();
    const margin = 8;
    const left = Math.min(Math.max(margin, x), Math.max(margin, window.innerWidth - rect.width - margin));
    const top = y + rect.height <= window.innerHeight - margin ? y : Math.max(margin, y - rect.height);
    node.style.left = `${left}px`;
    node.style.top = `${top}px`;
  }, [x, y, shape]);
  return (
    <>
      <button type="button" className="menu-dismiss" aria-label="Close menu" onClick={onClose} />
      <div ref={panel} className="context-menu" style={{ left: x, top: y }} role="menu">
        {items.map((item) => (
          <button
            type="button"
            role="menuitem"
            key={item.key}
            className={item.separated ? "menu-split" : undefined}
            disabled={item.disabled}
            onClick={() => {
              onClose();
              item.onSelect();
            }}
          >
            {item.look ? createElement(lookTag[item.look], null, item.label) : item.label}
          </button>
        ))}
      </div>
    </>
  );
}
