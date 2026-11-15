import { describe, expect, test } from "bun:test";
import { openScreen } from "../../../tests/support/screen.tsx";
import { cursorOf, layout, moveSelection, type Row, RowList, row, type VisibleLine, visibleLines } from "./row-list.tsx";
import { oneLine, screenText, terminalColumnsOf } from "./text.ts";

describe("layout", () => {
  test("a column has one width in the rows of one kind below one heading", () => {
    const rows = [
      row("heading", screenText`Queue (2)`),
      row("item", screenText`Short title`, { key: "a", cells: [screenText`FAC-1`, screenText`ready`] }),
      row("item", screenText`Other title`, { key: "b", cells: [screenText`FAC-102`, screenText`in_progress`] }),
    ];

    expect(layout(rows, 80).map((line) => line.text)).toEqual([
      "Queue (2)",
      "  FAC-1    ready        Short title",
      "  FAC-102  in_progress  Other title",
    ]);
  });

  test("a heading starts a new group of column widths", () => {
    const rows = [
      row("heading", screenText`Runs (1)`),
      row("item", screenText``, { key: "run", cells: [screenText`Attempt 1`, screenText`failed`] }),
      row("heading", screenText`Agents (1)`),
      row("item", screenText``, { key: "agent", cells: [screenText`lead`, screenText`implementer`] }),
    ];

    expect(layout(rows, 80).map((line) => line.text)).toEqual(["Runs (1)", "  Attempt 1  failed", "Agents (1)", "  lead  implementer"]);
  });

  test("a row that does not wrap ends with `…`, and no line is wider than the list", () => {
    const rows = [row("item", screenText`A title that is much too long for a list of thirty columns`, { key: "a", cells: [screenText`FAC-1`, screenText`ready`] })];

    const [line] = layout(rows, 30);

    expect(line?.text).toBe("  FAC-1  ready  A title that …");
    expect(terminalColumnsOf(line?.text ?? "")).toBe(30);
  });

  test("a row that wraps continues below its text, and each line names its row", () => {
    const rows = [
      row("heading", screenText`Errors (1)`),
      row("detail", screenText`the harness program ended with the exit status 1`, { cells: [screenText`03:04:05`, screenText`failed_turn`], wrap: true }),
    ];

    const lines = layout(rows, 50);

    expect(lines.map((line) => line.text)).toEqual([
      "Errors (1)",
      "      03:04:05  failed_turn  the harness program",
      "                             ended with the exit",
      "                             status 1",
    ]);
    expect(lines.map((line) => line.rowIndex)).toEqual([0, 1, 1, 1]);
  });

  test("a list that is too narrow for a wrapped text shows the start of the row on one line", () => {
    const rows = [row("detail", screenText`a long message of an error`, { cells: [screenText`03:04:05`, screenText`failed_turn`], wrap: true })];

    expect(layout(rows, 30).map((line) => line.text)).toEqual(["      03:04:05  failed_turn  …"]);
  });
});

describe("visibleLines", () => {
  const lines = layout(_items(10), 40);

  const rowIndexOrCount = (line: VisibleLine) => (line.kind === "more" ? `${line.count} more ${line.side}` : line.rowIndex);

  test("a list that fits shows each line", () => {
    expect(visibleLines(lines, 0, 12)).toEqual(lines);
  });

  test("a list that is longer than the screen keeps the row with the cursor in the middle, and a count of the hidden lines takes the place of the first and the last line", () => {
    expect(visibleLines(lines, 5, 5).map(rowIndexOrCount)).toEqual(["4 more above", 4, 5, 6, "3 more below"]);
  });

  test("the start and the end of the list have no count on their side", () => {
    expect(visibleLines(lines, 0, 5).map(rowIndexOrCount)).toEqual([0, 1, 2, 3, "6 more below"]);
    expect(visibleLines(lines, 9, 5).map(rowIndexOrCount)).toEqual(["6 more above", 6, 7, 8, 9]);
  });

  test("a height of 0 shows no line", () => {
    expect(visibleLines(lines, 0, 0)).toEqual([]);
  });
});

describe("RowList", () => {
  test("the cursor mark is on the first line of its row that the count of the hidden lines does not replace", async () => {
    const longRow = row("item", screenText`one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen`, { key: "long", wrap: true });
    const screen = await openScreen(<RowList rows={[longRow]} selected="long" width={22} height={3} />, { width: 22, height: 3 });

    const frame = await screen.frame();
    await screen.close();

    expect(frame.split("\n")).toEqual(["  ↑ 3 more", "> twelve thirteen", "  ↓ 3 more"]);
  });
});

describe("the cursor", () => {
  const rows = [row("heading", screenText`Running (2)`), ..._items(2), row("heading", screenText`Queue (1)`), row("item", screenText``, { key: "last" })];

  test("moveSelection skips each row with no key and stops at the two ends", () => {
    expect(moveSelection(rows, "task-0", 1)).toBe("task-1");
    expect(moveSelection(rows, "task-1", 1)).toBe("last");
    expect(moveSelection(rows, "last", 1)).toBe("last");
    expect(moveSelection(rows, "task-0", -1)).toBe("task-0");
  });

  test("moveSelection gives the first row with a key when no row is selected, and null for a list with no key", () => {
    expect(moveSelection(rows, null, 1)).toBe("task-0");
    expect(moveSelection([row("heading", screenText`Queue (0)`)], null, 1)).toBeNull();
  });

  test("cursorOf keeps the selected row, and goes to the first row when the selected row left the list", () => {
    expect(cursorOf(rows, "task-1")).toBe("task-1");
    expect(cursorOf(rows, "gone")).toBe("task-0");
    expect(cursorOf(rows, null)).toBe("task-0");
  });
});

function _items(number: number): Row[] {
  return Array.from({ length: number }, (_, index) => row("item", oneLine(`Title ${index}`), { key: `task-${index}`, cells: [oneLine(`FAC-${index}`)] }));
}
