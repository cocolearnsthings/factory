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
import type { Logger } from "../logger/types.ts";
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
  logger: Logger;
}): TaskDriver {
  return new Driver(deps.config, deps.tracker, deps.runtime, deps.store, deps.logger);
}

class Driver implements TaskDriver {
  private readonly oneStepAtATime: OneStepAtATime;
  private readonly runs = new Map<TaskId | ScheduleEntryName, Run>();
  private readonly launching = new Map<TaskId | ScheduleEntryName, AbortController>();
  private readonly workspaces = new Map<TaskId, Workspace>();
  private readonly workspaceBeingRemoved = new Set<TaskId | ScheduleEntryName>();
  private readonly blocked = new Map<TaskId, BlockedReason>();
  private readonly sessionInfos = new Map<TaskId | ScheduleEntryName, SessionInfo>();
  private readonly scheduledJobs: { entry: ScheduleEntry; nextStartMs: number }[];
  private teardownsOneAtATime: Promise<void> = Promise.resolve();

  constructor(
    readonly config: Config,
    private readonly tracker: TrackerClient,
    private readonly runtime: Runtime,
    private readonly store: TaskHistoryStore,
    private readonly logger: Logger,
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
          if (failure === null) {
            this.logger.emit("schedule.started", { job: name });
            return;
          }
          this.runtime.trackerTools.closeAndForgetRequestedStatus({ scheduledJob: name });
          this.logger.emit("schedule.failed", { job: name, error: failure.message });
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
          if (this.isScheduled(key)) this.teardownOutsideSteps(key, run.workspace);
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
      if (!shouldRetry(liveTask, nowMs)) continue;
      step.apply(id, { type: "timePassed", nowMs });
      this.logger.emit("task.retry.started", { task: id, retries: liveTaskOf(this.liveTasks, id).retries });
    }
  }

  private launchEachClaimedTask(): void {
    for (const [id, liveTask] of this.liveTasks) {
      if (liveTask.status !== "claimed" || this.launching.has(id)) continue;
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
      this.logger.emit("tracker.read.failed", { error: messageOf(error) });
      return;
    }
    const waiting = new Set<TaskId>();
    const hasWorkOfAnEarlierClaim = (taskId: TaskId): boolean => this.liveTasks.has(taskId) || this.workspaceBeingRemoved.has(taskId);
    for (const task of ready) {
      if (hasWorkOfAnEarlierClaim(task.id)) continue;
      if (!task.dependsOn.every((id) => done.has(id))) {
        this.setBlocked(task.id, "dependsOn");
        waiting.add(task.id);
      } else if (this.slotsInUse() >= this.config.slots) {
        this.setBlocked(task.id, "slots");
        waiting.add(task.id);
      } else {
        try {
          step.set(task.id, await this.claim(task));
          this.setBlocked(task.id, null);
          this.logger.emit("task.claimed", { task: task.id, freeSlots: this.config.slots - this.slotsInUse() });
        } catch (error) {
          this.logger.emit("task.claim.failed", { task: task.id, error: messageOf(error) });
        }
      }
    }
    for (const id of this.blocked.keys()) if (!this.liveTasks.has(id) && !waiting.has(id)) this.blocked.delete(id);
  }

  private setBlocked(id: TaskId, reason: BlockedReason | null): void {
    if (reason === null) {
      this.blocked.delete(id);
      return;
    }
    if (this.blocked.get(id) === reason) return;
    this.blocked.set(id, reason);
    this.logger.emit("task.blocked", { task: id, reason });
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
    const workspace = await this.prepare(`schedule-${entry.name}`, shutdown);
    const tools = [...this.config.agent.tools, this.runtime.trackerTools.open({ scheduledJob: entry.name })];
    const agent = { ...this.config.agent, promptFile: entry.promptFile, tools };
    const spec = { workspace: this.config.workspace, harness: this.config.harness, agent };
    await this.startSession(entry.name, workspace, spec, scheduledJobPrompt(entry.name, this.branchesOf(workspace)), shutdown);
  }

  private async afterLaunch(step: Step, id: TaskId, failure: LaunchException | null): Promise<void> {
    this.setBlocked(id, failure?.reason === "workspaceCapacity" ? "workspaceCapacity" : null);
    if (failure === null) {
      step.apply(id, { type: "launched" });
    } else {
      const { retries } = liveTaskOf(this.liveTasks, id);
      step.apply(id, { type: "launchFailed", reason: failure.reason, error: failure.message, nowMs: Date.now() });
      if (failure.reason !== "workspaceCapacity") {
        this.logger.emit("task.launch.failed", { task: id, reason: failure.reason, error: failure.message, retries });
        this.emitScheduledRetry(id, failure.reason);
      }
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
      if (run.end.error !== null) this.logger.emit("schedule.failed", { job: name, error: run.end.error });
      await this.stopSession(name, run, "the session ended");
      this.runtime.trackerTools.closeAndForgetRequestedStatus({ scheduledJob: name });
      this.teardownOutsideSteps(name, run.workspace);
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
      this.logger.emit("task.check.failed", { task: id, error: messageOf(error) });
    }
  }

  private async endTakenTask(step: Step, id: TaskId, current: Task | null, run: Run | undefined): Promise<void> {
    if (current === null) this.logger.emit("task.lost", { task: id });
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
    this.emitScheduledRetry(id, "sessionErrored");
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
      this.logger.emit("task.check.failed", { task: id, error: messageOf(error) });
    }
  }

  private async reportFailure(step: Step, id: TaskId): Promise<void> {
    const { retries, error } = liveTaskOf(this.liveTasks, id);
    const comment =
      `Factory stopped the work on this task after ${retries + 1} attempt(s). The last error: ${error}\n\n` +
      "Correct the cause. Then move the task to `ready`.";
    await this.tracker.updateTask(id, "needsInput", [newTaskUpdate(comment)]);
    this.logger.emit("task.failed", { task: id, error: error ?? "" });
    this.close(step, id, { type: "failureReported" }, "needsInput");
  }

  private close(step: Step, id: TaskId, event: LiveTaskEvent, status: Status | null): void {
    step.apply(id, event);
    this.logger.emit("task.closed", { task: id, status, reason: event.type });
    this.runtime.trackerTools.closeAndForgetRequestedStatus({ task: id });
    const workspace = this.workspaces.get(id);
    this.workspaces.delete(id);
    this.blocked.delete(id);
    if (workspace && (status === "done" || status === "cancelled")) this.teardownOutsideSteps(id, workspace);
  }

  private async prepare(key: string, shutdown: AbortSignal): Promise<Workspace> {
    const workspace = await this.runtime.environment.prepare(key, this.config.workspace);
    await this.runToEnd(key, workspace, workspace.getWorkspaceHealthCommand(), "health", shutdown);
    const { setupCommand } = this.config.workspace;
    if (setupCommand !== null) await this.runToEnd(key, workspace, workspace.setupCommand(setupCommand), "setup", shutdown);
    return workspace;
  }

  private async runToEnd(key: string, workspace: Workspace, command: Command, name: "health" | "setup", shutdown: AbortSignal): Promise<void> {
    const startMs = performance.now();
    const connection = await this.runtime.environment.exec(workspace, command);
    void connection.writable.close().catch(() => {});
    // Do NOT cancel `readable`. The kernel ends a command that writes to a closed stream with SIGPIPE.
    const [end, log] = await Promise.all([connection.ended(), new Response(connection.log).text(), new Response(connection.readable).text()]);
    if (shutdown.aborted) throw stoppedDuringLaunch(workspace);
    const facts = { task: key, workspace: workspace.key, name, durationMs: Math.round(performance.now() - startMs) };
    if (end.exitCode !== 0) {
      const lastCharsOfTheOutputInTheLog = 2000;
      const outputTail = log.trim().slice(-lastCharsOfTheOutputInTheLog);
      this.logger.emit("workspace.command.failed", { ...facts, exitCode: end.exitCode, signal: end.signal, outputTail });
      const how = end.exitCode === null ? `the signal ${end.signal}` : `the status ${end.exitCode}`;
      throw new LaunchException("failed", `the ${name} command of the workspace '${workspace.key}' ended with ${how}: ${log.trim()}`);
    }
    this.logger.emit("workspace.command.finished", { ...facts, exitCode: end.exitCode });
  }

  private branchesOf(workspace: Workspace): Branches {
    return { own: workspace.branch, base: this.config.workspace.baseBranch };
  }

  private async startSession(key: TaskId | ScheduleEntryName, workspace: Workspace, spec: Spec, prompt: Prompt, shutdown: AbortSignal): Promise<void> {
    const { model } = spec.agent;
    const harness = spec.harness.type;
    const startMs = performance.now();
    const session = await this.runtime.launch(spec, workspace, key).catch((error: unknown) => {
      const reason = error instanceof LaunchException ? error.reason : "failed";
      this.logger.emit("session.start.failed", { task: key, harness, reason, error: messageOf(error) });
      throw error;
    });
    if (shutdown.aborted) {
      await session.close();
      throw stoppedDuringLaunch(workspace);
    }
    this.logger.emit("session.started", {
      task: key,
      session: session.sessionId,
      workspace: workspace.key,
      harness,
      model,
      durationMs: Math.round(performance.now() - startMs),
    });
    const facts: SessionFacts = {
      factoryId: this.config.project,
      taskIdOrScheduleEntryName: key,
      sessionId: session.sessionId,
      workspaceKey: workspace.key,
      workspaceType: workspace.type,
      harness,
    };
    const info = withNewSession(this.sessionInfos.get(key), { sessionId: session.sessionId, harness, model });
    this.sessionInfos.set(key, info);
    const run: Run = {
      workspace,
      session,
      end: null,
      stopRequested: false,
      stream: this.readStream(key, facts, info, session.start(prompt), () => run.stopRequested).then((end) => {
        run.end = end;
      }),
    };
    this.runs.set(key, run);
  }

  private async readStream(
    key: string,
    facts: SessionFacts,
    info: SessionInfo,
    stream: AsyncIterable<AgentEvent[]>,
    factoryStoppedTheSession: () => boolean,
  ): Promise<SessionEnd> {
    const modelOfAgent = new Map<string, string>();
    const log = { task: key, session: facts.sessionId };
    const startMs = performance.now();
    let turnStartMs = startMs;
    const total = { turns: 0, tokensIn: 0, tokensOut: 0, costUsd: null as number | null };
    const failedOrStopped = (error: string): SessionEnd => ({ error, outcome: factoryStoppedTheSession() ? "stopped" : "errored" });
    let end: SessionEnd | null = null;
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
          switch (event.type) {
            case "turnStarted":
              turnStartMs = performance.now();
              break;
            case "turnCompleted": {
              const { stopReason, tokensIn, tokensOut, costUsd } = event;
              total.turns += 1;
              total.tokensIn += tokensIn;
              total.tokensOut += tokensOut;
              if (costUsd !== null) total.costUsd = (total.costUsd ?? 0) + costUsd;
              const durationMs = Math.round(performance.now() - turnStartMs);
              this.logger.emit("session.turn.completed", {
                ...log,
                harness: facts.harness,
                model: info.model,
                stopReason,
                tokensIn,
                tokensOut,
                costUsd,
                durationMs,
              });
              break;
            }
          }
          if ("agent" in event && event.agent !== LEAD_AGENT) {
            if (event.type === "agentStarted") this.logger.emit("agent.started", { ...log, agent: event.agent });
            if (event.type === "agentFinished") this.logger.emit("agent.finished", { ...log, agent: event.agent });
            if (event.type === "agentErrored") this.logger.emit("agent.errored", { ...log, agent: event.agent, error: event.error });
          }
          if ("agent" in event && event.agent === LEAD_AGENT && end === null) {
            if (event.type === "agentFinished") end = { error: null, outcome: "finished" };
            if (event.type === "agentErrored") end = failedOrStopped(event.error);
          }
          info = withEvent(info, event);
          this.sessionInfos.set(key, info);
          await this.store.append(sessionEventDto(facts, event));
          if ("agent" in event) {
            if (event.type === "agentStarted") modelOfAgent.set(event.agent, event.model);
            await this.store.append(agentEventDto(facts, event, modelOfAgent.get(event.agent) ?? info.model));
          }
        }
      }
      end ??= failedOrStopped(
        `the stream of the session ${facts.sessionId} ended with no 'agentFinished' and no 'agentErrored' of the agent '${LEAD_AGENT}'`,
      );
    } catch (error) {
      end = failedOrStopped(`cannot read or store the events of the session ${facts.sessionId}: ${messageOf(error)}`);
    }
    this.logger.emit("session.ended", { ...log, harness: facts.harness, ...end, ...total, durationMs: Math.round(performance.now() - startMs) });
    return end;
  }

  private async stopSession(key: string, run: Run, reason: string): Promise<void> {
    const refused = (error: unknown): void =>
      this.logger.emit("session.stop.failed", { task: key, session: run.session.sessionId, error: messageOf(error) });
    if (run.end === null) {
      run.stopRequested = true;
      await run.session.cancel(reason).catch(refused);
    }
    await run.session.close().catch(refused);
    await run.stream;
    this.runs.delete(key);
  }

  private teardownOutsideSteps(key: TaskId | ScheduleEntryName, workspace: Workspace): void {
    this.workspaceBeingRemoved.add(key);
    this.teardownsOneAtATime = this.teardownsOneAtATime
      .then(() => this.runtime.environment.teardown(workspace))
      .catch((error: unknown) =>
        this.logger.emit("workspace.remove.failed", { task: key, workspace: workspace.key, error: messageOf(error) }),
      )
      .then(() => void this.workspaceBeingRemoved.delete(key));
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
      .catch((error: unknown) => this.logger.emit("task.check.failed", { task: key, error: messageOf(error) }));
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

  private emitScheduledRetry(id: TaskId, reason: string): void {
    const { status, retries, nextAttempt } = liveTaskOf(this.liveTasks, id);
    if (status === "awaitingRetry" && nextAttempt !== undefined) {
      this.logger.emit("task.retry.scheduled", { task: id, reason, retries, nextAttempt });
    }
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
  workspace: Workspace;
  session: AgentSession;
  end: SessionEnd | null;
  stopRequested: boolean;
  stream: Promise<void>;
}

interface SessionEnd {
  error: string | null;
  outcome: "finished" | "errored" | "stopped";
}

function liveTaskOf(liveTasks: ReadonlyMap<TaskId, LiveTask>, id: TaskId): LiveTask {
  const liveTask = liveTasks.get(id);
  if (liveTask === undefined) throw new Error(`the task ${id} is not a live task. The live tasks are: ${[...liveTasks.keys()].join(", ")}`);
  return liveTask;
}

function stoppedDuringLaunch(workspace: Workspace): LaunchException {
  return new LaunchException("failed", `the factory stopped during the launch in the workspace '${workspace.key}'`);
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
