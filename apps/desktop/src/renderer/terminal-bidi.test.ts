import { describe, expect, test } from "bun:test";
import { rowDirection, visualCellOrder } from "./terminal-bidi";

/** Draws a row: its cells in display order, mirrored where they mirror. */
function display(text: string): string {
  const cells = Array.from(text);
  const visual = visualCellOrder(cells);
  if (!visual) return text;
  return visual.order
    .map((index) => visual.mirrored.get(index) ?? cells[index])
    .join("");
}

describe("visualCellOrder", () => {
  test("leaves a row with no RTL text alone", () => {
    expect(visualCellOrder(Array.from("> fix the bug in App.tsx"))).toBe(
      undefined,
    );
  });

  test("reverses a Hebrew sentence, words and letters", () => {
    expect(display("שלום עולם")).toBe("םלוע םולש");
  });

  test("keeps English and numbers left to right inside Hebrew", () => {
    expect(display("תקן את App.tsx עכשיו")).toBe("וישכע App.tsx תא ןקת");
    expect(display("שורה 42 בקובץ")).toBe("ץבוקב 42 הרוש");
  });

  test("reads a row that starts in Hebrew right to left as a whole", () => {
    expect(display("⏺ שלום")).toBe("םולש ⏺");
    expect(display("│ > אני רוצה │")).toBe("│ הצור ינא < │");
  });

  test("keeps a row that starts in English left to right", () => {
    expect(display("⏺ Fixed שלום now")).toBe("⏺ Fixed םולש now");
  });

  test("mirrors brackets inside RTL text", () => {
    expect(display("א (ב) ג")).toBe("ג (ב) א");
  });

  test("keeps a cell with combining marks whole", () => {
    const cells = ["שָׁ", "ל", "וֹ", "ם"];
    const visual = visualCellOrder(cells);
    expect(visual?.order).toEqual([3, 2, 1, 0]);
  });

  test("reads a wrapped Hebrew line that starts with a file name right to left", () => {
    expect(display("App.tsx הוא הקובץ שצריך לתקן")).toBe(
      "ןקתל ךירצש ץבוקה אוה App.tsx",
    );
  });
});

describe("rowDirection", () => {
  test("goes by which letters there are more of", () => {
    expect(rowDirection("App.tsx הוא הקובץ שצריך לתקן")).toBe("rtl");
    expect(rowDirection("⏺ Fixed the bug in שלום")).toBe("ltr");
    expect(rowDirection("│ > │")).toBe("auto");
  });
});
