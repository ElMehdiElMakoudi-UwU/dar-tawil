/**
 * A ticket as ESC/POS bytes, for a 58 mm roll printer written to straight
 * over its (Bluetooth) COM port: the paper stops right after the last line,
 * whatever the ticket's length, which no Windows page size can do.
 */

export type Row =
  | { k: "brand"; text: string }
  | { k: "center"; text: string; bold?: boolean; cls?: string }
  | { k: "text"; text: string; bold?: boolean; cls?: string }
  | { k: "row"; left: string; right: string; bold?: boolean; total?: boolean; cls?: string; rightCls?: string }
  | { k: "hr" };

const COLS = 32; // font A on 48 mm printable: 384 dots / 12
const ESC = 0x1b;

/** Windows-1252, the printer's code page 16: Latin-1 as is, the rest by hand or '?'. */
const EXTRA: Record<string, number> = { "’": 0x92, "‘": 0x91, "“": 0x93, "”": 0x94, "–": 0x2d, "—": 0x2d, "−": 0x2d, "€": 0x80, "…": 0x85 };
function encode(s: string): number[] {
  return [...s.normalize("NFC").replace(/[\u00a0\u202f\u2009]/g, " ")].map((c) => {
    const n = c.charCodeAt(0);
    return n < 0x80 || (n >= 0xa0 && n <= 0xff) ? n : (EXTRA[c] ?? 0x3f);
  });
}

/** Breaks text into lines of at most `width`, at spaces where it can. */
export function wrap(text: string, width = COLS): string[] {
  const out: string[] = [];
  let line = "";
  for (const word of text.split(/\s+/).filter(Boolean)) {
    for (let w = word; w; ) {
      const room = line ? width - line.length - 1 : width;
      if (w.length <= room) {
        line = line ? `${line} ${w}` : w;
        w = "";
      } else if (line) {
        out.push(line);
        line = "";
      } else {
        out.push(w.slice(0, width));
        w = w.slice(width);
      }
    }
  }
  if (line || !out.length) out.push(line);
  return out;
}

/** Left text and right amount on one line, the amount pushed to the edge; on two if they do not fit. */
export function columns(left: string, right: string, width = COLS): string[] {
  const lines = wrap(left, width);
  const last = lines[lines.length - 1];
  if (last.length + 1 + right.length <= width) lines[lines.length - 1] = last + " ".repeat(width - last.length - right.length) + right;
  else lines.push(right.padStart(width));
  return lines;
}

export function escpos(rows: Row[]): Uint8Array<ArrayBuffer> {
  const b: number[] = [ESC, 0x40, ESC, 0x74, 16]; // reset, code page WPC1252
  const align = (n: 0 | 1) => b.push(ESC, 0x61, n);
  const bold = (on: boolean) => b.push(ESC, 0x45, on ? 1 : 0);
  // ESC ! rather than GS !: the RPP200 printed a stray glyph for GS !. Bit 0x08 bold, 0x10 double height, 0x20 double width.
  const size = (n: number) => b.push(ESC, 0x21, n);
  const line = (s: string) => b.push(...encode(s), 0x0a);
  for (const r of rows) {
    if (r.k === "hr") line("-".repeat(COLS));
    else if (r.k === "brand") {
      align(1); size(0x30); // double width and height: 16 columns
      wrap(r.text, COLS / 2).forEach(line);
      size(0); align(0);
    } else if (r.k === "center") {
      align(1); bold(!!r.bold);
      wrap(r.text).forEach(line);
      bold(false); align(0);
    } else if (r.k === "text") {
      bold(!!r.bold);
      wrap(r.text).forEach(line);
      bold(false);
    } else {
      bold(!!(r.bold || r.total));
      if (r.total) size(0x18); // bold, double height only, so it keeps 32 columns
      columns(r.left, r.right).forEach(line);
      size(0); bold(false);
    }
  }
  b.push(ESC, 0x64, 4); // feed the last line past the tear bar (~15 mm)
  return Uint8Array.from(b);
}
