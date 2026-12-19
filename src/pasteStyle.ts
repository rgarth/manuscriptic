import { Extension } from "@tiptap/core";
import { Fragment, Slice, type Mark, type Node } from "@tiptap/pm/model";
import { Plugin, PluginKey } from "@tiptap/pm/state";

// Web pages name their own fonts and sizes, often web fonts nobody has
// installed. Kept, they become per-character fonts in the book, which then asks
// to remap them on the next open, so a paste from another app takes the book's
// type. A copy made inside the editor carries ProseMirror's slice marker and
// keeps its own.
export const outsidePaste = Extension.create({
  name: "outsidePaste",
  addProseMirrorPlugins() {
    let outside = false;
    return [
      new Plugin({
        key: new PluginKey("outside-paste"),
        props: {
          transformPastedHTML(html) {
            outside = !html.includes("data-pm-slice");
            return html;
          },
          transformPasted(slice) {
            const strip = outside;
            outside = false;
            return strip ? withoutTypeface(slice) : slice;
          },
        },
      }),
    ];
  },
});

export function withoutTypeface(slice: Slice): Slice {
  return new Slice(plainFragment(slice.content), slice.openStart, slice.openEnd);
}

function plainFragment(fragment: Fragment): Fragment {
  const nodes: Node[] = [];
  fragment.forEach((node) => {
    nodes.push(node.isText ? node.mark(node.marks.flatMap(plainMark)) : node.copy(plainFragment(node.content)));
  });
  return Fragment.fromArray(nodes);
}

function plainMark(mark: Mark): Mark[] {
  if (mark.type.name !== "textStyle") {
    return [mark];
  }
  const attrs = { ...mark.attrs, fontFamily: null, fontSize: null };
  return Object.values(attrs).some((value) => value !== null) ? [mark.type.create(attrs)] : [];
}
