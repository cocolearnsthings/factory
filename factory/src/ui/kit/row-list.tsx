import { TextAttributes } from "@opentui/core";
import { HEADING_COLOUR, ONE_LINE, SELECTED_BACKGROUND, TONE_COLOURS, type Tone } from "./style.ts";
import { fit, padEndToColumns, type ScreenText, terminalColumnsOf, wrap } from "./text.ts";
import { useValueAfterLastKey } from "./value-after-last-key.ts";

/** Keeps the row with the key `selected` on the screen. */
export function RowList({ rows, selected, width, height: terminalHeightLeftForTheList }: RowListProps) {
  const height = Math.max(0, terminalHeightLeftForTheList);
  const selectedRowIndex = selected === null ? -1 : rows.findIndex((entry) => entry.key === selected);
  const visible = visibleLines(layout(rows, width), selectedRowIndex, height);
  const cursorLine = visible.find((line) => line.kind !== "more" && line.rowIndex === selectedRowIndex);

  return (
    <box flexDirection="column" width={width} height={height}>
      {visible.map((line, index) => {
        if (line.kind === "more") {
          return (
            <text key={line.side} {...ONE_LINE} fg={TONE_COLOURS.dim}>
              {`  ${line.side === "above" ? "↑" : "↓"} ${line.count} more`}
            </text>
          );
        }
        const isSelected = line.rowIndex === selectedRowIndex;
        const text = line === cursorLine ? `>${line.text.slice(1)}` : line.text;
        return (
          <text
            key={index}
            {...ONE_LINE}
            fg={line.kind === "heading" ? HEADING_COLOUR : TONE_COLOURS[line.tone]}
            bg={isSelected ? SELECTED_BACKGROUND : undefined}
            attributes={line.kind === "heading" ? TextAttributes.BOLD : TextAttributes.NONE}
          >
            {isSelected ? padEndToColumns(text, width) : text}
          </text>
        );
      })}
    </box>
  );
}

export interface RowListProps {
  rows: readonly Row[];
  selected: string | null;
  width: number;
  height: number;
}

export interface Cursor {
  keyAtLastDraw: string | null;
  keyAfterLastKey(): string | null;
  /** Moves the cursor `step` rows with a key down. A negative `step` goes up. */
  move(step: number): void;
}

/** The cursor starts on the first row with a key, and it goes there when its row leaves the list. */
export function useCursor(rows: readonly Row[]): Cursor {
  const selected = useValueAfterLastKey<string | null>(null);
  const keyAfterLastKey = () => cursorOf(rows, selected.afterLastKey());
  return {
    keyAtLastDraw: cursorOf(rows, selected.atLastDraw),
    keyAfterLastKey,
    move(step) {
      selected.set(moveSelection(rows, keyAfterLastKey(), step));
    },
  };
}

export interface Row {
  /** Names the row for the cursor. `null`: the cursor does not stop on the row. */
  key: string | null;
  kind: RowKind;
  /** The columns of the row. A column has one width in each row of the same kind below one heading. */
  cells: readonly ScreenText[];
  /** The text after the columns. It gets the remaining width. */
  text: ScreenText;
  tone: Tone;
  /** False: a text that is too long ends with `…`. */
  wrap: boolean;
}

export type RowKind = "heading" | "item" | "detail";

export function row(kind: RowKind, text: ScreenText, fields: Partial<Omit<Row, "kind" | "text">> = {}): Row {
  return { key: null, cells: [], tone: kind === "detail" ? "dim" : "normal", wrap: false, ...fields, kind, text };
}

export interface Line {
  rowIndex: number;
  kind: RowKind;
  tone: Tone;
  text: string;
}

export type VisibleLine = Line | CountInThePlaceOfTheFirstOrLastLine;

export interface CountInThePlaceOfTheFirstOrLastLine {
  kind: "more";
  side: "above" | "below";
  count: number;
}

/** No line is wider than `width` columns. */
export function layout(rows: readonly Row[], width: number): Line[] {
  const indents: Record<RowKind, number> = { heading: 0, item: 2, detail: 6 };
  const gap = "  ";
  const minWrapWidth = 20;

  const cellWidths = widthsOfCells(rows);
  return rows.flatMap((entry, index): Line[] => {
    const indent = " ".repeat(indents[entry.kind]);
    const cells = entry.cells.map((cell, column) => padEndToColumns(cell, cellWidths[index]?.[column] ?? 0)).join(gap);
    const head = indent + (cells === "" ? "" : cells + (entry.text === "" ? "" : gap));
    const line = (text: string): Line => ({ rowIndex: index, kind: entry.kind, tone: entry.tone, text: fit(text.trimEnd(), width) });

    if (!entry.wrap) return [line(head + entry.text)];
    const textWidth = width - terminalColumnsOf(head);
    if (textWidth < minWrapWidth) return [line(head + entry.text)];
    return wrap(entry.text, textWidth).map((text, part) => line((part === 0 ? head : " ".repeat(terminalColumnsOf(head))) + text));
  });
}

export function visibleLines(lines: readonly Line[], selectedRowIndex: number, height: number): VisibleLine[] {
  if (lines.length <= height) return [...lines];
  if (height <= 0) return [];
  const first = lines.findIndex((line) => line.rowIndex === selectedRowIndex);
  const last = lines.findLastIndex((line) => line.rowIndex === selectedRowIndex);
  const middle = first === -1 ? 0 : Math.floor((first + last) / 2);
  const start = Math.max(0, Math.min(middle - Math.floor(height / 2), lines.length - height));
  const visible: VisibleLine[] = lines.slice(start, start + height);
  const hiddenAbove = start;
  const hiddenBelow = lines.length - (start + height);
  if (hiddenBelow > 0) visible[visible.length - 1] = { kind: "more", side: "below", count: hiddenBelow + 1 };
  if (hiddenAbove > 0) visible[0] = { kind: "more", side: "above", count: hiddenAbove + 1 };
  return visible;
}

export function cursorOf(rows: readonly Row[], selected: string | null): string | null {
  if (selected !== null && rows.some((entry) => entry.key === selected)) return selected;
  return moveSelection(rows, null, 0);
}

/**
 * Gives the key of the row that is `step` rows with a key after the row
 * `selected`. A negative `step` goes up. The cursor stops at the first and
 * at the last row. With no row `selected`, it gives the first row with a
 * key. `null` when no row has a key.
 */
export function moveSelection(rows: readonly Row[], selected: string | null, step: number): string | null {
  const keys = rows.flatMap((entry) => (entry.key === null ? [] : [entry.key]));
  if (keys.length === 0) return null;
  const index = selected === null ? -1 : keys.indexOf(selected);
  if (index === -1) return keys[0] ?? null;
  return keys[Math.max(0, Math.min(keys.length - 1, index + step))] ?? null;
}

function widthsOfCells(rows: readonly Row[]): number[][] {
  const widths: number[][] = rows.map(() => []);
  let group = new Map<RowKind, number[]>();
  rows.forEach((entry, index) => {
    if (entry.kind === "heading") group = new Map();
    const shared = group.get(entry.kind) ?? [];
    group.set(entry.kind, shared);
    entry.cells.forEach((cell, column) => {
      shared[column] = Math.max(shared[column] ?? 0, terminalColumnsOf(cell));
    });
    widths[index] = shared;
  });
  return widths;
}
