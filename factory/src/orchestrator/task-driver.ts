import {
  type AgentEvent,
  type AgentSession,
  type Command,
  LaunchException,
  LEAD_AGENT,
  type Prompt,
  type Workspace,
} from "../agent-runner/types.ts";
import type { Config, ScheduleEntry, Spec } from "../config/types.ts";
import type { TaskHistoryStore } from "../storage/store.ts";
import { newTaskUpdate, readTaskThroughUpdateWithNoChange, STATUSES, type Status, type Task, type TrackerClient, TrackerError } from "../tracker/types.ts";
import { agentEventDto, type SessionFacts, sessionEventDto, taskEventDto } from "./dto.ts";
import { claimed, type LiveTaskEvent, next, type RetryLimits, shouldRetry } from "./live-task.ts";
import { type Branches, scheduledJobPrompt, taskPrompt } from "./prompt.ts";
import { type SessionInfo, taskInfos, withEvent, withNewSession } from "./task-info.ts";
import type { BlockedReason, LiveStatus, LiveTask, Runtime, ScheduleEntryName, TaskDriver, TaskId, TaskInfo } from "./types.ts";

export function createTaskDriver(deps: {
  config: Config;
  tracker: TrackerClient;
  runtime: Runtime;
  store: TaskHistoryStore;
}): TaskDriver {
  return new Driver(deps.config, deps.tracker, deps.runtime, deps.store);
}

class Driver implements TaskDriver {
  private readonly oneStepAtATime: OneStepAtATime;
  private readonly runs = new Map<TaskId | ScheduleEntryName, Run>();
  private readonly launching = new Map<TaskId | ScheduleEntryName, AbortController>();
  private readonly workspaces = new Map<TaskId, Workspace>();
  private readonly workspaceBeingRemoved = new Set<TaskId | ScheduleEntryName>();
  private readonly endedTasksWithTeardown = new Set<TaskId>();
  private readonly blocked = new Map<TaskId, BlockedReason>();
  private readonly sessionInfos = new Map<TaskId, SessionInfo>();
  private readonly scheduledJobs: { entry: ScheduleEntry; nextStartMs: number }[];
  private teardownsOneAtATime: Promise<void> = Promise.resolve();

  constructor(
    readonly config: Config,
    private readonly tracker: TrackerClient,
    private readonly runtime: Runtime,
    private readonly store: TaskHistoryStore,
  ) {
    const nowMs = Date.now();
    this.scheduledJobs = config.schedule.map((entry) => ({ entry, nextStartMs: nowMs + entry.everyMs }));
    this.oneStepAtATime = new OneStepAtATime(config, store);
  }

  get liveTasks(): ReadonlyMap<TaskId, LiveTask> {
    return this.oneStepAtATime.liveTasks;
  }

  get sessions(): ReadonlyMap<TaskId | ScheduleEntryName, AgentSession> {
    return new Map([...this.runs].map(([key, run]) => [key, run.session]));
  }

  async recover(): Promise<void> {
    await this.oneStepAtATime.run(async (step) => {
      for (const task of await this.tracker.getTasks("inProgress")) {
        if (this.isOwn(task) && !this.liveTasks.has(task.id)) step.set(task.id, claimed(task));
      }
    });
  }

  run(): Promise<boolean> {
    return this.oneStepAtATime.run(async (step) => {
      await this.checkEach(step);
      await this.removeWorkspaceOfEachEndedTask();
      this.retryEachDueTask(step);
      await this.claimReadyTasksIntoFreeSlots(step);
      this.launchEachClaimedTask();
    });
  }

  check(): Promise<boolean> {
    return this.oneStepAtATime.run((step) => this.checkEach(step));
  }

  async runSchedule(): Promise<void> {
    await this.oneStepAtATime.run(async () => {
      const nowMs = Date.now();
      for (const job of this.scheduledJobs) {
        const { entry } = job;
        const { name } = entry;
        const isDue = nowMs >= job.nextStartMs;
        const isBusy = this.launching.has(name) || this.runs.has(name) || this.workspaceBeingRemoved.has(name);
        if (!isDue || isBusy || this.slotsInUse() >= this.config.slots) continue;
        job.nextStartMs = nowMs + entry.everyMs;
        const launch = (shutdown: AbortSignal): Promise<void> => this.launchScheduled(entry, shutdown);
        this.launchOutsideSteps(name, launch, async (_step, failure) => {
          if (failure === null) return;
          this.runtime.trackerTools.closeAndForgetRequestedStatus({ scheduledJob: name });
          warn(`the scheduled job '${name}' did not start (${failure.reason}). Its next start is ${entry.everyMs} ms after this one`, failure);
        });
      }
    });
  }

  async listTasks(): Promise<TaskInfo[]> {
    const tasks: Task[] = [];
    for (const status of STATUSES) tasks.push(...(await this.tracker.getTasks(status)));
    return taskInfos(tasks, {
      liveTasks: this.liveTasks,
      blocked: this.blocked,
      sessions: this.sessionInfos,
      workspaces: this.workspaces,
    });
  }

  async shutdown(): Promise<void> {
    await this.oneStepAtATime.run(async (step) => {
      for (const shutdownDuringLaunch of this.launching.values()) shutdownDuringLaunch.abort();
      this.launching.clear();
      await Promise.all(
        [...this.runs].map(async ([key, run]) => {
          await this.stopSession(key, run, "the factory stops");
          if (this.isScheduled(key)) this.teardownOutsideSteps(key, workspaceKeyOfScheduleEntry(key));
          else if (run.end?.error === null) await this.finishStoppedTask(step, key);
        }),
      );
      for (const id of this.liveTasks.keys()) this.runtime.trackerTools.closeAndForgetRequestedStatus({ task: id });
      for (const { name } of this.config.schedule) this.runtime.trackerTools.closeAndForgetRequestedStatus({ scheduledJob: name });
      step.clear();
      this.workspaces.clear();
      this.blocked.clear();
      await this.teardownsOneAtATime;
    });
  }

  private retryEachDueTask(step: Step): void {
    const nowMs = Date.now();
    for (const [id, liveTask] of this.liveTasks) {
      if (shouldRetry(liveTask, nowMs)) step.apply(id, { type: "timePassed", nowMs });
    }
  }

  private launchEachClaimedTask(): void {
    for (const [id, liveTask] of this.liveTasks) {
      if (liveTask.status !== "claimed" || this.launching.has(id)) continue;
      this.blocked.delete(id);
      const launch = (shutdown: AbortSignal): Promise<void> => this.launch(liveTask.task, shutdown);
      this.launchOutsideSteps(id, launch, (step, failure) => this.afterLaunch(step, id, failure));
    }
  }

  private async claimReadyTasksIntoFreeSlots(step: Step): Promise<void> {
    let ready: Task[];
    let done: Set<string>;
    try {
      ready = await this.tracker.getTasks("ready");
      const hasDependency = ready.some((task) => task.dependsOn.length > 0);
      done = new Set(hasDependency ? (await this.tracker.getTasks("done")).map((task) => task.id) : []);
    } catch (error) {
      warn("cannot read the `ready` tasks. No task gets a claim before the next beat", error);
      return;
    }
    for (const id of this.blocked.keys()) if (!this.liveTasks.has(id)) this.blocked.delete(id);
    const hasWorkOfAnEarlierClaim = (taskId: TaskId): boolean => this.liveTasks.has(taskId) || this.workspaceBeingRemoved.has(taskId);
    for (const task of ready) {
      if (hasWorkOfAnEarlierClaim(task.id)) continue;
      if (!task.dependsOn.every((id) => done.has(id))) {
        this.blocked.set(task.id, "dependsOn");
      } else if (this.slotsInUse() >= this.config.slots) {
        this.blocked.set(task.id, "slots");
      } else {
        try {
          step.set(task.id, await this.claim(task));
        } catch (error) {
          warn(`cannot claim the task ${task.id}. The next beat claims it again`, error);
        }
      }
    }
  }

  private async removeWorkspaceOfEachEndedTask(): Promise<void> {
    let ended: Set<TaskId>;
    try {
      const tasks = [...(await this.tracker.getTasks("done")), ...(await this.tracker.getTasks("cancelled"))];
      ended = new Set(tasks.map((task) => task.id));
    } catch (error) {
      warn("cannot read the `done` and the `cancelled` tasks. No workspace of such a task gets a removal before the next beat", error);
      return;
    }
    for (const id of this.endedTasksWithTeardown) if (!ended.has(id)) this.endedTasksWithTeardown.delete(id);
    for (const id of ended) {
      if (this.liveTasks.has(id) || this.endedTasksWithTeardown.has(id) || this.workspaceBeingRemoved.has(id)) continue;
      this.endedTasksWithTeardown.add(id);
      this.teardownOutsideSteps(id, id);
    }
  }

  private async claim(task: Task): Promise<LiveTask> {
    return claimed(await this.tracker.updateTask(task.id, "inProgress", undefined, { ownerName: this.config.project }));
  }

  private async launch(task: Task, shutdown: AbortSignal): Promise<void> {
    const workspace = await this.prepare(task.id, shutdown);
    this.workspaces.set(task.id, workspace);
    const tools = [...this.config.agent.tools, this.runtime.trackerTools.open({ task: task.id })];
    const spec = { workspace: this.config.workspace, harness: this.config.harness, agent: { ...this.config.agent, tools } };
    await this.startSession(task.id, workspace, spec, taskPrompt(task, this.branchesOf(workspace)), shutdown);
  }

  private async launchScheduled(entry: ScheduleEntry, shutdown: AbortSignal): Promise<void> {
    const workspace = await this.prepare(workspaceKeyOfScheduleEntry(entry.name), shutdown);
    const tools = [...this.config.agent.tools, this.runtime.trackerTools.open({ scheduledJob: entry.name })];
    const agent = { ...this.config.agent, promptFile: entry.promptFile, tools };
    const spec = { workspace: this.config.workspace, harness: this.config.harness, agent };
    await this.startSession(entry.name, workspace, spec, scheduledJobPrompt(entry.name, this.branchesOf(workspace)), shutdown);
  }

  private async afterLaunch(step: Step, id: TaskId, failure: LaunchException | null): Promise<void> {
    if (failure === null) {
      step.apply(id, { type: "launched" });
    } else {
      step.apply(id, { type: "launchFailed", reason: failure.reason, error: failure.message, nowMs: Date.now() });
      if (failure.reason === "workspaceCapacity") this.blocked.set(id, "workspaceCapacity");
      else warn(`the launch of the task ${id} failed (${failure.reason}). ${this.consequenceOfFailure(id)}`, failure);
    }
    await this.checkOne(step, id);
  }

  private async checkEach(step: Step): Promise<void> {
    for (const id of [...this.liveTasks.keys()]) {
      const theEndOfTheLaunchDecidesTheNextStatus = this.launching.has(id);
      if (!theEndOfTheLaunchDecidesTheNextStatus) await this.checkOne(step, id);
    }
    for (const { name } of this.config.schedule) {
      const run = this.runs.get(name);
      if (!run?.end) continue;
      if (run.end.error !== null) warn(`the scheduled job '${name}' ended with an error`, run.end.error);
      await this.stopSession(name, run, "the session ended");
      this.runtime.trackerTools.closeAndForgetRequestedStatus({ scheduledJob: name });
      this.teardownOutsideSteps(name, workspaceKeyOfScheduleEntry(name));
    }
  }

  private async checkOne(step: Step, id: TaskId): Promise<void> {
    try {
      const current = await this.readTask(id);
      const run = this.runs.get(id);
      if (current === null || !this.isOwn(current)) {
        await this.endTakenTask(step, id, current, run);
        return;
      }
      step.refreshTask(id, current);
      if (run?.end) await this.endSession(step, id, run, run.end.error);
      if (this.liveTasks.get(id)?.status === "failed") await this.reportFailure(step, id);
    } catch (error) {
      warn(`cannot check the task ${id}. The next beat checks it again`, error);
    }
  }

  private async endTakenTask(step: Step, id: TaskId, current: Task | null, run: Run | undefined): Promise<void> {
    if (current === null) {
      console.warn(`task driver: the tracker no longer has the task ${id}. The task driver stops the work on it. Its workspace stays.`);
    }
    const reason =
      current === null
        ? "the tracker does not have the task"
        : `the task has the status '${current.status}' and the owner '${current.owner?.ownerName ?? ""}'`;
    if (run) await this.stopSession(id, run, reason);
    this.close(step, id, { type: "taskTaken" }, current?.status ?? null);
  }

  private async endSession(step: Step, id: TaskId, run: Run, error: string | null): Promise<void> {
    await run.session.close();
    if (error === null) {
      await this.finishTask(step, id);
      return;
    }
    this.runs.delete(id);
    this.runtime.trackerTools.closeAndForgetRequestedStatus({ task: id });
    step.apply(id, { type: "sessionErrored", error, nowMs: Date.now() });
    warn(`the session ${run.session.sessionId} of the task ${id} ended with an error. ${this.consequenceOfFailure(id)}`, error);
  }

  private async finishTask(step: Step, id: TaskId): Promise<void> {
    const status = this.runtime.trackerTools.requestedStatus(id) ?? "done";
    await this.tracker.updateTask(id, status);
    this.runs.delete(id);
    this.close(step, id, { type: "sessionFinished" }, status);
  }

  private async finishStoppedTask(step: Step, id: TaskId): Promise<void> {
    try {
      const current = await this.readTask(id);
      if (current !== null && this.isOwn(current)) await this.finishTask(step, id);
    } catch (error) {
      warn(`cannot write the status of the task ${id}, whose session ended with no error. The task stays \`inProgress\`, and the next start runs one more session for it`, error);
    }
  }

  private async reportFailure(step: Step, id: TaskId): Promise<void> {
    const { retries, error } = liveTaskOf(this.liveTasks, id);
    const comment =
      `Factory stopped the work on this task after ${retries + 1} attempt(s). The last error: ${error}\n\n` +
      "Correct the cause. Then move the task to `ready`.";
    await this.tracker.updateTask(id, "needsInput", [newTaskUpdate(comment)]);
    this.close(step, id, { type: "failureReported" }, "needsInput");
  }

  private close(step: Step, id: TaskId, event: LiveTaskEvent, status: Status | null): void {
    step.apply(id, event);
    this.runtime.trackerTools.closeAndForgetRequestedStatus({ task: id });
    this.workspaces.delete(id);
    this.blocked.delete(id);
    if (status === "done" || status === "cancelled") {
      this.endedTasksWithTeardown.add(id);
      this.teardownOutsideSteps(id, id);
    }
  }

  private async prepare(key: string, shutdown: AbortSignal): Promise<Workspace> {
    const workspace = await this.runtime.environment.prepare(key, this.config.workspace);
    await this.runToEnd(workspace, workspace.getWorkspaceHealthCommand(), "health command", shutdown);
    const { setupCommand } = this.config.workspace;
    if (setupCommand !== null) await this.runToEnd(workspace, workspace.setupCommand(setupCommand), "setup command", shutdown);
    return workspace;
  }

  private async runToEnd(workspace: Workspace, command: Command, name: string, shutdown: AbortSignal): Promise<void> {
    const connection = await this.runtime.environment.exec(workspace, command);
    void connection.writable.close().catch(() => {});
    // Do NOT cancel `readable`. The kernel ends a command that writes to a closed stream with SIGPIPE.
    const [end, log] = await Promise.all([connection.ended(), new Response(connection.log).text(), new Response(connection.readable).text()]);
    if (shutdown.aborted) throw stoppedDuringLaunch(workspace);
    if (end.exitCode !== 0) {
      const how = end.exitCode === null ? `the signal ${end.signal}` : `the status ${end.exitCode}`;
      throw new LaunchException("failed", `the ${name} of the workspace '${workspace.key}' ended with ${how}: ${log.trim()}`);
    }
  }

  private branchesOf(workspace: Workspace): Branches {
    return { own: workspace.branch, base: this.config.workspace.baseBranch };
  }

  private async startSession(key: TaskId | ScheduleEntryName, workspace: Workspace, spec: Spec, prompt: Prompt, shutdown: AbortSignal): Promise<void> {
    const session = await this.runtime.launch(spec, workspace);
    if (shutdown.aborted) {
      await session.close();
      throw stoppedDuringLaunch(workspace);
    }
    const { model } = spec.agent;
    const harness = spec.harness.type;
    const facts: SessionFacts = {
      factoryId: this.config.project,
      taskIdOrScheduleEntryName: key,
      sessionId: session.sessionId,
      workspaceKey: workspace.key,
      workspaceType: workspace.type,
      harness,
    };
    const info = withNewSession(this.sessionInfos.get(key), { sessionId: session.sessionId, harness, model });
    this.recordSessionInfoOfTask(key, info);
    const run: Run = {
      session,
      end: null,
      stream: this.readStream(key, facts, info, session.start(prompt)).then((end) => {
        run.end = end;
      }),
    };
    this.runs.set(key, run);
  }

  private async readStream(key: string, facts: SessionFacts, info: SessionInfo, stream: AsyncIterable<AgentEvent[]>): Promise<SessionEnd> {
    const modelOfAgent = new Map<string, string>();
    let end: SessionEnd = {
      error: `the stream of the session ${facts.sessionId} ended with no 'agentFinished' and no 'agentErrored' of the agent '${LEAD_AGENT}'`,
    };
    try {
      for await (const batch of stream) {
        for (const event of batch) {
          switch (event.type) {
            case "message":
            case "thought":
            case "toolCallStarted":
            case "toolCallFinished":
            case "planUpdated":
              continue;
          }
          info = withEvent(info, event);
          this.recordSessionInfoOfTask(key, info);
          await this.store.append(sessionEventDto(facts, event));
          if ("agent" in event) {
            if (event.type === "agentStarted") modelOfAgent.set(event.agent, event.model);
            await this.store.append(agentEventDto(facts, event, modelOfAgent.get(event.agent) ?? info.model));
          }
          if (event.type === "agentFinished" && event.agent === LEAD_AGENT) end = { error: null };
          if (event.type === "agentErrored" && event.agent === LEAD_AGENT) end = { error: event.error };
        }
      }
    } catch (error) {
      end = { error: `cannot read or store the events of the session ${facts.sessionId}: ${messageOf(error)}` };
    }
    return end;
  }

  private recordSessionInfoOfTask(key: TaskId | ScheduleEntryName, info: SessionInfo): void {
    if (!this.isScheduled(key)) this.sessionInfos.set(key, info);
  }

  private async stopSession(key: string, run: Run, reason: string): Promise<void> {
    const refused = (error: unknown): void => warn(`cannot stop the session ${run.session.sessionId} of '${key}'`, error);
    if (run.end === null) await run.session.cancel(reason).catch(refused);
    await run.session.close().catch(refused);
    await run.stream;
    this.runs.delete(key);
  }

  private teardownOutsideSteps(busyKey: TaskId | ScheduleEntryName, workspaceKey: string): void {
    this.workspaceBeingRemoved.add(busyKey);
    this.teardownsOneAtATime = this.teardownsOneAtATime
      .then(() => this.runtime.environment.teardown(workspaceKey, this.config.workspace))
      .catch((error: unknown) => warn(`cannot remove the workspace '${workspaceKey}'. The workspace stays`, error))
      .then(() => void this.workspaceBeingRemoved.delete(busyKey));
  }

  private launchOutsideSteps(
    key: TaskId | ScheduleEntryName,
    launch: (shutdown: AbortSignal) => Promise<void>,
    settle: (step: Step, failure: LaunchException | null) => Promise<void>,
  ): void {
    const shutdownDuringLaunch = new AbortController();
    this.launching.set(key, shutdownDuringLaunch);
    void launch(shutdownDuringLaunch.signal)
      .then(
        () => null,
        (error: unknown) => (error instanceof LaunchException ? error : new LaunchException("failed", messageOf(error), { cause: error })),
      )
      .then((failure) =>
        this.oneStepAtATime.run(async (step) => {
          if (shutdownDuringLaunch.signal.aborted) return;
          this.launching.delete(key);
          await settle(step, failure);
        }),
      )
      .catch((error: unknown) => warn(`the step after the launch of '${key}' failed`, error));
  }

  private async readTask(id: TaskId): Promise<Task | null> {
    try {
      return await readTaskThroughUpdateWithNoChange(this.tracker, id);
    } catch (error) {
      if (error instanceof TrackerError && error.kind === "notFound") return null;
      throw error;
    }
  }

  private isOwn(task: Task): boolean {
    return task.status === "inProgress" && task.owner?.ownerName === this.config.project;
  }

  private isScheduled(key: string): boolean {
    return this.config.schedule.some((entry) => entry.name === key);
  }

  private slotsInUse(): number {
    const tasks = [...this.liveTasks.values()].filter((liveTask) => liveTask.status !== "failed").length;
    const scheduled = this.config.schedule.filter(({ name }) => this.launching.has(name) || this.runs.has(name)).length;
    return tasks + scheduled;
  }

  private consequenceOfFailure(id: TaskId): string {
    const { status, nextAttempt } = liveTaskOf(this.liveTasks, id);
    return status === "awaitingRetry" ? `The next attempt is at ${nextAttempt}` : "The task moves to `needsInput`";
  }
}

class OneStepAtATime {
  private readonly writableLiveTasks = new Map<TaskId, LiveTask>();
  private lastStep: Promise<unknown> = Promise.resolve();

  constructor(
    private readonly config: Config,
    private readonly store: TaskHistoryStore,
  ) {}

  get liveTasks(): ReadonlyMap<TaskId, LiveTask> {
    return this.writableLiveTasks;
  }

  run(work: (step: Step) => Promise<void>): Promise<boolean> {
    const result = this.lastStep.then(async () => {
      const step = new Step(this.writableLiveTasks, this.config);
      try {
        await work(step);
      } finally {
        if (step.statusChanges.length > 0) await this.store.append(taskEventDto(this.config.project, step.statusChanges));
      }
      return step.changedALiveTask;
    });
    this.lastStep = result.catch(() => undefined);
    return result;
  }
}

class Step {
  readonly statusChanges: { taskId: TaskId; status: LiveStatus }[] = [];
  changedALiveTask = false;

  constructor(
    private readonly liveTasks: Map<TaskId, LiveTask>,
    private readonly retryLimits: RetryLimits,
  ) {}

  apply(id: TaskId, event: LiveTaskEvent): void {
    this.set(id, next(liveTaskOf(this.liveTasks, id), event, this.retryLimits));
  }

  set(id: TaskId, liveTask: LiveTask | null): void {
    const before = this.liveTasks.get(id);
    if (liveTask === before) return;
    this.changedALiveTask = true;
    if (liveTask === null) {
      this.liveTasks.delete(id);
      return;
    }
    this.liveTasks.set(id, liveTask);
    if (liveTask.status !== before?.status) this.statusChanges.push({ taskId: id, status: liveTask.status });
  }

  refreshTask(id: TaskId, task: Task): void {
    this.liveTasks.set(id, { ...liveTaskOf(this.liveTasks, id), task });
  }

  clear(): void {
    this.liveTasks.clear();
  }
}

interface Run {
  session: AgentSession;
  end: SessionEnd | null;
  stream: Promise<void>;
}

interface SessionEnd {
  error: string | null;
}

function liveTaskOf(liveTasks: ReadonlyMap<TaskId, LiveTask>, id: TaskId): LiveTask {
  const liveTask = liveTasks.get(id);
  if (liveTask === undefined) throw new Error(`the task ${id} is not a live task. The live tasks are: ${[...liveTasks.keys()].join(", ")}`);
  return liveTask;
}

function workspaceKeyOfScheduleEntry(name: ScheduleEntryName): string {
  return `schedule-${name}`;
}

function stoppedDuringLaunch(workspace: Workspace): LaunchException {
  return new LaunchException("failed", `the factory stopped during the launch in the workspace '${workspace.key}'`);
}

function warn(consequence: string, cause: unknown): void {
  console.warn(`task driver: ${consequence}. Cause: ${messageOf(cause)}`);
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
