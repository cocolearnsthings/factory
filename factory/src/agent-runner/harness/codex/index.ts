import { type HarnessAdapter, LaunchException } from "../../types.ts";
import { threadStart } from "./protocol.ts";
import { CodexSession } from "./session.ts";

export const codexAdapter: HarnessAdapter = {
  async launch({ spec, workspace, instructions, exec, task, logger }) {
    const command = workspace.startHarnessCommand(spec);
    if (command.argv.length === 0) {
      throw new LaunchException(
        "failed",
        `the harness command of the workspace '${workspace.key}' is empty; give the program in 'harness.command', for example [codex, app-server]`,
      );
    }
    const thread = threadStart(workspace.workingDir, spec.agent, instructions);
    return CodexSession.open(await exec(command), thread, ANSWER_LIMIT_MS, { task, logger });
  },
};

const ANSWER_LIMIT_MS = 60_000;
