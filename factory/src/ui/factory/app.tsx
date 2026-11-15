import { TextAttributes } from "@opentui/core";
import { useKeyboard, useTerminalDimensions } from "@opentui/react";
import { useState } from "react";
import type { ProjectServer } from "../../server/types.ts";
import { StackedView } from "../kit/stacked-view.tsx";
import { ONE_LINE, TONE_COLOURS, type Tone } from "../kit/style.ts";
import { capitalizedOneLine, fit, oneLine, screenText, terminalColumnsOf, wrap } from "../kit/text.ts";
import { useValueAfterLastKey } from "../kit/value-after-last-key.ts";
import { type Factory, type Loop, useFactory, useTaskFeed } from "./feed.ts";
import { Overview, OVERVIEW_KEYS, titleOf } from "./overview.tsx";
import { TASK_FEED_KEYS, TaskFeed } from "./task-feed.tsx";

export function App({ server, project, onQuit }: AppProps) {
  const { width, height } = useTerminalDimensions();
  const factory = useFactory(server);
  const screens = useValueAfterLastKey<Screen[]>([{ view: "overview" }]);
  const question = useValueAfterLastKey<LoopChange | null>(null);
  const [callProblem, setCallProblem] = useState<string | null>(null);

  const call = async (change: LoopChange) => {
    setCallProblem(null);
    try {
      await LOOP_CALLS[change](server);
    } catch (error) {
      setCallProblem(error instanceof Error ? error.message : String(error));
    }
  };

  useKeyboard((key) => {
    if (key.name === "q") return onQuit();
    const asked = question.afterLastKey();
    if (asked !== null) {
      const isAnswerKey = key.name === ANSWER_KEYS_THAT_NO_VIEW_READS.yes || key.name === ANSWER_KEYS_THAT_NO_VIEW_READS.no;
      if (isAnswerKey) question.set(null);
      if (key.name === ANSWER_KEYS_THAT_NO_VIEW_READS.yes) void call(asked);
      return;
    }
    if (key.name === "p" && factory.loop === "stopped") setCallProblem("The polling loop is stopped. Press s to start it.");
    else if (key.name === "p") void call(factory.loop === "paused" ? "resume" : "pause");
    if (key.name === "s") question.set(factory.loop === "stopped" ? "start" : "stop");
  });

  const top = screens.atLastDraw.at(-1);
  const asked = question.atLastDraw;
  const viewKeys = top?.view === "task" ? TASK_FEED_KEYS : OVERVIEW_KEYS;
  const loopKeys = `${factory.loop === "paused" ? "p: resume" : "p: pause"}   ${factory.loop === "stopped" ? "s: start" : "s: stop"}`;
  const keys =
    asked === null
      ? `${viewKeys}   ${loopKeys}   q: quit`
      : `${capitalizedOneLine(`${asked} the polling loop of ${project}`)}?   ${ANSWER_KEYS_THAT_NO_VIEW_READS.yes}: ${asked}   ${ANSWER_KEYS_THAT_NO_VIEW_READS.no}: cancel`;
  const problem = callProblem ?? factory.readProblem ?? factory.feedProblem;
  const problems = problem === null ? [] : problemLines(problem, width);
  const headerLines = 1;
  const keyLines = 1;
  const body = { width, height: Math.max(0, height - headerLines - problems.length - keyLines) };
  return (
    <box flexDirection="column" width={width} height={height}>
      <Header project={project} factory={factory} width={width} />
      {screens.atLastDraw.map((screen, index) => {
        const isTop = index === screens.atLastDraw.length - 1;
        const changeStackFromTopView = (next: (stack: Screen[]) => Screen[]) => {
          const isTopView = screens.afterLastKey().at(-1) === screen;
          const isBelowAQuestion = question.afterLastKey() !== null;
          if (!isTopView || isBelowAQuestion) return;
          screens.set(next(screens.afterLastKey()));
          setCallProblem(null);
        };
        const size = { active: isTop && asked === null, ...body };
        return (
          <StackedView key={index} isTop={isTop} {...body}>
            {screen.view === "overview" && (
              <Overview factory={factory} {...size} onOpenTask={(taskId) => changeStackFromTopView((stack) => [...stack, { view: "task", taskId }])} />
            )}
            {screen.view === "task" && (
              <TaskScreen
                server={server}
                factory={factory}
                taskId={screen.taskId}
                {...size}
                onBack={() => changeStackFromTopView((stack) => stack.slice(0, -1))}
              />
            )}
          </StackedView>
        );
      })}
      {problems.map((line, index) => (
        <text key={index} {...ONE_LINE} fg={TONE_COLOURS.error}>
          {line}
        </text>
      ))}
      <text {...ONE_LINE} fg={asked === null ? TONE_COLOURS.dim : TONE_COLOURS.warning}>
        {fit(keys, width)}
      </text>
    </box>
  );
}

export interface AppProps {
  server: ProjectServer;
  project: string;
  onQuit(): void;
}

type Screen = { view: "overview" } | { view: "task"; taskId: string };

type LoopChange = "start" | "stop" | "pause" | "resume";

const ANSWER_KEYS_THAT_NO_VIEW_READS = { yes: "y", no: "n" } as const;

const LOOP_CALLS: Record<LoopChange, (server: ProjectServer) => Promise<void>> = {
  start: (server) => server.startProject(),
  stop: (server) => server.stopProject(),
  pause: (server) => server.pauseProject(),
  resume: (server) => server.resumeProject(),
};

function Header({ project, factory, width }: { project: string; factory: Factory; width: number }) {
  const loopTones: Record<Loop, Tone> = { running: "good", paused: "warning", stopped: "dim" };
  const connection = factory.connection === "live" ? "● Streaming live" : "● Connection lost";
  const gap = 2;
  const name = fit(`factory  ${oneLine(project)}`, Math.max(0, width - terminalColumnsOf(connection) - gap));
  const loop = fit(`  loop ${factory.loop}`, Math.max(0, width - terminalColumnsOf(connection) - gap - terminalColumnsOf(name)));
  return (
    <box flexDirection="row" width={width} height={1}>
      <text {...ONE_LINE} attributes={TextAttributes.BOLD}>
        {name}
      </text>
      <text {...ONE_LINE} fg={TONE_COLOURS[loopTones[factory.loop]]}>
        {loop}
      </text>
      <text {...ONE_LINE} fg={factory.connection === "live" ? TONE_COLOURS.good : TONE_COLOURS.error}>
        {fit(connection, width).padStart(Math.max(0, width - terminalColumnsOf(name) - terminalColumnsOf(loop)))}
      </text>
    </box>
  );
}

function TaskScreen({ server, factory, taskId, active, width, height, onBack }: TaskScreenProps) {
  const { events, problem } = useTaskFeed(server, taskId);
  const info = factory.tasks.find((candidate) => candidate.task.id === taskId);
  const problems = problem === null ? [] : problemLines(problem, width);
  return (
    <box flexDirection="column" width={width} height={height}>
      <TaskFeed
        taskId={taskId}
        title={info === undefined ? screenText`` : titleOf(info)}
        events={events}
        active={active}
        width={width}
        height={Math.max(0, height - problems.length)}
        onBack={onBack}
      />
      {problems.map((line, index) => (
        <text key={index} {...ONE_LINE} fg={TONE_COLOURS.error}>
          {line}
        </text>
      ))}
    </box>
  );
}

interface TaskScreenProps {
  server: ProjectServer;
  factory: Factory;
  taskId: string;
  active: boolean;
  width: number;
  height: number;
  onBack(): void;
}

function problemLines(message: string, width: number): string[] {
  const maxLines = 4;
  const lines = wrap(capitalizedOneLine(message), width);
  if (lines.length <= maxLines) return lines;
  return [...lines.slice(0, maxLines - 1), fit(lines.slice(maxLines - 1).join(" "), width)];
}
