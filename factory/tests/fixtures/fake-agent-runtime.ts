import { mkdirSync, mkdtempSync } from "node:fs";
import { rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  type AgentEvent,
  type AgentSession,
  LaunchException,
  LEAD_AGENT,
  type Prompt,
  type TrackerToolSession,
  type Workspace,
} from "../../src/agent-runner/types.ts";
import { workspaceKey } from "../../src/agent-runner/workspace/key.ts";
import { startLocalProcess } from "../../src/agent-runner/workspace/local-process.ts";
import { absolutePath, type Spec } from "../../src/config/types.ts";
import type { Runtime } from "../../src/orchestrator/types.ts";

export type FixturePlan =
  | "finish"
  | "failPrepare"
  | "fullCapacity"
  | "unhealthy"
  | "failLaunch"
  | "missingHarness"
  | "failRun"
  | "hang"
  | "hangPrepare";

export interface FixtureScript {
  plan?: (key: string, attempt: number) => FixturePlan;
  events?: (key: string) => AgentEvent[][];
  root?: string;
}

export interface FakeAgentRuntime {
  runtime: Runtime;
  root: string;
  emit(key: string, batch: AgentEvent[]): void;
  finish(key: string): void;
  fail(key: string, error: string): void;
  calls: ReadonlyArray<FixtureCall>;
}

export interface FixtureCall {
  op: "setup" | "prepare" | "exec" | "teardown" | "launch" | "start" | "cancel" | "close" | "toolsOpen" | "toolsClose";
  key: string;
  spec?: Spec;
  prompt?: Prompt;
}

export function makeFakeAgentRuntime(script: FixtureScript = {}): FakeAgentRuntime {
  const root = script.root ?? mkdtempSync(join(tmpdir(), "factory-fake-agent-runtime-"));
  const calls: FixtureCall[] = [];
  const attemptCountOfKey = new Map<string, number>();
  const planOfPreparedWorkspace = new Map<string, FixturePlan>();
  const hanging = new Map<string, HangingSession>();

  const planOfNextAttempt = (key: string): FixturePlan => {
    const attempt = (attemptCountOfKey.get(key) ?? 0) + 1;
    attemptCountOfKey.set(key, attempt);
    return script.plan?.(key, attempt) ?? "finish";
  };
  const hangingSession = (key: string): HangingSession => {
    const session = hanging.get(key);
    if (session === undefined) {
      const keys = [...hanging.keys()].join(", ") || "none";
      throw new Error(`fake agent runtime: no session of the key '${key}' waits. The keys with a session that waits: ${keys}`);
    }
    return session;
  };

  const runtime: Runtime = {
    environment: {
      async setup() {
        calls.push({ op: "setup", key: "" });
        mkdirSync(root, { recursive: true });
      },

      async prepare(text) {
        const key = workspaceKey(text);
        calls.push({ op: "prepare", key });
        const plan = planOfNextAttempt(key);
        if (plan === "failPrepare") throw new LaunchException("failed", `fake agent runtime: cannot prepare the workspace '${key}'`);
        if (plan === "fullCapacity") {
          throw new LaunchException("workspaceCapacity", `fake agent runtime: no free workspace for '${key}'`);
        }
        if (plan === "hangPrepare") return new Promise<Workspace>(() => {});
        planOfPreparedWorkspace.set(key, plan);
        const workingDir = absolutePath(join(root, key));
        mkdirSync(workingDir, { recursive: true });
        const env = { PATH: process.env.PATH ?? "" };
        return {
          type: "worktree",
          key,
          branch: `factory/${key}`,
          workingDir,
          startHarnessCommand: (spec) => ({ argv: spec.harness.command, cwd: workingDir, entireEnv: env, timeoutMs: null, loopbackPortsOfFactoryMachine: [] }),
          getWorkspaceHealthCommand: () => ({
            argv: plan === "unhealthy" ? UNHEALTHY_COMMAND : healthyCommandThatWritesToStdout(workingDir),
            cwd: workingDir,
            entireEnv: env,
            timeoutMs: 10_000,
            loopbackPortsOfFactoryMachine: [],
          }),
          setupCommand: (argv) => ({ argv, cwd: workingDir, entireEnv: env, timeoutMs: 10_000, loopbackPortsOfFactoryMachine: [] }),
        };
      },

      async exec(workspace, command) {
        calls.push({ op: "exec", key: workspace.key });
        return startLocalProcess(command);
      },

      async teardown(text) {
        const key = workspaceKey(text);
        calls.push({ op: "teardown", key });
        await rm(join(root, key), { recursive: true, force: true });
      },
    },

    async launch(spec, workspace) {
      const { key } = workspace;
      calls.push({ op: "launch", key, spec });
      const planOfPrepare = planOfPreparedWorkspace.get(key);
      planOfPreparedWorkspace.delete(key);
      const isWorkspaceOfADifferentEnvironment = planOfPrepare === undefined;
      const plan = isWorkspaceOfADifferentEnvironment ? planOfNextAttempt(key) : planOfPrepare;
      if (plan === "failLaunch") {
        throw new LaunchException("failed", `fake agent runtime: cannot launch the harness in the workspace '${key}'`);
      }
      if (plan === "missingHarness") {
        const program = spec.harness.command[0];
        throw new LaunchException(
          "harnessMissing",
          `cannot start the program '${program}' in '${workspace.workingDir}': fake agent runtime: the program does not exist`,
        );
      }
      if (plan !== "finish" && plan !== "failRun" && plan !== "hang") {
        throw new Error(
          `fake agent runtime: the plan '${plan}' of the key '${key}' acts in \`prepare\` of the fixture environment, ` +
            "and this launch got a workspace of a different environment. The plans for such a launch are: " +
            "finish, failLaunch, missingHarness, failRun, hang.",
        );
      }
      return makeSession(key, plan, spec);
    },

    trackerTools: {
      open(session) {
        calls.push({ op: "toolsOpen", key: taskIdOrScheduledJobName(session) });
        return { name: "tracker", url: "http://127.0.0.1:9/fake-agent-runtime", headers: {} };
      },
      requestedStatus: () => null,
      closeAndForgetRequestedStatus(session) {
        calls.push({ op: "toolsClose", key: taskIdOrScheduledJobName(session) });
      },
    },
  };

  return {
    runtime,
    root,
    calls,
    emit: (key, batch) => hangingSession(key).give(batch),
    finish: (key) => hangingSession(key).end({ type: "agentFinished", agent: LEAD_AGENT, result: null }),
    fail: (key, error) => hangingSession(key).end({ type: "agentErrored", agent: LEAD_AGENT, error }),
  };

  function makeSession(key: string, plan: "finish" | "failRun" | "hang", spec: Spec): AgentSession {
    const batches: AgentEvent[][] = [];
    let hasEnded = false;
    let wake = (): void => {};
    const give = (batch: AgentEvent[]): void => {
      batches.push(batch);
      wake();
    };
    const end = (last: AgentEvent): void => {
      if (hasEnded) return;
      hasEnded = true;
      hanging.delete(key);
      give([last]);
    };
    if (plan === "hang") hanging.set(key, { give, end });

    return {
      sessionId: crypto.randomUUID(),
      async *start(prompt) {
        calls.push({ op: "start", key, prompt });
        yield [{ type: "agentStarted", agent: LEAD_AGENT, model: spec.agent.model }];
        yield* script.events?.(key) ?? [[{ type: "turnStarted" }], [{ type: "turnCompleted", stopReason: "completed", tokensIn: 10, tokensOut: 5, costUsd: null }]];
        if (plan === "finish") end({ type: "agentFinished", agent: LEAD_AGENT, result: null });
        if (plan === "failRun") end({ type: "agentErrored", agent: LEAD_AGENT, error: `fake agent runtime: the agent of '${key}' failed` });
        for (;;) {
          while (batches.length > 0) yield batches.shift() as AgentEvent[];
          if (hasEnded) return;
          await new Promise<void>((resolve) => {
            wake = resolve;
          });
        }
      },
      async cancel(reason) {
        calls.push({ op: "cancel", key });
        end({ type: "agentErrored", agent: LEAD_AGENT, error: `the session was cancelled: ${reason}` });
      },
      async close() {
        calls.push({ op: "close", key });
        end({ type: "agentErrored", agent: LEAD_AGENT, error: "the session closed before the agent finished" });
      },
    };
  }
}

const UNHEALTHY_COMMAND = ["sh", "-c", "echo 'fake agent runtime: the workspace is not usable' >&2; exit 1"];

function healthyCommandThatWritesToStdout(workingDir: string): string[] {
  return ["sh", "-c", 'test -d "$1" && echo true', "sh", workingDir];
}

function taskIdOrScheduledJobName(session: TrackerToolSession): string {
  return "task" in session ? session.task : session.scheduledJob;
}

interface HangingSession {
  give(batch: AgentEvent[]): void;
  end(last: AgentEvent): void;
}
