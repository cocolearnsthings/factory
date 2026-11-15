import { afterEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { type AgentEvent, LEAD_AGENT } from "../../agent-runner/types.ts";
import { openScreen, type Screen } from "../../../tests/support/screen.tsx";
import { writeTask } from "../../../tests/support/tasks.ts";
import { until } from "../../../tests/support/wait.ts";
import { makeRig, type Rig, type RigOptions } from "../../orchestrator/test-programs/rig.ts";
import { createProjectServer } from "../../server/project-server.ts";
import type { ProjectServer } from "../../server/types.ts";
import { terminalColumnsOf } from "../kit/text.ts";
import { App } from "./app.tsx";

const SCREEN_LIMIT_MS = 5000;
const RETRY_AFTER_THE_TEST_ENDS_MS = 60_000;

setDefaultTimeout(60_000);

let rig: Rig;
let view: View | null = null;

afterEach(async () => {
  await view?.close();
  view = null;
  await rig.project.close();
});

describe("the overview", () => {
  test("a running task is in `Running sessions` with its harness, turns, tokens, session id, and last event, and the `Running` tile shows the count", async () => {
    const server = await _makeServer({ name: "factory-ui-running", tasks: ["FAC-1"], script: { plan: () => "hang" } });
    await server.startProject();
    view = await _open(server, 140, 30);

    const frame = await view.shows("the session of FAC-1 after its turn", (text) => _row(text, "Running sessions", "FAC-1")?.at(-1) === "turnCompleted");

    const sessionId = (await rig.taskInfo("FAC-1")).session?.sessionId;
    expect(sessionId).toMatch(/^[0-9a-f-]{36}$/);
    expect(_table(frame, "Running sessions")).toEqual([
      "Running sessions 1",
      "  TASK   AGENT   WORKSPACE  TURNS  TOKENS  SESSION                               LAST EVENT",
      `> FAC-1  claude  local      1      15      ${sessionId}  turnCompleted`,
    ]);
    expect(frame).toContain("● Running 1");
    rig.project.pass();
  });

  test("a task whose launch failed is in `Retry queue` with the attempt, the due time, and the error", async () => {
    const server = await _makeServer({
      name: "factory-ui-retry",
      tasks: ["FAC-1"],
      config: { retryDelayMs: RETRY_AFTER_THE_TEST_ENDS_MS },
      script: { plan: () => "failLaunch" },
    });
    await server.startProject();
    view = await _open(server, 140, 30);

    const frame = await view.shows("the retry of FAC-1", (text) => text.includes("Retry queue 1"));

    const due = _localClock((await rig.taskInfo("FAC-1")).live?.nextAttempt ?? "");
    expect(_table(frame, "Retry queue")[1]).toMatch(/^ {2}TASK +ATTEMPT +DUE +WORKSPACE +ERROR$/);
    expect(_row(frame, "Retry queue", "FAC-1")).toEqual([
      "FAC-1",
      "● 1",
      due,
      "local",
      "fake agent runtime: cannot launch the harness in the workspace 'FAC-1'",
    ]);
    expect(frame).toContain("● Retrying 1");
    expect(frame).toContain(`next due ${due}`);
    expect(_table(frame, "Running sessions")).toEqual(["Running sessions 0"]);
    rig.project.pass();
  });

  test("with 1 slot and 2 ready tasks, the second is in `Blocked tasks` with the reason `slots`, and a task with an open `dependsOn` shows `dependsOn`", async () => {
    const server = await _makeServer({ name: "factory-ui-blocked", tasks: ["FAC-1", "FAC-2", "FAC-3"], config: { slots: 1 }, script: { plan: () => "hang" } });
    await server.startProject();
    view = await _open(server, 140, 30);

    const frame = await view.shows("the two blocked tasks", (text) => text.includes("Blocked tasks 2"));

    expect(_table(frame, "Blocked tasks")).toEqual(["Blocked tasks 2", "  TASK   REASON", "  FAC-2  dependsOn", "  FAC-3  slots"]);
    expect(frame).toContain("● Blocked 2");
    expect(_row(frame, "Running sessions", "FAC-1")?.[0]).toBe("FAC-1");
    rig.project.pass();
  });

  test("`Total tokens` equals the sum of the tokens of the fixture sessions", async () => {
    const turn = (tokensIn: number, tokensOut: number): AgentEvent[] => [{ type: "turnCompleted", stopReason: "completed", tokensIn, tokensOut, costUsd: null }];
    const turns: Record<string, AgentEvent[][]> = { "FAC-1": [turn(1200, 300)], "FAC-3": [turn(800, 150), turn(500, 50)] };
    const server = await _makeServer({ name: "factory-ui-tokens", tasks: ["FAC-1", "FAC-3"], script: { events: (key) => turns[key] ?? [] } });
    await server.startProject();
    view = await _open(server, 140, 30);

    const frame = await view.shows("the tokens of the three turns", (text) => text.includes("● Total tokens 3.0K"));

    expect(frame).toContain("2.5K in · 500 out");
    rig.project.pass();
  });

  test("a task that ends moves from `Running sessions` to `Recent tasks` with no key press", async () => {
    const server = await _makeServer({ name: "factory-ui-ends", tasks: ["FAC-1"], script: { plan: () => "hang" } });
    await server.startProject();
    view = await _open(server, 140, 30);
    await view.shows("the session of FAC-1", (text) => _row(text, "Running sessions", "FAC-1") !== undefined);

    rig.fixture.finish("FAC-1");

    const frame = await view.shows("no running session", (text) => text.includes("Running sessions 0") && text.includes("● Running 0"));
    expect(_row(frame, "Recent tasks", "FAC-1")).toEqual(["FAC-1", expect.stringMatching(/^\d+s ago$/), "Create hello.txt"]);
    rig.project.pass();
  });

  test("`Recent tasks` shows the 5 tasks with the newest event, the newest first", async () => {
    const server = await _makeServer({ name: "factory-ui-recent", tasks: ["FAC-1", "FAC-3", "FAC-4", "FAC-5"], config: { slots: 1 } });
    const sixth = await rig.tracker.createTask("Create bye.txt", true, []);
    const seventh = await rig.tracker.createTask("Create later.txt", true, []);
    await server.startProject();
    view = await _open(server, 140, 30);

    await until(async () => (await rig.statusOf(seventh.id)) === "done", { ms: SCREEN_LIMIT_MS, what: "each task is done" });
    const newest = [seventh.id, sixth.id, "FAC-5", "FAC-4", "FAC-3"];
    const frame = await view.shows("the five newest tasks", (text) => _table(text, "Recent tasks").slice(2).every((line, index) => line.includes(newest[index] ?? "none")));

    expect(_table(frame, "Recent tasks")).toHaveLength(2 + newest.length);
    expect(_row(frame, "Recent tasks", seventh.id)?.[2]).toBe("Create later.txt");
    expect(_row(frame, "Recent tasks", "FAC-1")).toBeUndefined();
    rig.project.pass();
  });

  test("a control character in a task description does not reach the screen", async () => {
    const server = await _makeServer({ name: "factory-ui-control", tasks: [], script: { plan: () => "hang" } });
    writeTask(rig.project, "FAC-9", "---\nid: FAC-9\nstatus: ready\n---\nPaint \u001b[31mred\u0007 and\tclear \u001b[2J\u001b[Hthe screen \u202Enow\n\nThe body.\n");
    await server.startProject();
    view = await _open(server, 140, 30);

    const overview = await view.shows("the session of FAC-9", (text) => _row(text, "Running sessions", "FAC-9") !== undefined && text.includes("Recent tasks 1"));
    expect(_row(overview, "Recent tasks", "FAC-9")?.[2]).toBe("Paint [31mred and clear [2J[Hthe screen now");
    expect(overview).not.toMatch(CONTROL_CHARACTERS);

    view.keys.pressEnter();
    rig.fixture.emit("FAC-9", [{ type: "agentErrored", agent: "reviewer", error: "A bell\u0007 and \u001b[5mblink\u001b[0m" }]);
    const task = await view.shows("the error of the reviewer of FAC-9", (text) => text.includes("agentErrored"));
    expect(task.split("\n")[1]).toBe("FAC-9  Paint [31mred and clear [2J[Hthe screen now");
    expect(task).toContain("A bell and [5mblink[0m");
    expect(task).not.toMatch(CONTROL_CHARACTERS);
    rig.project.pass();
  });

  test.each([80, 200])("at %d columns the page draws with no line wider than the terminal", async (width) => {
    const server = await _makeServer({
      name: `factory-ui-width-${width}`,
      tasks: ["FAC-1", "FAC-2", "FAC-3"],
      config: { retryDelayMs: RETRY_AFTER_THE_TEST_ENDS_MS },
      script: { plan: (key) => (key === "FAC-3" ? "failLaunch" : "hang") },
    });
    await server.startProject();
    view = await _open(server, width, 30);

    const frame = await view.shows(
      "one session, one retry, and one blocked task",
      (text) => _row(text, "Running sessions", "FAC-1")?.at(-1) === "turnCompleted" && text.includes("Retry queue 1") && text.includes("Blocked tasks 1"),
    );

    const lines = frame.split("\n");
    for (const line of lines) expect(terminalColumnsOf(line)).toBeLessThanOrEqual(width);
    expect(lines[0]).toEndWith("● Streaming live");
    expect(terminalColumnsOf(lines[0] ?? "")).toBe(width);
    expect(lines.at(-1)).toBe("j k: move   Tab: next table   Enter: open   p: pause   s: stop   q: quit");
    expect(frame).toContain("● Running 1   ● Retrying 1");
    expect(frame).toContain("● Total tokens 15");
    const sessionId = (await rig.taskInfo("FAC-1")).session?.sessionId ?? "no session";
    expect(_row(frame, "Running sessions", "FAC-1")?.slice(4)).toEqual(["15", width === 200 ? sessionId : sessionId.slice(0, 8), "turnCompleted"]);
    const error = "fake agent runtime: cannot launch the harness in the workspace 'FAC-3'";
    expect(_row(frame, "Retry queue", "FAC-3")?.at(-1)).toBe(width === 200 ? error : "fake agent runtime: cannot launch the ha…");
    expect(_row(frame, "Blocked tasks", "FAC-2")).toEqual(["FAC-2", "dependsOn"]);
    expect(_row(frame, "Recent tasks", "FAC-1")?.[2]).toBe("Create hello.txt");
    rig.project.pass();
  });
});

describe("the cursor and the view stack", () => {
  test("a list that is longer than a small terminal scrolls with the cursor", async () => {
    const server = await _makeFourSessions("factory-ui-scroll");
    view = await _open(server, 100, 12);

    const top = await view.shows("the first rows", (text) => _cursor(text)?.id === "FAC-1");
    expect(top).toMatch(/↓ \d+ more/);
    expect(top).not.toContain("Recent tasks");

    for (let moves = 0; moves < 6; moves++) view.keys.pressKey("j");

    const bottom = await view.shows("the second row of `Recent tasks`", (text) => _cursor(text)?.table === "Recent tasks");
    expect(bottom).toMatch(/↑ \d+ more/);
    expect(bottom).not.toContain("Running sessions");
    for (const line of bottom.split("\n")) expect(terminalColumnsOf(line)).toBeLessThanOrEqual(100);
    rig.project.pass();
  });

  test("after a resize the page draws at the new size, and the line with the cursor stays on the screen", async () => {
    const server = await _makeFourSessions("factory-ui-resize");
    view = await _open(server, 140, 40);
    await view.shows("the four sessions", (text) => text.includes("Running sessions 4"));
    view.keys.pressTab();
    view.keys.pressTab();
    await view.shows("the cursor in `Recent tasks`", (text) => _cursor(text)?.table === "Recent tasks");

    view.resize(80, 10);

    const small = await view.shows("the page at 80 columns", (text) => _cursor(text)?.table === "Recent tasks" && !text.includes("Running sessions"));
    expect(small.split("\n")).toHaveLength(10);
    for (const line of small.split("\n")) expect(terminalColumnsOf(line)).toBeLessThanOrEqual(80);
    expect(small.split("\n").at(-1)).toBe("j k: move   Tab: next table   Enter: open   p: pause   s: stop   q: quit");

    view.resize(200, 40);

    const large = await view.shows("the page at 200 columns", (text) => text.includes("Running sessions 4"));
    expect(_cursor(large)?.table).toBe("Recent tasks");
    expect(terminalColumnsOf(large.split("\n")[0] ?? "")).toBe(200);
    rig.project.pass();
  });

  test("`Tab` moves the cursor to the first row of the next table that has a row, and from the last table to the first one", async () => {
    const server = await _makeFourSessions("factory-ui-tab");
    view = await _open(server, 140, 40);
    const first = await view.shows("the cursor on the first session", (text) => _cursor(text)?.id === "FAC-1" && text.includes("Recent tasks 4"));
    const newest = _table(first, "Recent tasks")[2]?.trim().split(/ {2,}/)[0];

    view.keys.pressTab();
    await view.shows("the cursor in `Blocked tasks`", (text) => _cursor(text)?.table === "Blocked tasks" && _cursor(text)?.id === "FAC-2");
    view.keys.pressTab();
    await view.shows("the cursor in `Recent tasks`", (text) => _cursor(text)?.table === "Recent tasks" && _cursor(text)?.id === newest);
    view.keys.pressTab();
    await view.shows("the cursor in `Running sessions`", (text) => _cursor(text)?.table === "Running sessions" && _cursor(text)?.id === "FAC-1");
    rig.project.pass();
  });

  test("`Enter` on a running task shows its events, and a new event of the fixture session shows with no key press", async () => {
    const server = await _makeServer({ name: "factory-ui-events", tasks: ["FAC-1"], script: { plan: () => "hang" } });
    await server.startProject();
    view = await _open(server, 140, 30);
    await view.shows("the session of FAC-1 after its turn", (text) => _row(text, "Running sessions", "FAC-1")?.at(-1) === "turnCompleted");

    view.keys.pressEnter();

    const opened = await view.shows("the events of FAC-1", (text) => text.includes("turnCompleted") && text.includes("Session "));
    const sessionId = (await rig.taskInfo("FAC-1")).session?.sessionId;
    const events = opened.split("\n").slice(1, 6).map((line) => line.replace(/\d\d:\d\d:\d\d/, "<time>"));
    expect(events).toEqual([
      "FAC-1  Create hello.txt",
      `Session ${sessionId}`,
      "  <time>  agentStarted   lead · model haiku",
      "  <time>  turnStarted",
      "> <time>  turnCompleted  10 tokens in · 5 tokens out",
    ]);
    expect(opened.split("\n").at(-1)).toBe("j k: move   Esc: back   p: pause   s: stop   q: quit");

    rig.fixture.emit("FAC-1", [
      { type: "message", agent: LEAD_AGENT, text: "A reviewer must read hello.txt." },
      { type: "agentStarted", agent: "reviewer", model: "sonnet" },
    ]);

    const later = await view.shows("the new event", (text) => text.includes("reviewer"));
    expect(later.split("\n")[6]?.replace(/\d\d:\d\d:\d\d/, "<time>")).toBe("> <time>  agentStarted   reviewer · model sonnet");
    expect(later).not.toContain("A reviewer must read hello.txt.");
    rig.project.pass();
  });

  test("keys that come in one read act in their order: `Down`, `Down`, `Enter` opens the third task", async () => {
    const server = await _makeFourSessions("factory-ui-one-read");
    view = await _open(server, 140, 40);
    await view.shows("the four sessions", (text) => text.includes("Running sessions 4"));

    view.keys.pressArrow("down");
    view.keys.pressArrow("down");
    view.keys.pressEnter();

    await view.shows("the task view of FAC-4", (text) => text.split("\n")[1]?.startsWith("FAC-4  ") === true);
    rig.project.pass();
  });

  test("two `Enter` keys that come in one read open one task view, and two `Esc` keys go back one view", async () => {
    const server = await _makeFourSessions("factory-ui-two-keys");
    view = await _open(server, 140, 40);
    await view.shows("the four sessions", (text) => text.includes("Running sessions 4"));

    view.keys.pressEnter();
    view.keys.pressEnter();
    await view.shows("the task view of FAC-1", (text) => text.split("\n")[1]?.startsWith("FAC-1  ") === true);
    view.keys.pressEscape();
    await view.shows("the overview", (text) => text.includes("Running sessions 4"));

    view.keys.pressEnter();
    await view.shows("the task view of FAC-1", (text) => text.split("\n")[1]?.startsWith("FAC-1  ") === true);
    view.keys.pressEscape();
    view.keys.pressEscape();
    const overview = await view.shows("the overview", (text) => text.includes("Running sessions 4"));
    expect(_cursor(overview)).toEqual({ table: "Running sessions", id: "FAC-1" });
    rig.project.pass();
  });

  test("a view that is not on the top of the stack does not act on a key, and `Esc` goes back to the overview with its cursor", async () => {
    const server = await _makeFourSessions("factory-ui-stack");
    view = await _open(server, 140, 40);
    await view.shows("the four sessions", (text) => text.includes("Running sessions 4"));
    view.keys.pressKey("j");
    view.keys.pressEnter();
    await view.shows("the task view of FAC-3", (text) => text.split("\n")[1]?.startsWith("FAC-3  ") === true && text.includes("turnCompleted"));

    view.keys.pressKey("k");
    await view.shows("the cursor on the event before the last one", (text) => text.includes("> ") && /^> .*turnStarted/m.test(text));
    view.keys.pressTab();
    view.keys.pressEnter();
    view.keys.pressEscape();

    const overview = await view.shows("the overview", (text) => text.includes("Running sessions 4"));
    expect(_cursor(overview)).toEqual({ table: "Running sessions", id: "FAC-3" });
    rig.project.pass();
  });
});

describe("the polling loop", () => {
  test("the header shows the project, the state of the loop, and `Streaming live`", async () => {
    const server = await _makeServer({ name: "factory-ui-header", tasks: [] });
    view = await _open(server, 100, 20);

    const stopped = await view.shows("the header", (text) => text.includes("Streaming live"));
    expect(stopped.split("\n")[0]).toMatch(/^factory {2}factory-ui-header {2}loop stopped +● Streaming live$/);

    await server.startProject();

    await view.shows("the running loop", (text) => /^factory {2}factory-ui-header {2}loop running +● Streaming live$/.test(text.split("\n")[0] ?? ""));
    rig.project.pass();
  });

  test("`p` pauses, the header shows `paused`, and a new ready task starts no session. `p` again resumes.", async () => {
    const server = await _makeServer({ name: "factory-ui-pause", tasks: [], script: { plan: () => "hang" } });
    await server.startProject();
    view = await _open(server, 140, 30);
    await view.shows("the running loop", (text) => _header(text).includes("loop running"));

    view.keys.pressKey("p");

    const paused = await view.shows("the paused loop", (text) => _header(text).includes("loop paused"));
    expect(paused.split("\n").at(-1)).toContain("p: resume");
    const created = await rig.tracker.createTask("Create bye.txt", true, []);
    await rig.orchestrator.beat();
    await rig.orchestrator.beat();
    expect(rig.opsOf(created.id)).toEqual([]);
    expect(await rig.taskInfo(created.id)).toEqual({ task: expect.objectContaining({ status: "ready" }) });

    view.keys.pressKey("p");

    const resumed = await view.shows("the session of the new task", (text) => _row(text, "Running sessions", created.id) !== undefined);
    expect(_header(resumed)).toContain("loop running");
    expect(resumed.split("\n").at(-1)).toContain("p: pause");
    rig.project.pass();
  });

  test("`s` asks before it stops the loop: `n` keeps the loop, and `y` stops it. `s` and `y` then start it.", async () => {
    const server = await _makeServer({ name: "factory-ui-stop", tasks: [] });
    await server.startProject();
    view = await _open(server, 100, 20);
    await view.shows("the running loop", (text) => _header(text).includes("loop running"));

    view.keys.pressKey("s");
    const question = await view.shows("the question", (text) => text.includes("Stop the polling loop"));
    expect(question.split("\n").at(-1)).toBe("Stop the polling loop of factory-ui-stop?   y: stop   n: cancel");
    view.keys.pressKey("n");
    const kept = await view.shows("the key line", (text) => text.includes("s: stop"));
    expect(_header(kept)).toContain("loop running");
    expect(rig.orchestrator.state).toBe("running");

    view.keys.pressKey("s");
    view.keys.pressKey("y");
    const stopped = await view.shows("the stopped loop", (text) => _header(text).includes("loop stopped"));
    expect(stopped.split("\n").at(-1)).toContain("s: start");
    expect(rig.orchestrator.state).toBe("stopped");

    view.keys.pressKey("s");
    const start = await view.shows("the question", (text) => text.includes("Start the polling loop"));
    expect(start.split("\n").at(-1)).toBe("Start the polling loop of factory-ui-stop?   y: start   n: cancel");
    view.keys.pressKey("y");
    await view.shows("the running loop", (text) => _header(text).includes("loop running"));
    expect(rig.orchestrator.state).toBe("running");
    rig.project.pass();
  });

  test("a key of a view does nothing while the question of `s` is open", async () => {
    const server = await _makeServer({ name: "factory-ui-question", tasks: ["FAC-1"], script: { plan: () => "hang" } });
    await server.startProject();
    view = await _open(server, 100, 20);
    await view.shows("the session of FAC-1", (text) => _row(text, "Running sessions", "FAC-1") !== undefined);

    view.keys.pressKey("s");
    view.keys.pressEnter();
    const question = await view.shows("the question", (text) => text.includes("Stop the polling loop"));
    expect(question).toContain("Running sessions 1");
    view.keys.pressEnter();
    view.keys.pressKey("n");
    const overview = await view.shows("the key line", (text) => text.includes("s: stop"));
    expect(overview).toContain("Running sessions 1");

    view.keys.pressEnter();
    await view.shows("the task view of FAC-1", (text) => text.split("\n")[1]?.startsWith("FAC-1  ") === true);
    expect(rig.orchestrator.state).toBe("running");
    rig.project.pass();
  });

  test("`p` of a stopped loop calls no server method and says how to start the loop", async () => {
    const server = await _makeServer({ name: "factory-ui-pause-stopped", tasks: [] });
    view = await _open(server, 100, 20);
    await view.shows("the stopped loop", (text) => _header(text).includes("loop stopped"));

    view.keys.pressKey("p");

    const frame = await view.shows("the message", (text) => text.includes("The polling loop is stopped."));
    expect(frame.split("\n").slice(-2)).toEqual([
      "The polling loop is stopped. Press s to start it.",
      "j k: move   Tab: next table   Enter: open   p: pause   s: start   q: quit",
    ]);
    expect(await rig.factoryEvents()).toEqual([]);
    rig.project.pass();
  });

  test("`q` ends the UI from the overview, from the task view, and from the question", async () => {
    const server = await _makeServer({ name: "factory-ui-quit", tasks: ["FAC-1"], script: { plan: () => "hang" } });
    await server.startProject();
    view = await _open(server, 100, 20);
    await view.shows("the session of FAC-1", (text) => _row(text, "Running sessions", "FAC-1") !== undefined);

    view.keys.pressKey("q");
    await until(() => view?.quits === 1, { ms: SCREEN_LIMIT_MS, what: "q in the overview ends the UI" });
    view.keys.pressEnter();
    await view.shows("the task view of FAC-1", (text) => text.split("\n")[1]?.startsWith("FAC-1  ") === true);
    view.keys.pressKey("q");
    await until(() => view?.quits === 2, { ms: SCREEN_LIMIT_MS, what: "q in the task view ends the UI" });
    view.keys.pressKey("s");
    await view.shows("the question", (text) => text.includes("Stop the polling loop"));
    view.keys.pressKey("q");
    await until(() => view?.quits === 3, { ms: SCREEN_LIMIT_MS, what: "q in the question ends the UI" });
    rig.project.pass();
  });
});

const CONTROL_CHARACTERS = /[\u0000-\u0009\u000b-\u001f\u007f-\u009f\u200e\u200f\u202a-\u202e\u2066-\u2069]/;

interface View extends Omit<Screen, "frame"> {
  readonly quits: number;
  shows(what: string, condition: (frame: string) => boolean): Promise<string>;
}

async function _makeServer(options: RigOptions): Promise<ProjectServer> {
  rig = await makeRig(options);
  return createProjectServer({ orchestrator: rig.orchestrator, taskDriver: rig.taskDriver, store: rig.store, config: rig.config });
}

async function _makeFourSessions(name: string): Promise<ProjectServer> {
  const server = await _makeServer({ name, tasks: ["FAC-1", "FAC-2", "FAC-3", "FAC-4", "FAC-5"], config: { slots: 4 }, script: { plan: () => "hang" } });
  await server.startProject();
  await until(async () => ["FAC-1", "FAC-3", "FAC-4", "FAC-5"].every((id) => rig.liveStatusOf(id) === "running"), {
    ms: SCREEN_LIMIT_MS,
    what: "the four sessions run",
  });
  return server;
}

async function _open(server: ProjectServer, width: number, height: number): Promise<View> {
  let quits = 0;
  const screen = await openScreen(<App server={server} project={rig.project.name} onQuit={() => quits++} />, { width, height });
  return {
    keys: screen.keys,
    resize: screen.resize,
    close: screen.close,
    get quits() {
      return quits;
    },
    async shows(what, condition) {
      let last = "";
      try {
        return await until(
          async () => {
            last = await screen.frame();
            return condition(last) ? last : null;
          },
          { ms: SCREEN_LIMIT_MS, what },
        );
      } catch (error) {
        rig.project.fail();
        throw new Error(`the screen did not show ${what} in ${SCREEN_LIMIT_MS} ms. The screen:\n${last}`, { cause: error });
      }
    },
  };
}

function _header(frame: string): string {
  return frame.split("\n")[0] ?? "";
}

function _table(frame: string, title: string): string[] {
  const lines = frame.split("\n");
  const start = lines.findIndex((line) => line.startsWith(`${title} `));
  if (start === -1) return [];
  const end = lines.findIndex((line, index) => index > start && !/^[> ] \S/.test(line));
  return lines.slice(start, end === -1 ? undefined : end);
}

function _row(frame: string, title: string, id: string): string[] | undefined {
  const line = _table(frame, title).find((candidate) => candidate.slice(2).startsWith(`${id} `));
  return line?.slice(2).split(/ {2,}/);
}

function _cursor(frame: string): { table: string; id: string } | undefined {
  for (const table of ["Running sessions", "Retry queue", "Blocked tasks", "Recent tasks"]) {
    const line = _table(frame, table).find((candidate) => candidate.startsWith("> "));
    if (line !== undefined) return { table, id: line.slice(2).split(" ")[0] ?? "" };
  }
  return undefined;
}

function _localClock(timestamp: string): string {
  return new Date(timestamp).toLocaleTimeString("en-GB", { hour12: false });
}
