import { readFile } from "node:fs/promises";
import type { HarnessType, WorkspaceFiles } from "../config/types.ts";
import type { Logger } from "../logger/types.ts";
import { type HarnessAdapter, LaunchException, type Launcher, type WorkspaceEnvironment } from "./types.ts";

/** Each failure of the launcher is a `LaunchException`. */
export function createLauncher(
  environment: WorkspaceEnvironment,
  adapters: Record<HarnessType, HarnessAdapter>,
  workspaceFiles: WorkspaceFiles,
  logger: Logger,
): Launcher {
  return async (spec, workspace, task) => {
    const { promptFile } = spec.agent;
    const instructions = await readFile(promptFile, "utf8").catch((error: unknown) => {
      throw new LaunchException("failed", `cannot read the prompt file '${promptFile}' of the agent: ${reasonOf(error)}`, {
        cause: error,
      });
    });
    try {
      return await adapters[spec.harness.type].launch({
        spec,
        workspace,
        instructions,
        workspaceFiles,
        exec: (command) => environment.exec(workspace, command),
        task,
        logger,
      });
    } catch (error) {
      if (error instanceof LaunchException) throw error;
      throw new LaunchException(
        "failed",
        `cannot start the harness '${spec.harness.type}' in the workspace '${workspace.key}': ${reasonOf(error)}`,
        { cause: error },
      );
    }
  };
}

function reasonOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
