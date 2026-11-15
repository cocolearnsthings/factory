import { TextAttributes } from "@opentui/core";
import { useKeyboard } from "@opentui/react";
import type { SessionEventDto } from "../../server/types.ts";
import { moveSelection, type Row, RowList, row } from "../kit/row-list.tsx";
import { ONE_LINE, type Tone } from "../kit/style.ts";
import { fit, localTimeOfDay, oneLine, type ScreenText, screenText, withThousandsSeparators } from "../kit/text.ts";
import { useValueAfterLastKey } from "../kit/value-after-last-key.ts";

export function TaskFeed({ taskId, title, events, active, width, height, onBack }: TaskFeedProps) {
  const rows = eventRows(events);
  const cursor = useValueAfterLastKey<FeedCursor>("followsTheLastEvent");
  const lastEvent = rows.at(-1)?.key ?? null;
  const rowKeyOf = (place: FeedCursor) => (place === "followsTheLastEvent" ? lastEvent : place.pinnedToEventId);

  useKeyboard((key) => {
    if (!active) return;
    const step = key.name === "down" || key.name === "j" ? 1 : key.name === "up" || key.name === "k" ? -1 : 0;
    if (step !== 0) {
      const moved = moveSelection(rows, rowKeyOf(cursor.afterLastKey()), step);
      cursor.set(moved === null || moved === lastEvent ? "followsTheLastEvent" : { pinnedToEventId: moved });
    }
    if (key.name === "escape") onBack();
  });

  const titleLines = 1;
  return (
    <box flexDirection="column" width={width} height={height}>
      <text {...ONE_LINE} attributes={TextAttributes.BOLD}>
        {fit(`${oneLine(taskId)}  ${title}`.trimEnd(), width)}
      </text>
      <RowList rows={rows} selected={rowKeyOf(cursor.atLastDraw)} width={width} height={height - titleLines} />
    </box>
  );
}

export interface TaskFeedProps {
  taskId: string;
  title: ScreenText;
  events: readonly SessionEventDto[];
  active: boolean;
  width: number;
  height: number;
  onBack(): void;
}

export const TASK_FEED_KEYS = "j k: move   Esc: back";

type FeedCursor = "followsTheLastEvent" | { pinnedToEventId: string };

function eventRows(events: readonly SessionEventDto[]): Row[] {
  if (events.length === 0) return [row("detail", screenText`The factory has no event of a session of this task.`)];
  const tones: Partial<Record<SessionEventDto["type"], Tone>> = { agentErrored: "error", agentFinished: "good", turnStarted: "dim" };
  let sessionId: string | null = null;
  return events.flatMap((event) => {
    const heading = event.sessionId === sessionId ? [] : [row("heading", oneLine(`Session ${event.sessionId}`))];
    sessionId = event.sessionId;
    const parts = [
      event.agent,
      event.model === undefined ? undefined : `model ${event.model}`,
      event.tokensIn === undefined ? undefined : `${withThousandsSeparators(event.tokensIn)} tokens in`,
      event.tokensOut === undefined ? undefined : `${withThousandsSeparators(event.tokensOut)} tokens out`,
      event.costUsd === undefined || event.costUsd === null ? undefined : `${event.costUsd.toFixed(4)} USD`,
      event.error,
    ];
    const [firstPart = screenText``, ...otherParts] = parts.flatMap((part) => (part === undefined ? [] : [oneLine(part)]));
    const text = otherParts.reduce((joined, part) => screenText`${joined} · ${part}`, firstPart);
    const item = row("item", text, { key: event.eventId, cells: [localTimeOfDay(event.currentTime), oneLine(event.type)], tone: tones[event.type] ?? "normal", wrap: true });
    return [...heading, item];
  });
}
