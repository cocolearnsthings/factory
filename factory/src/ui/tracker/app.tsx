import { TextAttributes } from "@opentui/core";
import { useKeyboard, useTerminalDimensions } from "@opentui/react";
import { useCallback, useEffect, useRef, useState } from "react";
import { newTaskUpdate, STATUSES, type Task, type TrackerClient } from "../../tracker/types.ts";
import { StackedView } from "../kit/stacked-view.tsx";
import { ONE_LINE, TONE_COLOURS } from "../kit/style.ts";
import { capitalizedOneLine, fit, oneLine, wrap } from "../kit/text.ts";
import { useValueAfterLastKey } from "../kit/value-after-last-key.ts";
import { Board, BOARD_KEYS } from "./board.tsx";
import { CREATE_FORM_KEYS, CreateForm, STATUS_LIST_KEYS, StatusList, UPDATE_FORM_KEYS, UpdateForm } from "./forms.tsx";
import { TASK_VIEW_KEYS, TaskView } from "./task-view.tsx";

export function App({ tracker, project, onQuit }: AppProps) {
  const { width, height } = useTerminalDimensions();
  const { tasks, readProblem, read } = useTasks(tracker);
  const [writeProblem, setWriteProblem] = useState<string | null>(null);
  const screens = useValueAfterLastKey<Screen[]>([{ view: "board" }]);
  const isWriteInProgress = useRef(false);

  useKeyboard((key) => {
    const top = screens.afterLastKey().at(-1);
    if (key.name === "q" && top !== undefined && !VIEWS[top.view].hasTextField) onQuit();
  });

  const problem = writeProblem ?? readProblem;
  const keys = screens.atLastDraw.map((screen) => VIEWS[screen.view].keys).at(-1) ?? "";
  const bottom = problem === null ? [fit(keys, width)] : problemLines(problem, width);
  const titleLines = 1;
  const body = { width, height: Math.max(0, height - titleLines - bottom.length) };
  return (
    <box flexDirection="column" width={width} height={height}>
      <text {...ONE_LINE} attributes={TextAttributes.BOLD}>
        {fit(`Tasks of ${oneLine(project)}`, width)}
      </text>
      {screens.atLastDraw.map((screen, index) => {
        const isTop = index === screens.atLastDraw.length - 1;
        const changeStackFromTopView = (next: (stack: Screen[]) => Screen[]) => {
          const isTopView = screens.afterLastKey().at(-1) === screen;
          if (!isTopView) return;
          screens.set(next(screens.afterLastKey()));
          setWriteProblem(null);
        };
        const open = (next: Screen) => changeStackFromTopView((stack) => [...stack, next]);
        const back = () => changeStackFromTopView((stack) => stack.slice(0, -1));
        const writeUnlessOneIsInProgress = async (call: () => Promise<unknown>): Promise<void> => {
          if (isWriteInProgress.current) return;
          isWriteInProgress.current = true;
          setWriteProblem(null);
          try {
            await call();
            await read();
            back();
          } catch (error) {
            setWriteProblem(messageOf(error));
          } finally {
            isWriteInProgress.current = false;
          }
        };
        const size = { active: isTop, ...body };
        return (
          <StackedView key={index} isTop={isTop} {...body}>
            {screen.view === "board" && (
              <Board tasks={tasks} {...size} onOpenTask={(taskId) => open({ view: "task", taskId })} onCreate={() => open({ view: "create" })} />
            )}
            {screen.view === "create" && (
              <CreateForm
                {...size}
                onSubmit={(desc, ready, dependsOn) =>
                  void writeUnlessOneIsInProgress(async () => {
                    const unknown = dependsOn.filter((id) => !tasks.some((task) => task.id === id));
                    if (unknown.length > 0) {
                      const ids = tasks.map((task) => task.id).join(", ");
                      throw new Error(`no task has the id ${unknown.map((id) => `'${id}'`).join(", ")}. The task ids are: ${ids}.`);
                    }
                    await tracker.createTask(desc, ready, dependsOn);
                  })
                }
                onCancel={back}
              />
            )}
            {(screen.view === "task" || screen.view === "status" || screen.view === "update") && (
              <TaskScreen
                screen={screen}
                task={tasks.find((task) => task.id === screen.taskId)}
                tasks={tasks}
                {...size}
                onChangeStatus={() => open({ view: "status", taskId: screen.taskId })}
                onAddUpdate={() => open({ view: "update", taskId: screen.taskId })}
                onStatus={(status) => void writeUnlessOneIsInProgress(() => tracker.updateTask(screen.taskId, status))}
                onUpdate={(comment) =>
                  void writeUnlessOneIsInProgress(async () => {
                    if (comment.trim() === "") throw new Error("the update has no text. Write the text, then press Enter.");
                    await tracker.updateTask(screen.taskId, undefined, [newTaskUpdate(comment)]);
                  })
                }
                onBack={back}
              />
            )}
          </StackedView>
        );
      })}
      {bottom.map((line, index) => (
        <text key={index} {...ONE_LINE} fg={problem === null ? TONE_COLOURS.dim : TONE_COLOURS.error}>
          {line}
        </text>
      ))}
    </box>
  );
}

export interface AppProps {
  tracker: TrackerClient;
  project: string;
  onQuit(): void;
}

const READ_INTERVAL_MS = 1000;

type Screen =
  | { view: "board" }
  | { view: "create" }
  | { view: "task"; taskId: string }
  | { view: "status"; taskId: string }
  | { view: "update"; taskId: string };

const VIEWS: Record<Screen["view"], { keys: string; hasTextField: boolean }> = {
  board: { keys: BOARD_KEYS, hasTextField: false },
  create: { keys: CREATE_FORM_KEYS, hasTextField: true },
  task: { keys: TASK_VIEW_KEYS, hasTextField: false },
  status: { keys: STATUS_LIST_KEYS, hasTextField: false },
  update: { keys: UPDATE_FORM_KEYS, hasTextField: true },
};

function useTasks(tracker: TrackerClient): { tasks: Task[]; readProblem: string | null; read(): Promise<void> } {
  const [tasks, setTasks] = useState<Task[]>([]);
  const [readProblem, setReadProblem] = useState<string | null>(null);
  const readNumbers = useRef({ lastStarted: 0, shown: 0 });

  const read = useCallback(async () => {
    const readNumber = ++readNumbers.current.lastStarted;
    let result: { tasks: Task[] } | { problem: string };
    try {
      const tasksOfEachStatus = await Promise.all(STATUSES.map((status) => tracker.getTasks(status)));
      result = { tasks: withoutEarlierEntryOfATaskThatChangedStatusBetweenTwoReads(tasksOfEachStatus.flat()) };
    } catch (error) {
      result = { problem: messageOf(error) };
    }
    const isOlderThanTheShownRead = readNumber < readNumbers.current.shown;
    if (isOlderThanTheShownRead) return;
    readNumbers.current.shown = readNumber;
    if ("tasks" in result) setTasks(result.tasks);
    setReadProblem("problem" in result ? result.problem : null);
  }, [tracker]);

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    let stopped = false;
    const readThenWaitThenReadAgain = async () => {
      await read();
      if (!stopped) timer = setTimeout(() => void readThenWaitThenReadAgain(), READ_INTERVAL_MS);
    };
    void readThenWaitThenReadAgain();
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [read]);

  return { tasks, readProblem, read };
}

function withoutEarlierEntryOfATaskThatChangedStatusBetweenTwoReads(tasksInReadOrder: readonly Task[]): Task[] {
  const lastIndexOfId = new Map(tasksInReadOrder.map((task, index) => [task.id, index]));
  return tasksInReadOrder.filter((task, index) => lastIndexOfId.get(task.id) === index);
}

function TaskScreen({ screen, task, tasks, active, width, height, onChangeStatus, onAddUpdate, onStatus, onUpdate, onBack }: TaskScreenProps) {
  useKeyboard((key) => {
    if (active && task === undefined && key.name === "escape") onBack();
  });

  if (task === undefined) {
    return (
      <box width={width} height={height}>
        <text fg={TONE_COLOURS.warning}>{`The tracker has no task ${oneLine(screen.taskId)}. Press Esc.`}</text>
      </box>
    );
  }
  const size = { active, width, height };
  if (screen.view === "status") return <StatusList task={task} {...size} onSelect={onStatus} onCancel={onBack} />;
  if (screen.view === "update") return <UpdateForm task={task} {...size} onSubmit={onUpdate} onCancel={onBack} />;
  return <TaskView task={task} tasks={tasks} {...size} onChangeStatus={onChangeStatus} onAddUpdate={onAddUpdate} onBack={onBack} />;
}

interface TaskScreenProps {
  screen: Screen & { taskId: string };
  task: Task | undefined;
  tasks: readonly Task[];
  active: boolean;
  width: number;
  height: number;
  onChangeStatus(): void;
  onAddUpdate(): void;
  onStatus(status: Task["status"]): void;
  onUpdate(comment: string): void;
  onBack(): void;
}

function problemLines(message: string, width: number): string[] {
  const maxLines = 4;
  const lines = wrap(capitalizedOneLine(message), width);
  if (lines.length <= maxLines) return lines;
  return [...lines.slice(0, maxLines - 1), fit(lines.slice(maxLines - 1).join(" "), width)];
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
