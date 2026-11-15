import { type TextareaRenderable, TextAttributes } from "@opentui/core";
import { useKeyboard } from "@opentui/react";
import { useRef } from "react";
import { STATUSES, type Status, type Task } from "../../tracker/types.ts";
import { RowList, row, useCursor } from "../kit/row-list.tsx";
import { HEADING_COLOUR, ONE_LINE, TONE_COLOURS } from "../kit/style.ts";
import { fit, oneLine, padEndToColumns, screenText } from "../kit/text.ts";
import { useValueAfterLastKey } from "../kit/value-after-last-key.ts";
import { STATUS_LOOK } from "./board.tsx";

export function CreateForm({ active, width, height, onSubmit, onCancel }: CreateFormProps) {
  const fields = ["desc", "ready", "dependsOn"] as const;
  const field = useValueAfterLastKey<(typeof fields)[number]>("desc");
  const ready = useValueAfterLastKey(false);
  const dependsOn = useValueAfterLastKey("");
  const desc = useRef<TextareaRenderable>(null);

  useKeyboard((key) => {
    if (!active) return;
    if (key.name === "tab") field.set(fields[(fields.indexOf(field.afterLastKey()) + 1) % fields.length] ?? "desc");
    if (key.name === "space" && field.afterLastKey() === "ready") ready.set(!ready.afterLastKey());
    if (key.ctrl && key.name === "s") {
      const ids = dependsOn.afterLastKey().split(/[\s,]+/).filter((id) => id !== "");
      onSubmit(desc.current?.plainText ?? "", ready.afterLastKey(), ids);
    }
    if (key.name === "escape") onCancel();
  });

  const label = (name: (typeof fields)[number], text: string) => (
    <text {...ONE_LINE} fg={field.atLastDraw === name ? TONE_COLOURS.normal : TONE_COLOURS.dim}>
      {`${field.atLastDraw === name ? ">" : " "} ${padEndToColumns(text, LABEL_WIDTH)}`}
    </text>
  );
  const title = 1;
  const emptyLineBelowTheTitle = 1;
  const labelOfTheDescription = 1;
  const readyAndDependsOn = 2;
  const emptyLineBelowTheForm = 1;
  const linesThatAreNotTheDescription = title + emptyLineBelowTheTitle + labelOfTheDescription + readyAndDependsOn + emptyLineBelowTheForm;
  const descHeight = Math.max(3, Math.min(12, height - linesThatAreNotTheDescription));
  return (
    <box flexDirection="column" width={width} height={height}>
      <Title text="New task" width={width} />
      <text {...ONE_LINE}> </text>
      <box flexDirection="row" height={1}>
        {label("desc", "Description")}
        <text {...ONE_LINE} fg={TONE_COLOURS.dim}>
          {fit("Markdown. The first line is the title.", width - LABEL_WIDTH - 2)}
        </text>
      </box>
      <box border borderStyle="rounded" borderColor={field.atLastDraw === "desc" ? HEADING_COLOUR : TONE_COLOURS.dim} height={descHeight} marginLeft={2} paddingLeft={1} paddingRight={1} flexShrink={0}>
        <textarea ref={desc} focused={active && field.atLastDraw === "desc"} flexGrow={1} />
      </box>
      <box flexDirection="row" height={1}>
        {label("ready", "Ready")}
        <text {...ONE_LINE}>{fit(ready.atLastDraw ? "[x] on: the new task is Ready" : "[ ] off: the new task is in Backlog", width - LABEL_WIDTH - 2)}</text>
      </box>
      <box flexDirection="row" height={1}>
        {label("dependsOn", "Depends on")}
        <input flexGrow={1} focused={active && field.atLastDraw === "dependsOn"} placeholder="task ids, for example FAC-1 FAC-2" onInput={dependsOn.set} />
      </box>
    </box>
  );
}

export interface CreateFormProps {
  active: boolean;
  width: number;
  height: number;
  onSubmit(desc: string, ready: boolean, dependsOn: string[]): void;
  onCancel(): void;
}

export const CREATE_FORM_KEYS = "Tab: next field   Space: Ready on or off   Ctrl+S: create the task   Esc: cancel";

export function StatusList({ task, active, width, height, onSelect, onCancel }: StatusListProps) {
  const rows = [
    row("heading", screenText`Status of ${oneLine(task.id)}`),
    ...STATUSES.map((status) => {
      const { icon, label, tone } = STATUS_LOOK[status];
      const mark = status === task.status ? screenText`  (the status now)` : screenText``;
      return row("item", screenText`${icon} ${label}${mark}`, { key: status, tone });
    }),
  ];
  const cursor = useCursor(rows);

  useKeyboard((key) => {
    if (!active) return;
    if (key.name === "up" || key.name === "k") cursor.move(-1);
    if (key.name === "down" || key.name === "j") cursor.move(1);
    const status = STATUSES.find((candidate) => candidate === cursor.keyAfterLastKey());
    if (key.name === "return" && status !== undefined) onSelect(status);
    if (key.name === "escape") onCancel();
  });

  return <RowList rows={rows} selected={cursor.keyAtLastDraw} width={width} height={height} />;
}

export interface StatusListProps {
  task: Task;
  active: boolean;
  width: number;
  height: number;
  onSelect(status: Status): void;
  onCancel(): void;
}

export const STATUS_LIST_KEYS = "j k: select   Enter: set the status   Esc: cancel   q: quit";

export function UpdateForm({ task, active, width, height, onSubmit, onCancel }: UpdateFormProps) {
  useKeyboard((key) => {
    if (active && key.name === "escape") onCancel();
  });

  return (
    <box flexDirection="column" width={width} height={height}>
      <Title text={`New update of ${oneLine(task.id)}`} width={width} />
      <text {...ONE_LINE}> </text>
      <box flexDirection="row" height={1}>
        <text {...ONE_LINE}>{`> ${padEndToColumns("Text", LABEL_WIDTH)}`}</text>
        <input flexGrow={1} focused={active} placeholder="what the reader of the task must know" onSubmit={onSubmit} />
      </box>
    </box>
  );
}

export interface UpdateFormProps {
  task: Task;
  active: boolean;
  width: number;
  height: number;
  onSubmit(comment: string): void;
  onCancel(): void;
}

export const UPDATE_FORM_KEYS = "Enter: add the update   Esc: cancel";

const LABEL_WIDTH = 13;

function Title({ text, width }: { text: string; width: number }) {
  return (
    <text {...ONE_LINE} fg={HEADING_COLOUR} attributes={TextAttributes.BOLD}>
      {fit(text, width)}
    </text>
  );
}
