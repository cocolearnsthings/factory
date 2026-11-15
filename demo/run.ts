import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import type { Config } from "../factory/src/config/types.ts";
import { connectProject } from "../factory/src/server/client.ts";
import type { ProjectServer } from "../factory/src/server/types.ts";
import type { FactoryEventDto, SessionEventDto } from "../factory/src/storage/dto.ts";
import { createFileStore } from "../factory/src/storage/file-store.ts";
import type { TaskHistoryStore } from "../factory/src/storage/store.ts";
import { createFileTracker } from "../factory/src/tracker/obsidian/index.ts";
import { STATUSES, type Status, type Task, type TrackerClient } from "../factory/src/tracker/types.ts";
import { Terminal } from "../factory/tests/support/terminal.ts";
import { isAlive, type ProcessInfo, readProcesses } from "./processes.ts";
import { envWithoutGitVariables, FACTORY_EXECUTABLE, LAST_RUN_DIR, REPO_ROOT, setUpDemo, WORKING_DIR, WORKSPACE_ROOT } from "./setup.ts";

async function runConditions(demo: Demo): Promise<void> {
  const project = await demo.step("The setup makes the spec, 9 task files, and the history", {}, async () => {
    const project = new DemoProject(await setUpDemo());

    const tasks = await project.tasks();
    if (tasks.size !== 9) throw new Error(`the tracker gives ${tasks.size} tasks: ${[...tasks.keys()].join(", ")}`);
    const seed = await project.factoryEvents();
    for (const taskId of ["DEMO-1", "DEMO-2", "DEMO-4"]) {
      const missing = eventsMissingOf(seed, taskId);
      if (missing.length > 0) throw new Error(`the store has no seed event ${missing.join(", ")} of ${taskId}`);
      for (const event of await project.sessionEvents(taskId)) project.seedEventIds.add(event.eventId);
    }
    const loop = seed.flatMap((event) => (event.kind === "orchestrator" ? [event.action] : []));
    if (loop.join(" ") !== "started stopped") throw new Error(`the seed events of the polling loop are '${loop.join(" ")}', not 'started stopped'`);
    for (const event of seed) project.seedEventIds.add(event.eventId);
    return project;
  });

  const trackerUi = await demo.step("The tracker UI shows the six columns with the tasks of the setup", { project }, async ({ project }) => {
    const trackerUi = await demo.start("tracker");
    const columns = ["Backlog 2", "Ready 2", "In progress 1", "Needs input 1", "Done 2", "Cancelled 1"];
    const columnOf: Record<Status, number> = { backlog: 0, ready: 1, inProgress: 2, needsInput: 3, done: 4, cancelled: 5 };
    const tasks = await project.tasks();
    await screenShows(trackerUi, LIMIT_MS.uiStartOrReconnect, (screen) => {
      const lines = screen.split("\n");
      const header = lines.find((line) => line.includes("Backlog")) ?? "";
      const starts = columns.map((column) => header.indexOf(column));
      const absent = columns.filter((_, index) => starts[index] === -1);
      if (absent.length > 0) return `the board has no column ${absent.join(", ")}`;
      for (const task of tasks.values()) {
        const card = lines.map((line) => new RegExp(`[│┃] ${task.id}\\b`).exec(line)?.index ?? -1).find((x) => x !== -1);
        if (card === undefined) return `the board has no card of ${task.id}`;
        const column = starts.findLastIndex((start) => start <= card + 2);
        if (column !== columnOf[task.status]) return `the card of ${task.id} (${task.status}) is in the column '${columns[column]}'`;
      }
    });
    await demo.keepScreen(trackerUi, "tracker-board");
    return trackerUi;
  });

  const factoryRun = await demo.step("One command starts the orchestrator and the UI", { project }, async ({ project }) => {
    const factoryRun = await demo.start("run");
    await screenShows(factoryRun, LIMIT_MS.uiStartOrReconnect, (screen) =>
      /^factory\s+demo\s+loop running\b.*Streaming live/m.test(screen) ? undefined : "the header does not show 'factory  demo  loop running' and 'Streaming live'",
    );
    await demo.keepScreen(factoryRun, "overview-at-start");
    demo.factoryPids.push(factoryProcessOf(project.config));
    return factoryRun;
  });

  await demo.step("The factory UI shows the stored history", { factoryRun, project }, async ({ factoryRun: ui, project }) => {
    await screenShows(ui, LIMIT_MS.reactionToKeyOrEvent, (screen) => {
      const recent = overviewRows(screen).filter((row) => row.table === "Recent tasks").map((row) => row.taskId);
      return recent.includes("DEMO-1") && recent.includes("DEMO-2") ? undefined : `'Recent tasks' has ${recent.join(", ") || "no task"}, not DEMO-1 and DEMO-2`;
    });
    await moveCursor(ui, "Recent tasks", "DEMO-1");
    await demo.keepScreen(ui, "overview-cursor-on-DEMO-1");
    await ui.press("Enter");

    const seed = await project.sessionEvents("DEMO-1", { withSeed: true });
    const turn = seed.find((event) => event.type === "turnCompleted");
    if (turn === undefined) throw new Error("the store has no 'turnCompleted' event of the seed session of DEMO-1");
    const expected = ["Esc: back", "DEMO-1", `Session ${turn.sessionId}`, "agentStarted", `${count(turn.tokensIn)} tokens in`, "agentFinished"];
    await screenShows(ui, LIMIT_MS.reactionToKeyOrEvent, (screen) => {
      const absent = expected.filter((text) => !screen.includes(text));
      return absent.length === 0 ? undefined : `the task view of DEMO-1 does not show ${absent.map((text) => `'${text}'`).join(", ")}`;
    });
    await demo.keepScreen(ui, "task-view-DEMO-1");
    await ui.press("Escape");
    await ui.waitForText(KEY_LINE_ONLY_ON_OVERVIEW, LIMIT_MS.reactionToKeyOrEvent);
  });

  const demo6Runs = await demo.step("A `ready` task gets a session", { factoryRun }, async ({ factoryRun }) => {
    await screenShows(factoryRun, LIMIT_MS.pollToSessionStart, (screen) => (rowOf(screen, "Running sessions", "DEMO-6") ? undefined : "DEMO-6 is not in 'Running sessions'"));
    await demo.keepScreen(factoryRun, "overview-DEMO-6-runs");
  });

  await demo.step("A task with a dependency that is not `done` waits", { factoryRun }, async ({ factoryRun }) => {
    await screenShows(factoryRun, LIMIT_MS.pollToSessionStart, (screen) => {
      const row = rowOf(screen, "Blocked tasks", "DEMO-7");
      if (row === undefined) return "DEMO-7 is not in 'Blocked tasks'";
      return row.cells === "dependsOn" ? undefined : `the reason of DEMO-7 in 'Blocked tasks' is '${row.cells}', not 'dependsOn'`;
    });
    await demo.keepScreen(factoryRun, "overview-DEMO-7-blocked");
  });

  await demo.step("`p` pauses the polling loop and `p` resumes it", { factoryRun, project }, async ({ factoryRun: ui, project }) => {
    await ui.press("p");
    await ui.waitForText("loop paused", LIMIT_MS.reactionToKeyOrEvent);
    await demo.keepScreen(ui, "overview-loop-paused");
    await ui.press("p");
    await ui.waitForText("loop running", LIMIT_MS.reactionToKeyOrEvent);
    await demo.keepScreen(ui, "overview-loop-running");
    await eventually(LIMIT_MS.reactionToKeyOrEvent, async () => {
      const loop = (await project.factoryEvents()).flatMap((event) => (event.kind === "orchestrator" ? [event.action] : []));
      return loop.join(" ") === "started paused resumed" ? undefined : `the events of the polling loop in the store are '${loop.join(" ")}', not 'started paused resumed'`;
    });
  });

  await demo.step("The factory UI shows the events of a session that runs", { demo6Runs, factoryRun, project }, async ({ factoryRun: ui, project }) => {
    await moveCursor(ui, "Running sessions", "DEMO-6");
    await ui.press("Enter");
    await ui.waitForText("Esc: back", LIMIT_MS.reactionToKeyOrEvent);
    let sessionId: string | undefined;
    await eventually(LIMIT_MS.sessionFromClaimToEnd, async () => {
      sessionId = (await project.sessionEvents("DEMO-6"))[0]?.sessionId;
      return sessionId === undefined ? "the store has no event of a session of DEMO-6" : undefined;
    });
    await screenShows(ui, LIMIT_MS.reactionToKeyOrEvent, (screen) => {
      if (!screen.includes(`Session ${sessionId}`)) return `the task view of DEMO-6 does not show 'Session ${sessionId}'`;
      return /^[> ] \d\d:\d\d:\d\d\s+\S/m.test(screen) ? undefined : "the task view of DEMO-6 shows no event row";
    });
    const stillRuns = (await project.client.listTasks()).find((info) => info.task.id === "DEMO-6")?.live?.status === "running";
    if (!stillRuns) throw new Error("the session of DEMO-6 ended before the task view showed its events");
    await demo.keepScreen(ui, "task-view-DEMO-6");
    await ui.press("Escape");
    await ui.waitForText(KEY_LINE_ONLY_ON_OVERVIEW, LIMIT_MS.reactionToKeyOrEvent);
  });

  const demo4Answered = await demo.step("A human answers a `needsInput` task in the tracker UI, and the factory runs it", { trackerUi, factoryRun }, async ({ trackerUi: board, factoryRun }) => {
    const cursorColumn = (screen: string): number => {
      const lines = screen.split("\n");
      const header = lines.find((line) => line.includes("Backlog")) ?? "";
      const cursor = lines.map((line) => line.indexOf("┏")).find((x) => x !== -1) ?? -1;
      return ["Backlog", "Ready", "In progress", "Needs input"].findLastIndex((column) => header.includes(column) && header.indexOf(column) <= cursor + 2);
    };
    const selectedLine = (screen: string): string => /^> .*$/m.exec(screen)?.[0] ?? "";
    const pressUntil = async (key: string, read: (screen: string) => unknown, wanted: (screen: string) => boolean, what: string): Promise<void> => {
      for (let keys = 0; !wanted(await board.text()); keys++) {
        if (keys === 8) throw new Error(`8 times the key '${key}' did not give ${what}. The screen:\n${await board.text()}`);
        const before = read(await board.text());
        await board.press(key);
        await screenShows(board, LIMIT_MS.reactionToKeyOrEvent, (screen) => (read(screen) === before ? `the key '${key}' did not move the cursor` : undefined));
      }
    };

    await pressUntil("l", cursorColumn, (screen) => cursorColumn(screen) === 3 && screen.includes("┃ DEMO-4"), "the cursor on the card of DEMO-4 in 'Needs input'");
    await demo.keepScreen(board, "tracker-board-cursor-on-DEMO-4");
    await board.press("Enter");
    await screenShows(board, LIMIT_MS.reactionToKeyOrEvent, (screen) =>
      screen.includes("s: change the status") && screen.includes("DEMO-4") && /Status\s+◑ Needs input/.test(screen)
        ? undefined
        : "the task view of DEMO-4 with the status 'Needs input' is not on the screen",
    );
    await demo.keepScreen(board, "tracker-task-view-DEMO-4");
    await board.press("s");
    await board.waitForText("Status of DEMO-4", LIMIT_MS.reactionToKeyOrEvent);
    await pressUntil("j", selectedLine, (screen) => selectedLine(screen).includes("○ Ready"), "the cursor on 'Ready' in the status list");
    await demo.keepScreen(board, "tracker-status-list");
    await board.press("Enter");
    const statusReadyOrAlreadyClaimedByTheFactory = /Status\s+(○ Ready|◐ In progress)/;
    await screenShows(board, LIMIT_MS.reactionToKeyOrEvent, (screen) =>
      screen.includes("s: change the status") && statusReadyOrAlreadyClaimedByTheFactory.test(screen)
        ? undefined
        : "the task view of DEMO-4 does not show the status 'Ready' or 'In progress'",
    );
    await demo.keepScreen(board, "tracker-task-view-DEMO-4-answered");
    await board.press("Escape");
    await board.waitForText("n: new task", LIMIT_MS.reactionToKeyOrEvent);

    await screenShows(factoryRun, LIMIT_MS.pollToSessionStart, (screen) => (rowOf(screen, "Running sessions", "DEMO-4") ? undefined : "DEMO-4 is not in 'Running sessions'"));
    await demo.keepScreen(factoryRun, "overview-DEMO-4-runs");
    await demo.keepScreen(board, "tracker-board-DEMO-4-in-progress");
  });

  await demo.step("The workspace of a session holds the blueprints, the agents, and the skills of the spec", { demo6Runs }, async () => {
    const workspace = join(WORKSPACE_ROOT, "DEMO-6");
    const copies = [".claude/blueprints/factory/implement.md", ".claude/agents/factory/planner.md", ".claude/skills/write-good-software/SKILL.md"];
    await eventually(LIMIT_MS.pollToSessionStart, () => {
      const absent = copies.filter((copy) => !existsSync(join(workspace, copy)));
      return absent.length === 0 ? undefined : `${workspace} does not hold ${absent.join(", ")}`;
    });
    const status = Bun.spawnSync(["git", "status", "--porcelain"], { cwd: workspace, env: envWithoutGitVariables(), stdout: "pipe", stderr: "pipe" });
    if (status.exitCode !== 0 || status.stdout.toString().includes(".claude")) {
      throw new Error(`'git status --porcelain' in ${workspace} ended with the status ${status.exitCode} and shows the copies: ${status.stdout.toString()}${status.stderr.toString()}`);
    }
  });

  await demo.step("The factory UI counts the tokens", { demo6Runs, factoryRun }, async ({ factoryRun }) => {
    await screenShows(factoryRun, LIMIT_MS.sessionFromClaimToEnd, (screen) => {
      const total = /Total tokens (\S+)/.exec(screen)?.[1];
      return total !== undefined && Number.parseFloat(total) > 0 ? undefined : `the tile 'Total tokens' shows '${total}'`;
    });
    await demo.keepScreen(factoryRun, "overview-total-tokens");
  });

  await demo.step("The agent writes a plan before the change", { demo6Runs, project }, async ({ project }) => {
    await eventually(LIMIT_MS.sessionFromClaimToEnd, async () => {
      const updates = (await project.tasks()).get("DEMO-6")?.updates ?? [];
      const hasPlan = updates.some((update) => /^\s*1[.)]\s/m.test(update.comment) && /^\s*2[.)]\s/m.test(update.comment));
      return hasPlan ? undefined : `no update of DEMO-6 holds a numbered list. The task file has ${updates.length} updates`;
    });
  });

  await demo.step("The branch of the task holds the change", { demo6Runs, project }, async ({ project }) => {
    await eventually(LIMIT_MS.sessionFromClaimToEnd, async () => {
      const hasFinished = (await project.factoryEvents()).some((event) => event.kind === "agent" && event.taskId === "DEMO-6" && event.action === "finished");
      return hasFinished ? undefined : "the store has no 'finished' event of the agent of DEMO-6";
    });
    const output = (cwd: string, ...command: string[]): { status: number; text: string } => {
      const result = Bun.spawnSync(command, { cwd, env: envWithoutGitVariables(), stdout: "pipe", stderr: "pipe" });
      return { status: result.exitCode, text: `${result.stdout.toString()}${result.stderr.toString()}`.trim() };
    };
    const branch = "factory/DEMO-6";
    const commits = output(WORKING_DIR, "git", "rev-list", "--count", `main..${branch}`);
    if (commits.status !== 0 || Number(commits.text) < 1) throw new Error(`'git rev-list --count main..${branch}' gives '${commits.text}': the branch has no commit that main does not have`);

    const tree = mkdtempSync(join(tmpdir(), "demo-branch-"));
    try {
      const copy = output(WORKING_DIR, "sh", "-c", 'git archive "$1" | tar -x -C "$2"', "sh", branch, tree);
      if (copy.status !== 0 || !existsSync(join(tree, "greet.sh"))) throw new Error(`'git archive ${branch}' gave no copy of the tree: ${copy.text}`);
      const farewell = output(tree, "sh", "greet.sh", "--farewell");
      if (farewell.status !== 0 || !farewell.text.includes("goodbye")) throw new Error(`'sh greet.sh --farewell' on the branch ended with the status ${farewell.status} and printed '${farewell.text}'`);
      const check = output(tree, "sh", "check.sh");
      if (check.status !== 0) throw new Error(`'sh check.sh' on the branch ended with the status ${check.status}: ${check.text}`);
    } finally {
      rmSync(tree, { recursive: true, force: true });
    }
  });

  const demo6Done = await demo.step("The task ends `done`", { demo6Runs, project }, async ({ project }) => {
    await eventually(LIMIT_MS.sessionFromClaimToEnd, async () => {
      const status = (await project.tasks()).get("DEMO-6")?.status;
      return status === "done" ? undefined : `the task file of DEMO-6 has the status '${status}'`;
    });
  });

  const demo7Runs = await demo.step("The task that waited starts after its dependency is `done`", { demo6Done, factoryRun, project }, async ({ factoryRun, project }) => {
    await eventually(LIMIT_MS.pollToSessionStart, async () => {
      const events = await project.factoryEvents();
      const finished = events.findIndex((event) => event.kind === "agent" && event.taskId === "DEMO-6" && event.action === "finished");
      const claimed = events.findIndex((event) => event.kind === "task" && event.emitted.some((item) => item.taskId === "DEMO-7" && item.status === "claimed"));
      if (claimed === -1) return "the store has no 'claimed' event of DEMO-7";
      if (claimed < finished) return "the 'claimed' event of DEMO-7 is before the 'finished' event of the agent of DEMO-6";
      const live = (await project.client.listTasks()).find((info) => info.task.id === "DEMO-7")?.live?.status;
      return live === "running" ? undefined : `listTasks() gives DEMO-7 the live status '${live}'`;
    });
    await demo.keepScreen(factoryRun, "overview-DEMO-7-runs");
  });

  const sigtermStop = await demo.step("SIGTERM during a session stops the factory process and each harness process", { demo7Runs, factoryRun, project }, async ({ factoryRun, project }) => {
    const factoryUi = await demo.start("ui");
    await factoryUi.waitForText("Streaming live", LIMIT_MS.uiStartOrReconnect);
    await demo.keepScreen(factoryUi, "second-ui-live");

    const live = (await project.client.listTasks()).find((info) => info.task.id === "DEMO-7")?.live?.status;
    if (live !== "running") throw new Error(`DEMO-7 has the live status '${live}' before the signal: its session ended too early`);
    const pid = factoryProcessOf(project.config);
    let harness: ProcessInfo[] = [];
    await eventually(LIMIT_MS.reactionToKeyOrEvent, () => {
      harness = harnessProcessesOf(pid);
      return harness.some((found) => found.cwd === join(WORKSPACE_ROOT, "DEMO-7"))
        ? undefined
        : `no harness process has the working directory of DEMO-7 before the signal. The harness processes: ${show(harness)}`;
    });
    const worktreeOfDemo7 = identityOf(join(WORKSPACE_ROOT, "DEMO-7"));
    process.kill(pid, "SIGTERM");

    const status = await factoryRun.waitForExit(LIMIT_MS.factoryStop);
    if (status !== 0) throw new Error(`'factory run' ended with the status ${status}`);
    const log = readFileSync(join(project.config.stateDir, "factory.log"), "utf8").trimEnd().split("\n");
    const start = log.findLastIndex((line) => line.includes(`the factory process ${pid} `));
    if (start === -1 || !log.slice(start).some((line) => line.endsWith("stops."))) {
      throw new Error(`factory.log has no line that ends with 'stops.' after the start of the process ${pid}. The last line: ${log.at(-1)}`);
    }
    const left = ["endpoint.json", "daemon.lock"].filter((file) => existsSync(join(project.config.stateDir, file)));
    if (left.length > 0) throw new Error(`the state directory still has ${left.join(" and ")}`);
    demo.note(await harnessProcessGroupsEnd(harness));
    const task = (await project.tasks()).get("DEMO-7");
    if (task?.status !== "inProgress") throw new Error(`the task file of DEMO-7 has the status '${task?.status}', not 'inProgress'`);
    return { factoryUi, worktreeOfDemo7 };
  });

  await demo.step("The factory UI of a second terminal shows a lost connection", { sigtermStop }, async ({ sigtermStop: { factoryUi } }) => {
    await factoryUi.waitForText("Connection lost", LIMIT_MS.uiStartOrReconnect);
    await demo.keepScreen(factoryUi, "second-ui-connection-lost");
  });

  const secondFactoryRun = await demo.step("The next start takes the task again", { sigtermStop, project }, async ({ sigtermStop: { factoryUi, worktreeOfDemo7 }, project }) => {
    const secondFactoryRun = await demo.start("run");
    await secondFactoryRun.waitForText("Streaming live", LIMIT_MS.uiStartOrReconnect);
    demo.factoryPids.push(factoryProcessOf(project.config));
    await screenShows(secondFactoryRun, LIMIT_MS.pollToSessionStart, (screen) => (rowOf(screen, "Running sessions", "DEMO-7") ? undefined : "DEMO-7 is not in 'Running sessions'"));
    await demo.keepScreen(secondFactoryRun, "overview-after-restart");
    await factoryUi.waitForText("Streaming live", LIMIT_MS.uiStartOrReconnect);
    await demo.keepScreen(factoryUi, "second-ui-live-again");

    const now = identityOf(join(WORKSPACE_ROOT, "DEMO-7"));
    if (now.inode !== worktreeOfDemo7.inode || now.created !== worktreeOfDemo7.created) {
      throw new Error(
        `the worktree of DEMO-7 is a new directory: inode ${now.inode} and creation time ${now.created}, before the stop ${worktreeOfDemo7.inode} and ${worktreeOfDemo7.created}`,
      );
    }
    return secondFactoryRun;
  });

  const eachTaskDone = await demo.step("Each task that the factory took ends `done`", { demo4Answered, secondFactoryRun, trackerUi, project }, async ({ secondFactoryRun, trackerUi, project }) => {
    await eventually(LIMIT_MS.sessionFromClaimToEnd, async () => {
      const tasks = await project.tasks();
      const open = FACTORY_TASKS.filter((taskId) => tasks.get(taskId)?.status !== "done");
      return open.length === 0 ? undefined : `not 'done': ${open.map((taskId) => `${taskId} is '${tasks.get(taskId)?.status}'`).join(", ")}`;
    });
    await demo.keepScreen(secondFactoryRun, "overview-each-task-done");
    await demo.keepScreen(trackerUi, "tracker-board-each-task-done");
  });

  await demo.step("The store holds the events of each session", { eachTaskDone, project }, async ({ project }) => {
    await eventually(LIMIT_MS.reactionToKeyOrEvent, async () => {
      const events = await project.factoryEvents();
      for (const taskId of FACTORY_TASKS) {
        const missing = eventsMissingOf(events, taskId);
        if (missing.length > 0) return `the store has no event ${missing.join(", ")} of ${taskId}`;
        const turns = (await project.sessionEvents(taskId)).filter((event) => event.type === "turnCompleted");
        if (!turns.some((turn) => (turn.tokensIn ?? 0) > 0 && (turn.tokensOut ?? 0) > 0)) {
          return `the store has no 'turnCompleted' event of ${taskId} with token counts above 0. It has ${turns.length} 'turnCompleted' events`;
        }
      }
    });
  });

  await demo.step("The factory takes no task that is not its own", { factoryRun, project }, async ({ project }) => {
    const tasks = await project.tasks();
    const expected: Record<string, string> = { "DEMO-3": "cancelled", "DEMO-5": "inProgress sam", "DEMO-8": "backlog", "DEMO-9": "backlog" };
    const events = await project.factoryEvents();
    for (const [taskId, statusAndOwner] of Object.entries(expected)) {
      const task = tasks.get(taskId);
      const read = [task?.status, task?.owner?.ownerName].filter((part) => part !== undefined).join(" ");
      if (read !== statusAndOwner) throw new Error(`the task file of ${taskId} has the status and the owner '${read}', not '${statusAndOwner}'`);
      const ofTask = events.filter((event) => (event.kind === "task" && event.taskIds.includes(taskId)) || (event.kind === "agent" && event.taskId === taskId));
      const ofSession = await project.sessionEvents(taskId);
      if (ofTask.length + ofSession.length > 0) throw new Error(`the store has ${ofTask.length} factory events and ${ofSession.length} session events of ${taskId}`);
      if (existsSync(join(WORKSPACE_ROOT, taskId))) throw new Error(`${join(WORKSPACE_ROOT, taskId)} exists`);
    }
  });

  await demo.step("`q` ends each UI, `q` in `factory run` stops the factory process, and the stop leaves nothing", { trackerUi, secondFactoryRun, sigtermStop, project }, async ({ trackerUi, secondFactoryRun, sigtermStop: { factoryUi }, project }) => {
    for (const [program, terminal] of [["factory tracker", trackerUi], ["factory ui", factoryUi]] as const) {
      await terminal.press("q");
      const status = await terminal.waitForExit(LIMIT_MS.reactionToKeyOrEvent);
      if (status !== 0) throw new Error(`'${program}' ended with the status ${status} after 'q'`);
    }
    const listed = (await project.client.listTasks()).length;
    if (listed !== 9) throw new Error(`listTasks() gives ${listed} tasks after the end of the tracker UI and of 'factory ui'`);

    const harness = harnessProcessesOf(factoryProcessOf(project.config));
    await secondFactoryRun.press("q");
    const status = await secondFactoryRun.waitForExit(LIMIT_MS.factoryStop);
    if (status !== 0) throw new Error(`the second 'factory run' ended with the status ${status} after 'q'`);
    const left = ["endpoint.json", "daemon.lock"].filter((file) => existsSync(join(project.config.stateDir, file)));
    if (left.length > 0) throw new Error(`the state directory still has ${left.join(" and ")}`);
    demo.note(await harnessProcessGroupsEnd(harness));
  });

  if (project.passed) for (const line of await sessionLines(project.made)) demo.print(line);
}

const LIMIT_MS = {
  sessionFromClaimToEnd: 5 * 60_000,
  reactionToKeyOrEvent: 10_000,
  uiStartOrReconnect: 15_000,
  pollToSessionStart: 30_000,
  factoryStop: 30_000,
  harnessProcessesGone: 2_000,
};

const FACTORY_TASKS = ["DEMO-4", "DEMO-6", "DEMO-7"] as const;

const KEY_LINE_ONLY_ON_OVERVIEW = "Tab: next table";

type Outcome<Made> = { condition: number; passed: true; made: Made } | { condition: number; passed: false };

type MadeBy<Needs> = { [Name in keyof Needs]: Needs[Name] extends Outcome<infer Made> ? Made : never };

class Demo {
  readonly factoryPids: number[] = [];
  conditionCount = 0;
  passedCount = 0;
  private readonly notes: string[] = [];
  private readonly terminals: Terminal[] = [];

  async step<Needs extends Record<string, Outcome<unknown>>, Made>(
    condition: string,
    needs: Needs,
    run: (made: MadeBy<Needs>) => Promise<Made>,
  ): Promise<Outcome<Made>> {
    const number = (this.conditionCount += 1);
    const label = `${String(number).padStart(2)}  ${condition}`;
    const made: Record<string, unknown> = {};
    for (const [name, needed] of Object.entries(needs)) {
      if (!needed.passed) {
        this.print(`fail  ${label}  not done: the step needs the condition ${needed.condition}, and that condition failed`);
        return { condition: number, passed: false };
      }
      made[name] = needed.made;
    }
    const started = performance.now();
    let outcome: Outcome<Made>;
    try {
      outcome = { condition: number, passed: true, made: await run(made as MadeBy<Needs>) };
      this.passedCount += 1;
      this.print(`pass  ${label}  ${secondsSince(started)} s`);
    } catch (error) {
      outcome = { condition: number, passed: false };
      this.print(`fail  ${label}  ${error instanceof Error ? error.message : String(error)}`);
    }
    for (const note of this.notes.splice(0)) this.print(`note  ${String(number).padStart(2)}  ${note}`);
    return outcome;
  }

  async start(subcommand: "tracker" | "run" | "ui"): Promise<Terminal> {
    const command = [relative(REPO_ROOT, FACTORY_EXECUTABLE), subcommand, "--project", relative(REPO_ROOT, WORKING_DIR)];
    const terminal = await Terminal.start(command, { cols: 160, rows: 45, cwd: REPO_ROOT, env: {}, artifactsDir: LAST_RUN_DIR });
    this.terminals.push(terminal);
    return terminal;
  }

  note(text: string | undefined): void {
    if (text !== undefined) this.notes.push(text);
  }

  print(line: string): void {
    console.log(line);
    appendFileSync(join(LAST_RUN_DIR, "result.txt"), `${line}\n`);
  }

  async keepScreen(terminal: Terminal, what: string): Promise<void> {
    const file = join(LAST_RUN_DIR, "screens", `${String(this.conditionCount).padStart(2, "0")}-${what}`);
    writeFileSync(`${file}.txt`, `${await terminal.text()}\n`);
    await terminal.screenshot(`${file}.png`);
  }

  async close(): Promise<void> {
    const alive = (): number[] => this.factoryPids.filter(isAlive);
    for (const pid of alive()) process.kill(pid, "SIGTERM");
    try {
      await eventually(LIMIT_MS.factoryStop, () => (alive().length === 0 ? undefined : `the factory process ${alive().join(", ")} did not end after SIGTERM. Stop it: kill -KILL ${alive().join(" ")}`));
    } catch (error) {
      console.error(`demo: ${error instanceof Error ? error.message : String(error)}`);
    }
    for (const terminal of this.terminals.splice(0)) await terminal.close();
  }
}

class DemoProject {
  readonly client: ProjectServer;
  readonly seedEventIds = new Set<string>();
  private readonly tracker: TrackerClient;
  private readonly store: TaskHistoryStore;

  constructor(readonly config: Config) {
    this.tracker = createFileTracker(config.tracker);
    this.store = createFileStore(config.stateDir);
    this.client = connectProject(config.stateDir);
  }

  async tasks(): Promise<Map<string, Task>> {
    const tasks = (await Promise.all(STATUSES.map((status) => this.tracker.getTasks(status)))).flat();
    return new Map(tasks.map((task) => [task.id, task]));
  }

  async factoryEvents(): Promise<FactoryEventDto[]> {
    const events: FactoryEventDto[] = [];
    for await (const event of this.store.readFactory({ follow: false })) {
      if (!this.seedEventIds.has(event.eventId)) events.push(event);
    }
    return events;
  }

  async sessionEvents(taskId: string, options: { withSeed: boolean } = { withSeed: false }): Promise<SessionEventDto[]> {
    const events: SessionEventDto[] = [];
    for await (const event of this.store.readTask(taskId, { follow: false })) {
      if (options.withSeed || !this.seedEventIds.has(event.eventId)) events.push(event);
    }
    return events;
  }
}

async function main(): Promise<number> {
  if (!existsSync("/proc/self/cwd")) {
    console.error("demo: this machine has no /proc/<pid>/cwd. The run needs Linux: it finds the processes of a worktree in /proc.");
    return 1;
  }
  if (!existsSync(FACTORY_EXECUTABLE)) {
    console.error(`demo: ${FACTORY_EXECUTABLE} does not exist. Build it first: ${join(REPO_ROOT, "dev")} build`);
    return 1;
  }
  rmSync(LAST_RUN_DIR, { recursive: true, force: true });
  mkdirSync(join(LAST_RUN_DIR, "screens"), { recursive: true });

  const demo = new Demo();
  for (const signal of ["SIGINT", "SIGTERM"] as const) {
    process.once(signal, () => void demo.close().finally(() => process.exit(1)));
  }
  const started = performance.now();
  try {
    await runConditions(demo);
  } finally {
    await demo.close();
  }
  demo.print(`demo: ${demo.passedCount} of ${demo.conditionCount} conditions passed in ${secondsSince(started)} s`);
  return demo.passedCount === demo.conditionCount ? 0 : 1;
}

function secondsSince(start: number): string {
  return ((performance.now() - start) / 1000).toFixed(1);
}

async function sessionLines(project: DemoProject): Promise<string[]> {
  const lines: string[] = [];
  const sum = { sessions: 0, tokensIn: 0, tokensOut: 0, costUsd: 0 };
  for (const taskId of FACTORY_TASKS) {
    const events = await project.sessionEvents(taskId);
    for (const sessionId of new Set(events.map((event) => event.sessionId))) {
      const turns = events.filter((event) => event.sessionId === sessionId && event.type === "turnCompleted");
      if (turns.length === 0) {
        lines.push(`session  ${taskId}  ${sessionId}  no token count: the session ended before the end of its turn`);
        continue;
      }
      const total = (read: (turn: SessionEventDto) => number): number => turns.reduce((all, turn) => all + read(turn), 0);
      const session = { tokensIn: total((turn) => turn.tokensIn ?? 0), tokensOut: total((turn) => turn.tokensOut ?? 0), costUsd: total((turn) => turn.costUsd ?? 0) };
      lines.push(`session  ${taskId}  ${sessionId}  ${count(session.tokensIn)} tokens in  ${count(session.tokensOut)} tokens out  ${session.costUsd.toFixed(4)} USD`);
      sum.sessions += 1;
      sum.tokensIn += session.tokensIn;
      sum.tokensOut += session.tokensOut;
      sum.costUsd += session.costUsd;
    }
  }
  lines.push(`sessions with a token count: ${sum.sessions}  ${count(sum.tokensIn)} tokens in  ${count(sum.tokensOut)} tokens out  ${sum.costUsd.toFixed(4)} USD`);
  return lines;
}

async function eventually(limitMs: number, problem: () => Promise<string | undefined> | string | undefined): Promise<void> {
  const deadline = performance.now() + limitMs;
  for (;;) {
    const read = await problem();
    if (read === undefined) return;
    if (performance.now() > deadline) throw new Error(`${read} (after a wait of ${limitMs / 1000} s)`);
    await Bun.sleep(100);
  }
}

async function screenShows(terminal: Terminal, limitMs: number, problem: (screen: string) => string | undefined): Promise<void> {
  let screen = "";
  await eventually(limitMs, async () => {
    screen = await terminal.text();
    const read = problem(screen);
    return read === undefined ? undefined : `${read}. The screen:\n${screen}\n`;
  });
}

interface OverviewRow {
  table: string;
  taskId: string;
  cells: string;
  hasCursor: boolean;
}

function overviewRows(screen: string): OverviewRow[] {
  const rows: OverviewRow[] = [];
  let table: string | undefined;
  for (const line of screen.split("\n")) {
    table = /^(Running sessions|Retry queue|Blocked tasks|Recent tasks) \d+\s*$/.exec(line)?.[1] ?? table;
    const row = /^([> ]) ([A-Z]+-\d+)\s*(.*?)\s*$/.exec(line);
    if (table !== undefined && row !== null) rows.push({ table, taskId: row[2]!, cells: row[3]!, hasCursor: row[1] === ">" });
  }
  return rows;
}

function rowOf(screen: string, table: string, taskId: string): OverviewRow | undefined {
  return overviewRows(screen).find((row) => row.table === table && row.taskId === taskId);
}

async function moveCursor(ui: Terminal, table: string, taskId: string): Promise<void> {
  const taskUnderCursor = (rows: readonly OverviewRow[]): string => {
    const row = rows.find((found) => found.hasCursor);
    return `${row?.table} ${row?.taskId}`;
  };
  for (let keys = 0; ; keys++) {
    const rows = overviewRows(await ui.text());
    const target = rows.findIndex((row) => row.table === table && row.taskId === taskId);
    const cursor = rows.findIndex((row) => row.hasCursor);
    if (target === cursor && target !== -1) return;
    if (target === -1 || cursor === -1 || keys === 40) {
      throw new Error(`the cursor did not get to ${taskId} in '${table}' with ${keys} keys. The screen:\n${await ui.text()}\n`);
    }
    await ui.press(target > cursor ? "j" : "k");
    await screenShows(ui, LIMIT_MS.reactionToKeyOrEvent, (screen) =>
      taskUnderCursor(overviewRows(screen)) === taskUnderCursor(rows) ? "the cursor did not move after a key" : undefined,
    );
  }
}

function eventsMissingOf(events: readonly FactoryEventDto[], taskId: string): string[] {
  const has = {
    "task 'claimed'": events.some((event) => event.kind === "task" && event.emitted.some((item) => item.taskId === taskId && item.status === "claimed")),
    "task 'running'": events.some((event) => event.kind === "task" && event.emitted.some((item) => item.taskId === taskId && item.status === "running")),
    "agent 'started'": events.some((event) => event.kind === "agent" && event.taskId === taskId && event.action === "started"),
    "agent 'finished'": events.some((event) => event.kind === "agent" && event.taskId === taskId && event.action === "finished"),
  };
  return Object.entries(has).flatMap(([name, isPresent]) => (isPresent ? [] : [name]));
}

function factoryProcessOf(config: Config): number {
  const endpointFile = join(config.stateDir, "endpoint.json");
  if (!existsSync(endpointFile)) throw new Error(`${config.stateDir} has no endpoint.json`);
  const pid: unknown = JSON.parse(readFileSync(endpointFile, "utf8")).pid;
  if (typeof pid !== "number" || !Number.isInteger(pid)) throw new Error(`${endpointFile} holds no process ID in \`pid\``);
  const program = realpathSync(`/proc/${pid}/exe`);
  const args = readFileSync(`/proc/${pid}/cmdline`, "utf8").split("\0").filter((arg) => arg !== "").slice(1);
  const expected = ["run", "--project", relative(REPO_ROOT, WORKING_DIR)];
  if (program !== realpathSync(FACTORY_EXECUTABLE) || args.join(" ") !== expected.join(" ")) {
    throw new Error(`the process ${pid} of endpoint.json is '${program} ${args.join(" ")}', not '${FACTORY_EXECUTABLE} ${expected.join(" ")}'`);
  }
  return pid;
}

function harnessProcessesOf(factoryPid: number): ProcessInfo[] {
  const processes = readProcesses();
  const isGroupLeader = (found: ProcessInfo): boolean => found.pid === found.group;
  const groupsLedByAChildOfTheFactoryProcess = new Set(
    processes.filter((found) => isGroupLeader(found) && found.parent === factoryPid).map((leader) => leader.group),
  );
  return processes.filter((found) => groupsLedByAChildOfTheFactoryProcess.has(found.group));
}

async function harnessProcessGroupsEnd(before: readonly ProcessInfo[]): Promise<string | undefined> {
  const groups = new Set(before.map((found) => found.group));
  let others: ProcessInfo[] = [];
  await eventually(LIMIT_MS.harnessProcessesGone, () => {
    const processes = readProcesses();
    others = processes.filter((found) => !groups.has(found.group) && (found.cwd === WORKSPACE_ROOT || found.cwd.startsWith(`${WORKSPACE_ROOT}/`)));
    const left = processes.filter((found) => groups.has(found.group));
    return left.length === 0 ? undefined : `harness processes live after the end of the factory process: ${show(left)}`;
  });
  if (others.length === 0) return undefined;
  return `outside the process groups of the harness, ${others.length} processes have a working directory below ${WORKSPACE_ROOT}: ${show(others)}`;
}

function show(processes: readonly ProcessInfo[]): string {
  return processes.map((found) => `${found.pid} ${found.programWithoutArguments} in ${found.cwd}`).join("; ") || "none";
}

interface DirectoryIdentity {
  inode: number;
  created: number;
}

function identityOf(directory: string): DirectoryIdentity {
  const stat = statSync(directory);
  return { inode: stat.ino, created: stat.birthtimeMs };
}

function count(value: number | undefined): string {
  return (value ?? 0).toLocaleString("en-US");
}

process.exit(await main());
