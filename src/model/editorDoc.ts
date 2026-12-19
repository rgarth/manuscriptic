import { alignmentOrNull, fontName, fontSizePoints, fontSizeText, type Alignment } from "../pageLayout.ts";

export type Mark =
  | { type: "bold" }
  | { type: "italic" }
  | { type: "underline" }
  | { type: "strike" }
  | { type: "superscript" }
  | { type: "subscript" }
  | { type: "textStyle"; attrs: { fontFamily?: string; fontSize?: string } };

export type TextRun = {
  type: "text";
  text: string;
  marks?: Mark[];
};

export type HardBreak = {
  type: "hardBreak";
};

export type Inline = TextRun | HardBreak;

export type Paragraph = {
  type: "paragraph";
  attrs?: { align: Alignment };
  content?: Inline[];
};

export type ListItem = {
  type: "listItem";
  content: EditorBlock[];
};

export type BulletList = {
  type: "bulletList";
  content: ListItem[];
};

export type OrderedList = {
  type: "orderedList";
  attrs?: { start: number };
  content: ListItem[];
};

export type EditorBlock = Paragraph | BulletList | OrderedList;

export type EditorDoc = {
  type: "doc";
  content: EditorBlock[];
};

export function emptyDoc(): EditorDoc {
  return { type: "doc", content: [{ type: "paragraph" }] };
}

const wordCounts = new WeakMap<EditorDoc, number>();

export function wordCount(doc: EditorDoc): number {
  const counted = wordCounts.get(doc);
  if (counted !== undefined) {
    return counted;
  }
  const text = docText(doc).trim();
  const count = text ? text.split(/\s+/).length : 0;
  wordCounts.set(doc, count);
  return count;
}

// Splits a scene before its top-level block at `index`. Blank paragraphs left
// at the cut are dropped, and a split that would leave either side without
// any text is refused.
export function splitDocAt(doc: EditorDoc, index: number): { before: EditorDoc; after: EditorDoc } | null {
  const head = doc.content.slice(0, index);
  const tail = doc.content.slice(index);
  while (head.length > 0 && blankBlock(head[head.length - 1])) {
    head.pop();
  }
  while (tail.length > 0 && blankBlock(tail[0])) {
    tail.shift();
  }
  const before: EditorDoc = { type: "doc", content: head };
  const after: EditorDoc = { type: "doc", content: tail };
  if (!docText(before).trim() || !docText(after).trim()) {
    return null;
  }
  return { before, after };
}

function blankBlock(block: EditorBlock | undefined): boolean {
  return block?.type === "paragraph" && !docText({ type: "doc", content: [block] }).trim();
}

export function parseEditorDoc(value: unknown): EditorDoc | null {
  if (!isRecord(value) || value.type !== "doc") {
    return null;
  }
  if (value.content === undefined) {
    return { type: "doc", content: [] };
  }
  if (!Array.isArray(value.content)) {
    return null;
  }
  const content: EditorBlock[] = [];
  for (const block of value.content) {
    const parsed = parseBlock(block);
    if (!parsed) {
      return null;
    }
    content.push(parsed);
  }
  return { type: "doc", content };
}

function docText(doc: EditorDoc): string {
  return doc.content.map((block) => blockText(block)).join("\n");
}

function blockText(block: EditorBlock): string {
  switch (block.type) {
    case "paragraph":
      return (block.content ?? []).map((inline) => inlineText(inline)).join("");
    case "bulletList":
    case "orderedList":
      return block.content
        .map((item) => item.content.map((child) => blockText(child)).join("\n"))
        .join("\n");
    default: {
      const unexpected: never = block;
      return unexpected;
    }
  }
}

function inlineText(inline: Inline): string {
  switch (inline.type) {
    case "text":
      return inline.text;
    case "hardBreak":
      return "\n";
    default: {
      const unexpected: never = inline;
      return unexpected;
    }
  }
}

function parseBlock(value: unknown): EditorBlock | null {
  if (!isRecord(value)) {
    return null;
  }
  switch (value.type) {
    case "paragraph":
      return parseParagraph(value);
    case "bulletList":
    case "orderedList":
      return parseItemList(value);
    default:
      return null;
  }
}

function parseItemList(value: Record<string, unknown>): BulletList | OrderedList | null {
  if ((value.type !== "bulletList" && value.type !== "orderedList") || !Array.isArray(value.content)) {
    return null;
  }
  const content: ListItem[] = [];
  for (const child of value.content) {
    const item = parseListItem(child);
    if (!item) {
      return null;
    }
    content.push(item);
  }
  if (value.type === "bulletList") {
    return { type: "bulletList", content };
  }
  const start = listStart(value.attrs);
  return start === undefined
    ? { type: "orderedList", content }
    : { type: "orderedList", attrs: { start }, content };
}

function listStart(attrs: unknown): number | undefined {
  if (!isRecord(attrs) || attrs.start === undefined || attrs.start === 1) {
    return undefined;
  }
  const start = typeof attrs.start === "number" ? attrs.start : Number.NaN;
  if (!Number.isInteger(start) || start < 1) {
    return undefined;
  }
  return start;
}

function parseListItem(value: unknown): ListItem | null {
  if (!isRecord(value) || value.type !== "listItem" || !Array.isArray(value.content)) {
    return null;
  }
  const content: EditorBlock[] = [];
  for (const child of value.content) {
    const block = parseBlock(child);
    if (!block) {
      return null;
    }
    content.push(block);
  }
  return { type: "listItem", content };
}

function parseParagraph(value: unknown): Paragraph | null {
  if (!isRecord(value) || value.type !== "paragraph") {
    return null;
  }
  const align = isRecord(value.attrs) ? alignmentOrNull(value.attrs.align) : null;
  const attrs = align ? { align } : undefined;
  if (value.content === undefined) {
    return attrs ? { type: "paragraph", attrs } : { type: "paragraph" };
  }
  if (!Array.isArray(value.content)) {
    return null;
  }
  const content: Inline[] = [];
  for (const child of value.content) {
    const inline = parseInline(child);
    if (!inline) {
      return null;
    }
    content.push(inline);
  }
  return attrs ? { type: "paragraph", attrs, content } : { type: "paragraph", content };
}

function parseInline(value: unknown): Inline | null {
  if (!isRecord(value)) {
    return null;
  }
  switch (value.type) {
    case "text":
      return parseTextRun(value);
    case "hardBreak":
      return { type: "hardBreak" };
    default:
      return null;
  }
}

function parseTextRun(value: unknown): TextRun | null {
  if (!isRecord(value) || value.type !== "text" || typeof value.text !== "string") {
    return null;
  }
  const marks = parseMarks(value.marks);
  if (!marks) {
    return null;
  }
  if (marks.length === 0) {
    return { type: "text", text: value.text };
  }
  return { type: "text", text: value.text, marks };
}

function parseMarks(value: unknown): Mark[] | null {
  if (value === undefined) {
    return [];
  }
  if (!Array.isArray(value)) {
    return null;
  }
  const marks: Mark[] = [];
  for (const mark of value) {
    if (!isRecord(mark)) {
      return null;
    }
    switch (mark.type) {
      case "bold":
      case "italic":
      case "underline":
      case "strike":
      case "superscript":
      case "subscript":
        marks.push({ type: mark.type });
        break;
      case "textStyle":
        {
          const face = textStyleMark(mark.attrs);
          if (face) {
            marks.push(face);
          }
        }
        break;
      default:
        return null;
    }
  }
  return marks;
}

function textStyleMark(value: unknown): Mark | null {
  if (!isRecord(value)) {
    return null;
  }
  const raw = typeof value.fontFamily === "string" ? value.fontFamily.trim() : "";
  const fontFamily = raw && !raw.includes("[") && !raw.includes("]") ? fontName(raw) : "";
  const points = typeof value.fontSize === "string" ? fontSizePoints(value.fontSize) : null;
  if (!fontFamily && !points) {
    return null;
  }
  return {
    type: "textStyle",
    attrs: {
      ...(fontFamily ? { fontFamily } : {}),
      ...(points ? { fontSize: fontSizeText(points) } : {}),
    },
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
