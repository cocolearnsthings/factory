import { TextAttributes } from "@opentui/core";
import { useKeyboard } from "@opentui/react";
import { useEffect, useState } from "react";
import type { TaskInfo } from "../../server/types.ts";
import { layout, type Row, RowList, row, useCursor } from "../kit/row-list.tsx";
import { HEADING_COLOUR, ONE_LINE, TONE_COLOURS } from "../kit/style.ts";
import { fit, localTimeOfDay, oneLine, type ScreenText, screenText, terminalColumnsOf } from "../kit/text.ts";
import type { Factory } from "./feed.ts";

export function Overview({ factory, active, width, height, onOpenTask }: OverviewProps) {
  const now = useNow();
  const rows = overviewRows(factory, now, width);
  const cursor = useCursor(rows);

  useKeyboard((key) => {
    if (!active) return;
    if (key.name === "down" || key.name === "j") cursor.move(1);
    if (key.name === "up" || key.name === "k") cursor.move(-1);
    if (key.name === "tab") cursor.move(stepToNextTable(rows, cursor.keyAfterLastKey()));
    const selected = cursor.keyAfterLastKey();
    if (key.name === "return" && selected !== null) onOpenTask(taskIdOfRowKey(selected));
  });

  return (
    <box flexDirection="column" width={width} height={height}>
      <Tiles tasks={factory.tasks} width={width} />
      <RowList rows={rows} selected={cursor.keyAtLastDraw} width={width} height={height - TILE_LINES} />
    </box>
  );
}

export interface OverviewProps {
  factory: Factory;
  active: boolean;
  width: number;
  height: number;
  onOpenTask(taskId: string): void;
}

export const OVERVIEW_KEYS = "j k: move   Tab: next table   Enter: open";

export function titleOf(info: TaskInfo): ScreenText {
  return oneLine(info.task.desc.trim().split("\n")[0] ?? "");
}

const TILE_LINES = 2;

const RECENT_TASKS = 5;

function Tiles({ tasks, width }: { tasks: readonly TaskInfo[]; width: number }) {
  const gap = 3;
  const dot = "● ";
  const retries = tasks.flatMap((info) => (info.live?.status === "awaitingRetry" ? [info.live] : []));
  const nextDue = retries.flatMap((live) => (live.nextAttempt === undefined ? [] : [live.nextAttempt])).sort((a, b) => Date.parse(a) - Date.parse(b))[0];
  const tokensIn = sum(tasks.map((info) => info.session?.tokensIn ?? 0));
  const tokensOut = sum(tasks.map((info) => info.session?.tokensOut ?? 0));
  const tiles = [
    { label: "Running", colour: TONE_COLOURS.good, value: String(tasks.filter((info) => info.live?.status === "running").length), detail: "" },
    { label: "Retrying", colour: TONE_COLOURS.warning, value: String(retries.length), detail: nextDue === undefined ? "" : `next due ${localTimeOfDay(nextDue)}` },
    { label: "Blocked", colour: TONE_COLOURS.error, value: String(tasks.filter((info) => info.blockedReason !== undefined).length), detail: "" },
    { label: "Total tokens", colour: HEADING_COLOUR, value: compact(tokensIn + tokensOut), detail: `${compact(tokensIn)} in · ${compact(tokensOut)} out` },
  ];

  let columnsLeftInTheTerminal = width;
  return (
    <box flexDirection="row" width={width} height={TILE_LINES}>
      {tiles.map((tile) => {
        const label = `${tile.label} `;
        const tileWidth = Math.min(columnsLeftInTheTerminal, Math.max(terminalColumnsOf(dot + label + tile.value), terminalColumnsOf(dot + tile.detail)) + gap);
        columnsLeftInTheTerminal -= tileWidth;
        const head = fit(dot + label, tileWidth);
        return (
          <box key={tile.label} flexDirection="column" width={tileWidth} height={TILE_LINES} flexShrink={0}>
            <box flexDirection="row" width={tileWidth} height={1}>
              <text {...ONE_LINE} fg={tile.colour}>
                {head.slice(0, dot.length)}
              </text>
              <text {...ONE_LINE}>{head.slice(dot.length)}</text>
              <text {...ONE_LINE} attributes={TextAttributes.BOLD}>
                {fit(tile.value, tileWidth - terminalColumnsOf(head))}
              </text>
            </box>
            <text {...ONE_LINE} fg={TONE_COLOURS.dim}>
              {fit(`${" ".repeat(dot.length)}${tile.detail}`.trimEnd(), tileWidth)}
            </text>
          </box>
        );
      })}
    </box>
  );
}

function overviewRows(factory: Factory, now: number, width: number): Row[] {
  const table = (name: string, title: string, headers: readonly string[], entries: readonly Entry[]): Row[] => [
    row("detail", screenText``),
    row("heading", oneLine(`${title} ${entries.length}`)),
    ...(entries.length === 0 ? [] : [row("item", oneLine(headers.at(-1) ?? ""), { cells: headers.slice(0, -1).map(oneLine), tone: "dim" })]),
    ...entries.map((entry) =>
      row("item", oneLine(entry.text), { key: rowKey(name, entry.info.task.id), cells: [entry.info.task.id, ...entry.cells].map(oneLine) }),
    ),
  ];
  const workspace = (info: TaskInfo) => (info.workspace === undefined ? "n/a" : info.workspace.type === "worktree" ? "local" : info.workspace.key);

  const running = (sessionIdThatFits: (id: string) => string) =>
    table(
      "running",
      "Running sessions",
      ["TASK", "AGENT", "WORKSPACE", "TURNS", "TOKENS", "SESSION", "LAST EVENT"],
      factory.tasks
        .filter((info) => info.live?.status === "running")
        .map((info) => {
          const { session } = info;
          if (session === undefined) return { info, cells: ["-", workspace(info), "-", "-", "-"], text: "-" };
          const tokens = compact(session.tokensIn + session.tokensOut);
          return { info, cells: [session.harness, workspace(info), String(session.turns), tokens, sessionIdThatFits(session.sessionId)], text: session.lastEvent ?? "-" };
        }),
    );
  const withFullSessionIds = running((id) => id);
  const isTooWideWithFullSessionIds = layout(withFullSessionIds, Number.POSITIVE_INFINITY).some((line) => terminalColumnsOf(line.text) > width);
  const sessionIdStartChars = 8;

  const retries = table(
    "retry",
    "Retry queue",
    ["TASK", "ATTEMPT", "DUE", "WORKSPACE", "ERROR"],
    factory.tasks.flatMap((info) => {
      const { live } = info;
      if (live?.status !== "awaitingRetry") return [];
      const attempts = live.retries + 1;
      const maxDots = 5;
      const attempt = `${"●".repeat(Math.min(attempts, maxDots))} ${attempts}`;
      return [{ info, cells: [attempt, live.nextAttempt === undefined ? "-" : localTimeOfDay(live.nextAttempt), workspace(info)], text: live.error ?? "-" }];
    }),
  );

  const blocked = table(
    "blocked",
    "Blocked tasks",
    ["TASK", "REASON"],
    factory.tasks.flatMap((info) => (info.blockedReason === undefined ? [] : [{ info, cells: [], text: info.blockedReason }])),
  );

  const byId = new Map(factory.tasks.map((info) => [info.task.id, info]));
  const recent = table(
    "recent",
    "Recent tasks",
    ["TASK", "WHEN", "TITLE"],
    [...factory.lastEvents]
      .sort(([, a], [, b]) => Date.parse(b) - Date.parse(a))
      .flatMap(([taskIdOrScheduleEntryName, time]) => {
        const info = byId.get(taskIdOrScheduleEntryName);
        const isOfScheduleEntryOrOfTaskThatTrackerNoLongerHas = info === undefined;
        return isOfScheduleEntryOrOfTaskThatTrackerNoLongerHas ? [] : [{ info, cells: [ago(time, now)], text: titleOf(info) }];
      })
      .slice(0, RECENT_TASKS),
  );

  return [
    ...(isTooWideWithFullSessionIds ? running((id) => id.slice(0, sessionIdStartChars)) : withFullSessionIds),
    ...retries,
    ...blocked,
    ...recent,
  ];
}

interface Entry {
  info: TaskInfo;
  cells: readonly string[];
  text: string;
}

function rowKey(tableThatCanShareATaskWithAnotherTable: string, taskId: string): string {
  return `${tableThatCanShareATaskWithAnotherTable}/${taskId}`;
}

function tableOfRowKey(key: string): string {
  return key.slice(0, key.indexOf("/"));
}

function taskIdOfRowKey(key: string): string {
  return key.slice(key.indexOf("/") + 1);
}

function stepToNextTable(rows: readonly Row[], selected: string | null): number {
  const keys = rows.flatMap((entry) => (entry.key === null ? [] : [entry.key]));
  const at = selected === null ? -1 : keys.indexOf(selected);
  if (selected === null || at === -1) return 0;
  const next = keys.findIndex((key, index) => index > at && tableOfRowKey(key) !== tableOfRowKey(selected));
  return (next === -1 ? 0 : next) - at;
}

function useNow(): number {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  return now;
}

function ago(timestamp: string, now: number): string {
  const seconds = Math.max(0, Math.floor((now - Date.parse(timestamp)) / 1000));
  if (Number.isNaN(seconds)) return oneLine(timestamp);
  const units: [name: string, seconds: number][] = [
    ["d", 86_400],
    ["h", 3600],
    ["m", 60],
  ];
  const unit = units.find(([, size]) => seconds >= size);
  return unit === undefined ? `${seconds}s ago` : `${Math.floor(seconds / unit[1])}${unit[0]} ago`;
}

function compact(value: number): string {
  const units = ["", "K", "M", "B", "T"];
  const roundsTo1000WithOneDecimal = 999.95;
  let scaled = value;
  let unit = 0;
  while (scaled >= roundsTo1000WithOneDecimal && unit < units.length - 1) {
    scaled /= 1000;
    unit += 1;
  }
  return unit === 0 ? String(value) : `${scaled.toFixed(1)}${units[unit]}`;
}

function sum(values: readonly number[]): number {
  return values.reduce((total, value) => total + value, 0);
}
