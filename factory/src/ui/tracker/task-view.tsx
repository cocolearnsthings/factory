import type { ScrollBoxRenderable } from "@opentui/core";
import { useKeyboard } from "@opentui/react";
import { type RefObject, useEffect, useRef } from "react";
import type { Task, TaskUpdate } from "../../tracker/types.ts";
import { Markdown } from "../kit/markdown.tsx";
import { layout, type Row, RowList, row } from "../kit/row-list.tsx";
import { block, localTimeOfDay, oneLine, type ScreenText, screenText } from "../kit/text.ts";
import { STATUS_LOOK, shortDate } from "./board.tsx";

export function TaskView({ task, tasks, active, width, height, onChangeStatus, onAddUpdate, onBack }: TaskViewProps) {
  const scroll = useRef<ScrollBoxRenderable>(null);

  useKeyboard((key) => {
    if (!active) return;
    if (key.name === "up" || key.name === "k") scroll.current?.scrollBy(-1);
    if (key.name === "down" || key.name === "j") scroll.current?.scrollBy(1);
    if (key.name === "s") onChangeStatus();
    if (key.name === "c") onAddUpdate();
    if (key.name === "escape") onBack();
  });

  useScrollToANewUpdateAtTheEnd(scroll, task.updates.length);

  const fields = fieldRows(task, tasks);
  const updates = updateRows(task.updates);
  const fieldLines = layout(fields, width).length;
  const scrollBarColumns = 1;
  const textWidth = Math.max(0, width - scrollBarColumns);
  return (
    <box flexDirection="column" width={width} height={height}>
      <RowList rows={fields} selected={null} width={width} height={fieldLines} />
      <text height={1}> </text>
      <scrollbox ref={scroll} width={width} height={Math.max(0, height - fieldLines - 1)}>
        <Markdown content={task.desc} />
        <text height={1}> </text>
        <RowList rows={updates} selected={null} width={textWidth} height={layout(updates, textWidth).length} />
      </scrollbox>
    </box>
  );
}

export interface TaskViewProps {
  task: Task;
  tasks: readonly Task[];
  active: boolean;
  width: number;
  height: number;
  onChangeStatus(): void;
  onAddUpdate(): void;
  onBack(): void;
}

export const TASK_VIEW_KEYS = "j k: scroll   s: change the status   c: add an update   Esc: back   q: quit";

function useScrollToANewUpdateAtTheEnd(scroll: RefObject<ScrollBoxRenderable | null>, updateCount: number): void {
  const updateCountAtLastDraw = useRef(updateCount);
  useEffect(() => {
    if (updateCount > updateCountAtLastDraw.current) scroll.current?.scrollTo(Number.POSITIVE_INFINITY);
    updateCountAtLastDraw.current = updateCount;
  }, [scroll, updateCount]);
}

function fieldRows(task: Task, tasks: readonly Task[]): Row[] {
  const look = STATUS_LOOK[task.status];
  const none = screenText`none`;
  const [firstDependency, ...otherDependencies] = task.dependsOn.map((id): ScreenText => {
    const other = tasks.find((candidate) => candidate.id === id);
    return screenText`${oneLine(id)} (${other === undefined ? screenText`no task has this id` : STATUS_LOOK[other.status].label})`;
  });
  const dependsOn = firstDependency === undefined ? none : otherDependencies.reduce((joined, dependency) => screenText`${joined}, ${dependency}`, firstDependency);
  return [
    row("heading", oneLine(task.id)),
    row("item", screenText`${look.icon} ${look.label}`, { cells: [screenText`Status`], tone: look.tone }),
    row("item", task.owner === null ? none : oneLine(task.owner.ownerName), { cells: [screenText`Owner`] }),
    row("item", dependsOn, { cells: [screenText`Depends on`], wrap: true }),
  ];
}

function updateRows(updates: readonly TaskUpdate[]): Row[] {
  return [
    row("heading", screenText`Updates (${updates.length})`),
    ...updates.flatMap((update) => [
      row("item", screenText`${shortDate(update.created)} ${localTimeOfDay(update.created)}`),
      ...block(update.comment)
        .split("\n")
        .map((line) => row("detail", oneLine(line), { tone: "normal", wrap: true })),
    ]),
  ];
}
