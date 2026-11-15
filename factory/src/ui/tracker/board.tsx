import { TextAttributes } from "@opentui/core";
import { useKeyboard } from "@opentui/react";
import { STATUSES, type Status, type Task } from "../../tracker/types.ts";
import { HEADING_COLOUR, ONE_LINE, SELECTED_BACKGROUND, TONE_COLOURS, type Tone } from "../kit/style.ts";
import { fit, oneLine, padEndToColumns, type ScreenText, screenText, wrap } from "../kit/text.ts";
import { useValueAfterLastKey } from "../kit/value-after-last-key.ts";

export function Board({ tasks, active, width, height, onOpenTask, onCreate }: BoardProps) {
  const columns = STATUSES.map((status) => tasks.filter((task) => task.status === status));
  const cursor = useBoardCursor(columns);

  useKeyboard((key) => {
    if (!active) return;
    const moves: Record<string, [columnStep: number, cardStep: number]> = {
      left: [-1, 0],
      h: [-1, 0],
      right: [1, 0],
      l: [1, 0],
      up: [0, -1],
      k: [0, -1],
      down: [0, 1],
      j: [0, 1],
    };
    const move = moves[key.name];
    if (move !== undefined) cursor.move(...move);
    if (key.name === "n") onCreate();
    const { column, card } = cursor.placeAfterLastKey();
    const task = card === null ? undefined : columns[column]?.[card];
    if (key.name === "return" && task !== undefined) onOpenTask(task.id);
  });

  const place = cursor.placeAtLastDraw;
  const { first, count, columnWidth, margin } = columnsOnScreen(width, place.column);
  const done = new Set(tasks.filter((task) => task.status === "done").map((task) => task.id));
  return (
    <box flexDirection="row" width={width} height={height}>
      {margin > 0 && <Margin text={first > 0 ? "‹" : ""} width={margin} />}
      {STATUSES.slice(first, first + count).map((status, index) => (
        <box key={status} marginLeft={index === 0 ? 0 : COLUMN_GAP}>
          <Column
            status={status}
            tasks={columns[first + index] ?? []}
            done={done}
            hasCursor={first + index === place.column}
            selected={first + index === place.column ? place.card : null}
            width={columnWidth}
            height={height}
          />
        </box>
      ))}
      {margin > 0 && <Margin text={first + count < STATUSES.length ? " ›" : ""} width={margin} />}
    </box>
  );
}

export interface BoardProps {
  tasks: readonly Task[];
  active: boolean;
  width: number;
  height: number;
  onOpenTask(taskId: string): void;
  onCreate(): void;
}

export const BOARD_KEYS = "Arrows or h j k l: move   Enter: open the task   n: new task   q: quit";

export const STATUS_LOOK: Record<Status, { label: ScreenText; icon: ScreenText; tone: Tone }> = {
  backlog: { label: screenText`Backlog`, icon: screenText`◌`, tone: "dim" },
  ready: { label: screenText`Ready`, icon: screenText`○`, tone: "normal" },
  inProgress: { label: screenText`In progress`, icon: screenText`◐`, tone: "warning" },
  needsInput: { label: screenText`Needs input`, icon: screenText`◑`, tone: "error" },
  done: { label: screenText`Done`, icon: screenText`✓`, tone: "good" },
  cancelled: { label: screenText`Cancelled`, icon: screenText`✕`, tone: "dim" },
};

export function shortDate(timestamp: string): ScreenText {
  const date = new Date(timestamp);
  if (Number.isNaN(date.getTime())) return oneLine(timestamp);
  return oneLine(date.toLocaleDateString("en-US", { month: "short", day: "numeric" }));
}

const COLUMN_GAP = 1;

function columnsOnScreen(width: number, cursorColumn: number): { first: number; count: number; columnWidth: number; margin: number } {
  const minColumnWidth = 24;
  const fitsIn = (room: number) => Math.max(1, Math.floor((room + COLUMN_GAP) / (minColumnWidth + COLUMN_GAP)));
  const all = STATUSES.length;
  const margin = fitsIn(width) < all ? 2 : 0;
  const count = Math.min(all, fitsIn(width - 2 * margin));
  const columnWidth = Math.max(0, Math.floor((width - 2 * margin - COLUMN_GAP * (count - 1)) / count));
  const first = Math.min(Math.floor(cursorColumn / count) * count, all - count);
  return { first, count, columnWidth, margin };
}

interface Place {
  column: number;
  card: number | null;
}

function useBoardCursor(columns: readonly (readonly Task[])[]): BoardCursor {
  const selected = useValueAfterLastKey<{ column: number; taskId: string | null }>({ column: 0, taskId: null });
  const placeOf = ({ column, taskId }: { column: number; taskId: string | null }): Place => {
    const cards = columns[column] ?? [];
    return { column, card: cards.length === 0 ? null : Math.max(0, cards.findIndex((task) => task.id === taskId)) };
  };
  return {
    placeAtLastDraw: placeOf(selected.atLastDraw),
    placeAfterLastKey: () => placeOf(selected.afterLastKey()),
    move(columnStep, cardStep) {
      const from = placeOf(selected.afterLastKey());
      const column = Math.max(0, Math.min(columns.length - 1, from.column + columnStep));
      const cards = columns[column] ?? [];
      const card = Math.max(0, Math.min(cards.length - 1, (from.card ?? 0) + cardStep));
      selected.set({ column, taskId: cards[card]?.id ?? null });
    },
  };
}

interface BoardCursor {
  placeAtLastDraw: Place;
  placeAfterLastKey(): Place;
  move(columnStep: number, cardStep: number): void;
}

function Column({ status, tasks, done, hasCursor, selected, width, height }: ColumnProps) {
  const look = STATUS_LOOK[status];
  const borderAndSpaceAtEachSideOfACard = 4;
  const textWidth = Math.max(0, width - borderAndSpaceAtEachSideOfACard);
  const canWait = status !== "done" && status !== "cancelled";
  const cards = tasks.map((task) => cardLines(task, canWait ? task.dependsOn.filter((id) => !done.has(id)) : [], textWidth));
  const headerLines = 1;
  const { first, count } = cardsOnScreen(
    cards.map((lines) => lines.length + 2),
    selected,
    height - headerLines,
  );
  const below = cards.length - first - count;
  return (
    <box flexDirection="column" width={width} height={height} overflow="hidden">
      <text {...ONE_LINE} fg={hasCursor ? HEADING_COLOUR : TONE_COLOURS[look.tone]} attributes={TextAttributes.BOLD}>
        {fit(`${look.icon} ${look.label} ${tasks.length}`, width)}
      </text>
      {tasks.length === 0 && (
        <text {...ONE_LINE} fg={TONE_COLOURS.dim} bg={hasCursor ? SELECTED_BACKGROUND : undefined}>
          {padEndToColumns(fit(`${hasCursor ? ">" : " "} No task`, width), hasCursor ? width : 0)}
        </text>
      )}
      {first > 0 && <More text={`↑ ${first} more`} width={width} />}
      {cards.slice(first, first + count).map((lines, index) => (
        <Card key={tasks[first + index]?.id} lines={lines} selected={first + index === selected} width={width} />
      ))}
      {below > 0 && <More text={`↓ ${below} more`} width={width} />}
    </box>
  );
}

interface ColumnProps {
  status: Status;
  tasks: readonly Task[];
  done: ReadonlySet<string>;
  hasCursor: boolean;
  selected: number | null;
  width: number;
  height: number;
}

interface CardLine {
  text: string;
  tone: Tone;
}

function cardLines(task: Task, blockedBy: readonly string[], width: number): CardLine[] {
  const [title = "", ...rest] = wrap(oneLine(task.desc.trimStart().split("\n", 1)[0] ?? ""), width);
  const lastUpdate = task.updates.at(-1);
  return [
    { text: fit(oneLine(task.id), width), tone: "dim" },
    { text: title, tone: "normal" },
    ...(rest.length === 0 ? [] : [{ text: fit(rest.join(" "), width), tone: "normal" as const }]),
    ...(blockedBy.length === 0 ? [] : [{ text: fit(`⊘ Blocked by ${blockedBy.map(oneLine).join(", ")}`, width), tone: "error" as const }]),
    ...(lastUpdate === undefined ? [] : [{ text: fit(`Updated ${shortDate(lastUpdate.created)}`, width), tone: "dim" as const }]),
  ];
}

function cardsOnScreen(heights: readonly number[], selected: number | null, height: number): { first: number; count: number } {
  const countFrom = (first: number): number => {
    let used = first > 0 ? 1 : 0;
    let count = 0;
    while (first + count < heights.length && used + (heights[first + count] ?? 0) <= height) {
      used += heights[first + count] ?? 0;
      count++;
    }
    const cardsBelow = first + count < heights.length;
    const theCountOfTheCardsBelowHasNoLine = cardsBelow && used === height;
    const theLastCardGivesItsLinesToTheCount = theCountOfTheCardsBelowHasNoLine && count > 1;
    return theLastCardGivesItsLinesToTheCount ? count - 1 : count;
  };
  const target = selected ?? 0;
  for (let first = 0; first < target; first++) {
    const count = countFrom(first);
    if (target < first + count) return { first, count };
  }
  const cardOfTheCursorAlsoWhenTheColumnIsTooShort = heights.length === 0 ? 0 : 1;
  return { first: target, count: Math.max(cardOfTheCursorAlsoWhenTheColumnIsTooShort, countFrom(target)) };
}

function Card({ lines, selected, width }: { lines: readonly CardLine[]; selected: boolean; width: number }) {
  return (
    <box
      border
      borderStyle={selected ? "heavy" : "rounded"}
      borderColor={selected ? HEADING_COLOUR : TONE_COLOURS.dim}
      flexDirection="column"
      flexShrink={0}
      width={width}
      height={lines.length + 2}
      paddingLeft={1}
      paddingRight={1}
    >
      {lines.map((line, index) => (
        <text key={index} {...ONE_LINE} fg={TONE_COLOURS[line.tone]}>
          {line.text}
        </text>
      ))}
    </box>
  );
}

function More({ text, width }: { text: string; width: number }) {
  return (
    <text {...ONE_LINE} fg={TONE_COLOURS.dim}>
      {fit(`  ${text}`, width)}
    </text>
  );
}

function Margin({ text, width }: { text: string; width: number }) {
  return (
    <text {...ONE_LINE} width={width} fg={TONE_COLOURS.dim}>
      {padEndToColumns(text, width)}
    </text>
  );
}
