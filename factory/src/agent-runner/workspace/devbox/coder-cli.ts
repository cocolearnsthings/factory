import { z } from "zod";
import { LaunchException } from "../../types.ts";

export interface CoderDevbox {
  name: string;
  status: string;
}

export function listArgs(): string[] {
  return ["list", "--output", "json"];
}

export function parseDevboxList(stdout: string): CoderDevbox[] {
  const listSchema = z.array(z.object({ name: z.string(), latest_build: z.object({ status: z.string() }) }));
  const unexpected = (detail: string): LaunchException =>
    new LaunchException(
      "failed",
      "'coder list --output json' gave an output that is not a JSON list of devboxes with the fields 'name' and " +
        `'latest_build.status': ${detail}`,
    );
  let json: unknown;
  try {
    json = JSON.parse(stdout);
  } catch (error) {
    throw unexpected(error instanceof Error ? error.message : String(error));
  }
  const parsed = listSchema.safeParse(json);
  if (!parsed.success) {
    throw unexpected(parsed.error.issues.map((issue) => `${issue.path.join(".")}: ${issue.message}`).join("; "));
  }
  return parsed.data.map(({ name, latest_build }) => ({ name, status: latest_build.status }));
}

export function createArgs(name: string, template: string, preset: string): string[] {
  const optionAndValueInOneArgument = (option: string, value: string): string => `--${option}=${value}`;
  return [
    "create",
    optionAndValueInOneArgument("template", template),
    optionAndValueInOneArgument("preset", preset),
    "--use-parameter-defaults",
    "--yes",
    name,
  ];
}

export function startArgs(name: string): string[] {
  return ["start", "--yes", name];
}

export function stopArgs(name: string): string[] {
  return ["stop", "--yes", name];
}

export function deleteArgs(name: string): string[] {
  return ["delete", "--yes", name];
}

export function waitReadyArgs(name: string): string[] {
  return ["ssh", "--wait=yes", "--disable-autostart", name, "--", "true"];
}

/**
 * The remote command connects to each port of `loopbackPortsOfThisMachine` at
 * `127.0.0.1` on the devbox, and reaches the same port of `127.0.0.1` on this
 * machine.
 */
export function sshArgs(name: string, remote: string, loopbackPortsOfThisMachine: readonly number[]): string[] {
  const samePortOnBothMachines = (port: number): string => `--remote-forward=${port}:127.0.0.1:${port}`;
  return ["ssh", "--wait=no", "--disable-autostart", ...loopbackPortsOfThisMachine.map(samePortOnBothMachines), name, "--", remote];
}
