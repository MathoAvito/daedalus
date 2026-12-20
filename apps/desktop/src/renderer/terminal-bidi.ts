import bidiFactory from "bidi-js";
import type { IBufferLine, ITerminalAddon, Terminal } from "@xterm/xterm";

// xterm.js has no bidirectional text support: it lays a row's cells out left
// to right in the order the program wrote them. Hebrew and Arabic come out
// backwards. Its DOM renderer makes it worse in a way that looks almost right:
// an RTL glyph is a hair narrower than a Menlo cell, so every RTL word gets
// its own inline-block span, the browser reverses the letters inside it, and
// the words stay in typing order. Read right to left, a sentence then comes
// out last word first.
//
// The fix here runs after xterm draws. For each row with RTL text it runs the
// Unicode Bidirectional Algorithm on the row's cells and lays the cells out in
// display order, one span per cell so the browser has nothing left to reorder.
// Every row is its own paragraph, the way Terminal.app does it. A row with
// more RTL letters than Latin ones reads right to left as a whole: a Hebrew
// sentence with an English word in it keeps its word order, a prompt mark
// before it moves to its right, and the row ends at the terminal's right
// edge. Counting letters rather than taking the first one keeps a wrapped
// Hebrew line that starts with a file name right to left. Any other row stays
// left to right, with its RTL words reversed in place. The buffer, the
// cursor's logical column, copy and everything the program sees are
// unchanged; only the drawing moves.

const bidi = bidiFactory();

// Hebrew, Arabic, Syriac, Thaana, NKo, Samaritan and their presentation forms.
const RTL = /[\u0590-\u08ff\ufb1d-\ufdff\ufe70-\ufefc]|\ud802[\udc00-\udfff]/;

/** Marks a span this module made, so its own change does not run it again. */
const MARK = "bidi";

const RTL_LETTERS = new RegExp(RTL.source, "g");
const LETTERS = /\p{L}/gu;

/**
 * Which way a row reads: right to left when it has more RTL letters than
 * other letters, left to right when it has fewer, and by its first strong
 * character on a tie.
 */
export function rowDirection(text: string): "ltr" | "rtl" | "auto" {
  const rtl = text.match(RTL_LETTERS)?.length ?? 0;
  const ltr = (text.match(LETTERS)?.length ?? 0) - rtl;
  return rtl > ltr ? "rtl" : rtl < ltr ? "ltr" : "auto";
}

export type VisualOrder = {
  /** Logical cell indices in display order, left to right. */
  order: number[];
  /** Cells drawn with a mirrored character, like `(` in RTL text. */
  mirrored: Map<number, string>;
};

/**
 * The display order of a row's cells, each cell the text xterm draws in it.
 * Undefined when nothing in the row moves.
 */
export function visualCellOrder(
  cells: readonly string[],
  direction: "ltr" | "rtl" | "auto" = rowDirection(cells.join("")),
): VisualOrder | undefined {
  const text = cells.join("");
  if (!RTL.test(text)) return undefined;
  const { levels } = bidi.getEmbeddingLevels(text, direction);
  const cellLevels: number[] = [];
  let offset = 0;
  for (const cell of cells) {
    cellLevels.push(levels[offset] ?? 0);
    offset += cell.length;
  }
  // Rule L2: from the highest level down to the lowest odd one, reverse every
  // run of cells at that level or higher.
  const order = cells.map((_, index) => index);
  const highest = Math.max(...cellLevels);
  for (let level = highest; level >= 1; level--) {
    let start = 0;
    while (start < order.length) {
      if ((cellLevels[order[start] ?? 0] ?? 0) < level) {
        start++;
        continue;
      }
      let end = start;
      while (
        end + 1 < order.length &&
        (cellLevels[order[end + 1] ?? 0] ?? 0) >= level
      )
        end++;
      const run = order.slice(start, end + 1).reverse();
      order.splice(start, run.length, ...run);
      start = end + 1;
    }
  }
  const mirrored = new Map<number, string>();
  cells.forEach((cell, index) => {
    if ((cellLevels[index] ?? 0) % 2 === 0) return;
    const mirror = bidi.getMirroredCharacter(cell);
    if (mirror) mirrored.set(index, mirror);
  });
  return { order, mirrored };
}

type Piece = {
  span: HTMLElement;
  text: string;
  width: number;
  cellsInSpan: number;
};

/**
 * Splits a rendered row into its cells, matching each span's text to the
 * buffer line it was drawn from. Undefined when they do not line up, which
 * leaves the row as xterm drew it.
 */
function rowPieces(row: HTMLElement, line: IBufferLine): Piece[] | undefined {
  const pieces: Piece[] = [];
  let x = 0;
  for (const child of Array.from(row.children)) {
    if (!(child instanceof HTMLElement)) return undefined;
    const text = child.textContent ?? "";
    const first = pieces.length;
    let at = 0;
    while (at < text.length) {
      let cell = line.getCell(x);
      while (cell && cell.getWidth() === 0) cell = line.getCell(++x);
      if (!cell) return undefined;
      x++;
      const chars = cell.getChars() || " ";
      // xterm draws a blank cell as a space, an underlined one as a no-break
      // space, and an invisible cell as a space whatever it holds.
      const size = text.startsWith(chars, at)
        ? chars.length
        : text[at] === " " || text[at] === "\u00a0"
          ? 1
          : 0;
      if (!size) return undefined;
      pieces.push({
        span: child,
        text: text.slice(at, at + size),
        width: cell.getWidth(),
        cellsInSpan: 0,
      });
      at += size;
    }
    for (let index = first; index < pieces.length; index++) {
      const piece = pieces[index];
      if (piece) piece.cellsInSpan = pieces.length - first;
    }
  }
  return pieces;
}

function reorderRow(
  row: HTMLElement,
  line: IBufferLine | undefined,
  columns: number,
): void {
  if (!line) return;
  const first = row.firstElementChild;
  if (first instanceof HTMLElement && first.dataset[MARK] !== undefined) return;
  if (!RTL.test(row.textContent ?? "")) return;
  const pieces = rowPieces(row, line);
  if (!pieces) return;
  const direction = rowDirection(pieces.map((piece) => piece.text).join(""));
  // xterm draws a row only up to its last mark. A row that reads right to
  // left gets blank cells to the terminal's width, so the reversed row ends
  // at the right edge.
  if (direction === "rtl") {
    let used = pieces.reduce((sum, piece) => sum + piece.width, 0);
    for (; used < columns; used++) {
      const blank = row.ownerDocument.createElement("span");
      pieces.push({ span: blank, text: " ", width: 1, cellsInSpan: 1 });
    }
  }
  const visual = visualCellOrder(
    pieces.map((piece) => piece.text),
    direction,
  );
  if (!visual) return;
  const elements = visual.order.map((index) => {
    const piece = pieces[index];
    if (!piece) throw new Error("bidi order out of range");
    const text = visual.mirrored.get(index) ?? piece.text;
    const element =
      piece.cellsInSpan === 1 && text === piece.text
        ? piece.span
        : (piece.span.cloneNode(false) as HTMLElement);
    element.textContent = text;
    element.dataset[MARK] = "";
    return element;
  });
  row.replaceChildren(...elements);
}

/**
 * Draws a terminal's RTL text in display order. Load it after `terminal.open`:
 * it needs the rows xterm's DOM renderer, the one Daedalus uses, puts in the
 * page. It stops when the terminal is disposed.
 */
export class TerminalBidiAddon implements ITerminalAddon {
  private observer: MutationObserver | undefined;

  activate(terminal: Terminal): void {
    const rows = terminal.element?.querySelector<HTMLElement>(".xterm-rows");
    if (!rows) return;
    const reorder = (row: Element) => {
      if (!(row instanceof HTMLElement) || row.parentElement !== rows) return;
      const index = Array.prototype.indexOf.call(rows.children, row);
      const buffer = terminal.buffer.active;
      reorderRow(row, buffer.getLine(buffer.viewportY + index), terminal.cols);
    };
    // xterm replaces a row's spans whenever it redraws the row: new output, a
    // scroll, a blink, a hovered link. A mutation observer sees every one and
    // runs before the browser paints, so the backwards row never shows.
    this.observer = new MutationObserver((records) => {
      const changed = new Set<Element>();
      for (const record of records) {
        if (record.target === rows)
          for (const row of Array.from(rows.children)) changed.add(row);
        else if (record.target instanceof Element) changed.add(record.target);
      }
      for (const row of changed) reorder(row);
    });
    this.observer.observe(rows, { childList: true, subtree: true });
    for (const row of Array.from(rows.children)) reorder(row);
  }

  dispose(): void {
    this.observer?.disconnect();
    this.observer = undefined;
  }
}
