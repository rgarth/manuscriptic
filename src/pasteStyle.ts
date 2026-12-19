import { Extension } from "@tiptap/core";
import { Plugin, PluginKey } from "@tiptap/pm/state";

// A copy made inside the editor carries ProseMirror's slice marker; anything
// else came from another app or a web page.
export function pastedFromOutside(html: string): boolean {
  return !html.includes("data-pm-slice");
}

// Web pages name their own fonts and sizes (often web fonts nobody has
// installed). Kept, they become per-character fonts in the book, which then
// asks to remap them on the next open. A paste from outside takes the book's type.
export function withoutOutsideType(html: string): string {
  return html
    .replace(/\sstyle\s*=\s*(["'])(.*?)\1/gis, (_whole, quote: string, style: string) => {
      const kept = styleRules(style.replace(/&quot;/g, '"')).filter((rule) => !/^font(-family|-size)?\s*:/i.test(rule));
      if (kept.length === 0) {
        return "";
      }
      const text = kept.join("; ");
      return ` style=${quote}${quote === '"' ? text.replace(/"/g, "&quot;") : text}${quote}`;
    })
    .replace(/<\/?font\b[^>]*>/gi, "");
}

// Splits on semicolons that are not inside a quoted value.
function styleRules(style: string): string[] {
  const rules: string[] = [];
  let current = "";
  let quote: string | null = null;
  for (const character of style) {
    if (quote) {
      if (character === quote) {
        quote = null;
      }
    } else if (character === '"' || character === "'") {
      quote = character;
    } else if (character === ";") {
      rules.push(current.trim());
      current = "";
      continue;
    }
    current += character;
  }
  rules.push(current.trim());
  return rules.filter((rule) => rule.length > 0);
}

export const outsidePaste = Extension.create({
  name: "outsidePaste",
  addProseMirrorPlugins() {
    return [
      new Plugin({
        key: new PluginKey("outside-paste"),
        props: {
          transformPastedHTML(html) {
            return pastedFromOutside(html) ? withoutOutsideType(html) : html;
          },
        },
      }),
    ];
  },
});
