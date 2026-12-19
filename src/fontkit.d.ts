declare module "fontkit" {
  export function create(buffer: Uint8Array | ArrayBuffer, postscriptName?: string): FontkitFont;

  export type FontkitPath = {
    commands: { command: string; args: number[] }[];
    bbox: { minX: number; minY: number; maxX: number; maxY: number };
  };

  export type FontkitGlyph = {
    id: number;
    codePoints: number[];
    advanceWidth: number;
    path: FontkitPath;
  };

  export type FontkitFont = {
    fonts?: FontkitFont[];
    getFont?(name: string): FontkitFont | null;
    postscriptName: string;
    unitsPerEm: number;
    ascent: number;
    descent: number;
    capHeight?: number;
    italicAngle?: number;
    variationAxes?: Record<string, { min: number; default: number; max: number }>;
    bbox: { minX: number; minY: number; maxX: number; maxY: number };
    hasGlyphForCodePoint(codePoint: number): boolean;
    glyphForCodePoint(codePoint: number): FontkitGlyph;
    getGlyph(id: number): FontkitGlyph;
    layout(text: string): {
      glyphs: FontkitGlyph[];
      positions: { xAdvance: number; xOffset: number; yOffset: number }[];
    };
    createSubset(): {
      includeGlyph(glyph: number): number;
      encode(): Uint8Array;
    };
  };
}
