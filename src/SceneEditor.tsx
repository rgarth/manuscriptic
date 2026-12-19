import { TextSelection } from "@tiptap/pm/state";
import { useEditor, EditorContent, type Editor } from "@tiptap/react";
import { applyParagraphAlign, documentExtensions, shownParagraphAlign } from "./editorExtensions";
import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type CSSProperties } from "react";
import { clearFindHighlights, paintFindHighlights, type FindEditorState } from "./findView.ts";
import { getEditorPrefs, indentEm, paragraphGap, spacingLine, subscribeEditorPrefs } from "./editorPrefs";
import { scrollTopForCaret } from "./typewriter";
import {
  alignments,
  displayPixels,
  fontName,
  fontSizePoints,
  fontSizeText,
  pointScale,
  pointSize,
  type Alignment,
  type PageLayout,
} from "./pageLayout";
import { displayFontFamily } from "./bookFonts.ts";
import { registerCommands } from "./commands";
import Hint from "./Hint.tsx";
import { formatCommands, formatCommandsIn } from "./formatCommands";
import Icon, { type IconName } from "./icons";
import { includesWord } from "./dictionary.ts";
import { parseEditorDoc, splitDocAt, type EditorDoc } from "./model/editorDoc";
import { marksInside } from "./find";
import { dictionarySpellcheckKey, isMisspelled, projectDictionary, suggestionCase, wordFromPoint } from "./spellcheck";
import { reportFailure } from "./failures";
import { spellingSuggestions } from "./storage";
import { FontChoice, useAvailableFonts } from "./FontChoice.tsx";
import ContextMenu, { type ContextMenuItem } from "./ContextMenu.tsx";
import { smartenIn, smartPunctuation } from "./smartQuotes.ts";

type SceneEditorProps = {
  title: string;
  content: EditorDoc;
  dictionary: string[];
  layout: PageLayout;
  onTitle: (title: string) => void;
  onContent: (content: EditorDoc) => void;
  onAddWord: (word: string) => void;
  onRemoveWord: (word: string) => void;
  onSplit: (blockIndex: number) => void;
  hint?: string | null;
  manuscript?: boolean;
  find: FindEditorState;
};

type SpellWord = {
  word: string;
  from: number;
  to: number;
  suggestions: string[];
};

// What a right-click found: the word under the pointer, if any, and the block
// the scene would split before, if it can split there.
type MenuTarget = {
  x: number;
  y: number;
  spell: SpellWord | null;
  splitIndex: number | null;
};

const extensions = [...documentExtensions, projectDictionary, smartPunctuation];

export default function SceneEditor({
  title,
  content,
  dictionary,
  layout,
  onTitle,
  onContent,
  onAddWord,
  onRemoveWord,
  onSplit,
  hint = null,
  manuscript = false,
  find,
}: SceneEditorProps) {
  const [menu, setMenu] = useState<MenuTarget | null>(null);
  const published = useRef<EditorDoc | null>(null);
  const editor = useEditor({
    extensions,
    content,
    immediatelyRender: false,
    editorProps: {
      attributes: {
        spellcheck: "true",
        "aria-label": "Scene text",
      },
      handleDOMEvents: {
        contextmenu(view, event) {
          const found = wordFromPoint(view, event.clientX, event.clientY);
          const at = view.posAtCoords({ left: event.clientX, top: event.clientY });
          const splitIndex = at ? splitIndexAt(published.current, view.state.doc.resolve(at.pos).index(0)) : null;
          if (!found && splitIndex === null) {
            return false;
          }
          event.preventDefault();
          setMenu({
            x: event.clientX,
            y: event.clientY,
            spell: found ? { ...found, suggestions: [] } : null,
            splitIndex,
          });
          if (found && isMisspelled(view, found.from, found.to)) {
            void spellingSuggestions(found.word)
              .then((suggestions) => {
                setMenu((current) => {
                  if (!current?.spell || current.spell.from !== found.from || current.spell.to !== found.to) {
                    return current;
                  }
                  return { ...current, spell: { ...current.spell, suggestions } };
                });
              })
              .catch((error: unknown) => {
                reportFailure(error, "Spelling suggestions could not be loaded.");
              });
          }
          return true;
        },
      },
    },
    onUpdate: ({ editor: current }) => {
      clearFindHighlights();
      const parsed = parseEditorDoc(current.getJSON());
      if (!parsed) {
        reportFailure("This scene could not be recorded.", "This scene could not be recorded.");
        return;
      }
      published.current = parsed;
      onContent(parsed);
    },
  });
  useLayoutEffect(() => {
    if (!editor || editor.isDestroyed || content === published.current) {
      return;
    }
    published.current = content;
    const current = parseEditorDoc(editor.getJSON());
    if (current && JSON.stringify(current) === JSON.stringify(content)) {
      return;
    }
    editor.commands.setContent(content, { emitUpdate: false });
  }, [editor, content]);
  useLayoutEffect(() => {
    if (!editor || editor.isDestroyed) {
      return;
    }
    paintFindHighlights(editor.view, find.hits, find.from, find.to);
    return () => clearFindHighlights();
  }, [editor, find.from, find.to, find.hits]);
  const revealed = useRef(0);
  useLayoutEffect(() => {
    if (!editor || editor.isDestroyed || find.reveal === 0 || find.reveal === revealed.current) {
      return;
    }
    revealed.current = find.reveal;
    if (find.from === null || find.to === null || find.from >= find.to || find.to > editor.state.doc.content.size) {
      return;
    }
    const inFindBar =
      document.activeElement instanceof HTMLElement && document.activeElement.closest(".find-bar") !== null;
    if (inFindBar) {
      scrollMatchIntoView(editor, find.from);
      return;
    }
    editor.view.dispatch(
      editor.state.tr.setSelection(TextSelection.create(editor.state.doc, find.from, find.to)).scrollIntoView(),
    );
  }, [editor, find.reveal, find.from, find.to]);
  const zoom = useSyncExternalStore(subscribeEditorPrefs, readZoom, readZoom);
  const typewriter = useSyncExternalStore(subscribeEditorPrefs, readTypewriter, readTypewriter);
  const indent = useSyncExternalStore(subscribeEditorPrefs, readIndent, readIndent);
  const spacing = useSyncExternalStore(subscribeEditorPrefs, readSpacing, readSpacing);
  const shape = manuscript ? indent : "none";
  const pageStyle = {
    "--editor-font": displayFontFamily(layout.font),
    "--editor-size": String(displayPixels(layout.points, zoom)),
    "--editor-pt": String(pointScale(zoom)),
    "--editor-align": layout.align,
    "--editor-indent": indentEm(shape),
    "--editor-spacing": spacingLine(spacing),
    "--editor-gap": paragraphGap(shape),
  } as CSSProperties;
  useEffect(() => {
    if (!editor) {
      return;
    }
    editor.view.dispatch(editor.state.tr.setMeta(dictionarySpellcheckKey, dictionary));
  }, [editor, dictionary]);

  useEffect(() => {
    if (!editor || !typewriter) {
      return;
    }
    let frame = 0;
    const center = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => centerCaret(editor));
    };
    editor.on("selectionUpdate", center);
    editor.on("focus", center);
    center();
    return () => {
      cancelAnimationFrame(frame);
      editor.off("selectionUpdate", center);
      editor.off("focus", center);
    };
  }, [editor, typewriter]);

  const paragraphAlign = useParagraphAlign(editor, layout.align);
  useEffect(() => {
    if (!editor) {
      return;
    }
    return registerCommands({
      format: (command) => {
        formatCommands[command].apply(editor.chain().focus());
      },
      undo: () => {
        editor.chain().focus().undo().run();
      },
      redo: () => {
        editor.chain().focus().redo().run();
      },
      smartenPunctuation: () => {
        const { empty, from, to } = editor.state.selection;
        const tr = smartenIn(editor.state, empty ? 0 : from, empty ? editor.state.doc.content.size : to);
        if (tr) {
          editor.view.dispatch(tr);
        }
        editor.commands.focus();
      },
      align: paragraphAlign,
      applyAlign: (align) => {
        applyParagraphAlign(editor, align, layout.align);
      },
    });
  }, [editor, paragraphAlign, layout.align]);

  return (
    <div className={typewriter ? "page typewriter" : "page"} style={pageStyle}>
      <div className="page-head">
        <input
          className="scene-title"
          aria-label="Scene title"
          value={title}
          onChange={(event) => onTitle(event.currentTarget.value)}
        />
        {hint ? <p className="page-hint">{hint}</p> : null}
        <div className="marks">
          <CharacterFace editor={editor} layout={layout} />
          <span className="mark-gap" />
          {alignments.map((item) => (
            <Hint key={item.id} label={item.label}>
              <button
                type="button"
                className="mark"
                aria-label={item.label}
                aria-pressed={paragraphAlign === item.id}
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => {
                  if (editor) {
                    applyParagraphAlign(editor, item.id, layout.align);
                  }
                }}
              >
                <Icon name={alignmentIcon(item.id)} />
              </button>
            </Hint>
          ))}
          <span className="mark-gap" />
          {formatMarks(editor, "character")}
          <span className="mark-gap" />
          {formatMarks(editor, "list")}
        </div>
      </div>
      <div className="editor-scroll">
        <EditorContent className="editor-surface" editor={editor} />
      </div>
      {menu ? (
        <ContextMenu
          x={menu.x}
          y={menu.y}
          items={menuItems(menu, {
            known: (word) => includesWord(dictionary, word),
            replace: (spell, suggestion) => replaceWord(editor, spell.from, spell.to, spell.word, suggestion),
            addWord: onAddWord,
            removeWord: onRemoveWord,
            split: onSplit,
          })}
          onClose={() => setMenu(null)}
        />
      ) : null}
    </div>
  );
}

function readZoom(): number {
  return getEditorPrefs().zoom;
}

function readTypewriter(): boolean {
  return getEditorPrefs().typewriter;
}

function readIndent() {
  return getEditorPrefs().indent;
}

function readSpacing() {
  return getEditorPrefs().spacing;
}

function scrollMatchIntoView(editor: Editor, pos: number) {
  const scroll = editor.view.dom.closest(".editor-scroll");
  if (!(scroll instanceof HTMLElement)) {
    return;
  }
  let coords: { top: number; bottom: number };
  try {
    coords = editor.view.coordsAtPos(pos);
  } catch {
    return;
  }
  const box = scroll.getBoundingClientRect();
  if (coords.top >= box.top + 24 && coords.bottom <= box.bottom - 24) {
    return;
  }
  scroll.scrollTop = scrollTopForCaret(scroll.scrollTop, (coords.top + coords.bottom) / 2, box.top, box.height);
}

function centerCaret(editor: Editor) {
  if (editor.isDestroyed || !editor.view.hasFocus()) {
    return;
  }
  const scroll = editor.view.dom.closest(".editor-scroll");
  if (!(scroll instanceof HTMLElement)) {
    return;
  }
  let coords: { top: number; bottom: number };
  try {
    coords = editor.view.coordsAtPos(editor.state.selection.head);
  } catch {
    return;
  }
  const box = scroll.getBoundingClientRect();
  const next = scrollTopForCaret(scroll.scrollTop, (coords.top + coords.bottom) / 2, box.top, box.height);
  if (Math.abs(next - scroll.scrollTop) < 1) {
    return;
  }
  scroll.scrollTop = next;
}

function replaceWord(editor: Editor | null, from: number, to: number, word: string, suggestion: string) {
  if (!editor || editor.isDestroyed || to > editor.state.doc.content.size || from >= to) {
    return;
  }
  if (editor.state.doc.textBetween(from, to) !== word) {
    return;
  }
  const text = suggestionCase(suggestion, word);
  editor.view.dispatch(
    editor.state.tr.replaceWith(from, to, editor.schema.text(text, marksInside(editor.state.doc, from))),
  );
}

// The top-level block a right-click at `pos` falls in, when splitting the
// scene before it would leave text on both sides.
function splitIndexAt(content: EditorDoc | null, index: number): number | null {
  return content && splitDocAt(content, index) ? index : null;
}

function menuItems(
  target: MenuTarget,
  act: {
    known: (word: string) => boolean;
    replace: (spell: SpellWord, suggestion: string) => void;
    addWord: (word: string) => void;
    removeWord: (word: string) => void;
    split: (blockIndex: number) => void;
  },
): ContextMenuItem[] {
  const items: ContextMenuItem[] = [];
  const { spell, splitIndex } = target;
  if (spell) {
    const suggestions = [...new Set(spell.suggestions.map((suggestion) => suggestionCase(suggestion, spell.word)))];
    for (const suggestion of suggestions) {
      items.push({ key: `suggest:${suggestion}`, label: suggestion, onSelect: () => act.replace(spell, suggestion) });
    }
    const known = act.known(spell.word);
    items.push({
      key: "dictionary",
      label: known ? `Remove “${spell.word}” from this project` : `Add “${spell.word}” to this project`,
      onSelect: () => (known ? act.removeWord(spell.word) : act.addWord(spell.word)),
      separated: items.length > 0,
    });
  }
  if (splitIndex !== null) {
    items.push({ key: "split", label: "Split scene here", onSelect: () => act.split(splitIndex), separated: items.length > 0 });
  }
  return items;
}

function CharacterFace({ editor, layout }: { editor: Editor | null; layout: PageLayout }) {
  const range = useRef<{ from: number; to: number } | null>(null);
  const fonts = useAvailableFonts();
  const face = useCharacterFace(editor);
  const font = face.font ?? layout.font;
  const points = face.points ?? layout.points;
  function remember() {
    if (!editor) {
      return;
    }
    range.current = { from: editor.state.selection.from, to: editor.state.selection.to };
  }
  function chain() {
    if (!editor) {
      return null;
    }
    const saved = range.current;
    const next = editor.chain().focus();
    return saved ? next.setTextSelection(saved) : next;
  }
  return (
    <span className="character-face" onMouseDownCapture={remember}>
      <Hint label="Typeface">
        <FontChoice
          className="font-choice"
          ariaLabel="Typeface"
          fonts={fonts}
          value={font}
          onChange={(next) => {
            const commands = chain();
            if (!commands) {
              return;
            }
            const name = fontName(next);
            if (name === layout.font) {
              commands.unsetFontFamily().run();
              return;
            }
            commands.setFontFamily(name).run();
          }}
        />
      </Hint>
      <Hint label="Point size">
        <input
          className="size-choice"
          aria-label="Point size"
          type="number"
          min={8}
          max={72}
          value={points}
          onChange={(event) => {
            const commands = chain();
            if (!commands) {
              return;
            }
            const size = pointSize(event.currentTarget.value);
            if (size === layout.points) {
              commands.unsetFontSize().run();
              return;
            }
            commands.setFontSize(fontSizeText(size)).run();
          }}
        />
      </Hint>
      <span className="size-unit">pt</span>
    </span>
  );
}

function useParagraphAlign(editor: Editor | null, inherited: Alignment): Alignment {
  const [align, setAlign] = useState(inherited);
  useEffect(() => {
    if (!editor) {
      setAlign(inherited);
      return;
    }
    const read = () => {
      const next = shownParagraphAlign(editor, inherited);
      setAlign((current) => (current === next ? current : next));
    };
    read();
    editor.on("transaction", read);
    return () => {
      editor.off("transaction", read);
    };
  }, [editor, inherited]);
  return align;
}

function useCharacterFace(editor: Editor | null): { font: string | null; points: number | null } {
  const [face, setFace] = useState<{ font: string | null; points: number | null }>({ font: null, points: null });
  useEffect(() => {
    if (!editor) {
      return;
    }
    const read = () => {
      const attrs = editor.getAttributes("textStyle");
      const font = typeof attrs.fontFamily === "string" ? attrs.fontFamily : null;
      const size = fontSizePoints(typeof attrs.fontSize === "string" ? attrs.fontSize : null);
      setFace((current) => (current.font === font && current.points === size ? current : { font, points: size }));
    };
    read();
    editor.on("transaction", read);
    return () => {
      editor.off("transaction", read);
    };
  }, [editor]);
  return face;
}

function formatMarks(editor: Editor | null, group: "character" | "list") {
  return formatCommandsIn(group).map(([command, spec]) => (
    <Hint key={command} label={spec.label}>
      <button
        type="button"
        className="mark"
        aria-label={spec.label}
        aria-pressed={spec.active ? (editor?.isActive(spec.active) ?? false) : undefined}
        onMouseDown={(event) => event.preventDefault()}
        onClick={() => {
          if (editor) {
            formatCommands[command].apply(editor.chain().focus());
          }
        }}
      >
        <Icon name={spec.icon} />
      </button>
    </Hint>
  ));
}

function alignmentIcon(id: Alignment): IconName {
  switch (id) {
    case "left":
      return "alignLeft";
    case "center":
      return "alignCenter";
    case "right":
      return "alignRight";
    case "justify":
      return "alignJustify";
    default: {
      const unexpected: never = id;
      return unexpected;
    }
  }
}
