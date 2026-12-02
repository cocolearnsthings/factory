import { isAbsolute } from "node:path";

export interface Config {
  project: string;
  projectDir: AbsolutePath;
  stateDir: AbsolutePath;
  slots: number;
  pollIntervalMs: number;
  maxRetries: number;
  retryDelayMs: number;
  tracker: TrackerConfig;
  workspace: WorkspaceSpec;
  harness: HarnessSpec;
  agent: AgentSpec;
  workspaceFiles: WorkspaceFiles;
  schedule: ScheduleEntry[];
}

export interface TrackerConfig { dir: string; idPrefix: string }

/**
 * `repo` of a `worktree` is the absolute path of a repository on this machine.
 * `repo` of a `devbox` is the absolute path of a repository on each devbox.
 * Each agent on a devbox starts in it.
 * `coderUrl` is the address of the Coder deployment that owns the devboxes.
 * `baseBranch` is a branch of the remote `origin` of `repo`. The branch of
 * each workspace starts from it. `setupCommand` runs in each workspace before
 * each session, and `null` runs no command.
 */
export type WorkspaceSpec =
  | { type: 'worktree'; repo: string; baseBranch: string; setupCommand: string[] | null; root: string }
  | { type: 'devbox'; coderUrl: string; repo: string; baseBranch: string; setupCommand: string[] | null; template: string; preset: string; maxWorkspaces: number; poolSize: number };

export type HarnessType = 'claude' | 'codex';
export interface HarnessSpec { type: HarnessType; command: string[] }

/**
 * `autoCompactTokens` is the context size, in tokens, at which the harness
 * compacts the context of an agent into a summary.
 */
export interface AgentSpec { model: string; promptFile: string; autoCompactTokens: number; tools: McpHttpServer[] }
export interface McpHttpServer { name: string; url: string; headers: Record<string, string> }

/**
 * The files that Factory copies into `.claude/` of each workspace of the
 * `claude` harness. A blueprint and an agent are one Markdown file each. A
 * skill is a directory that holds `SKILL.md`.
 */
export interface WorkspaceFiles { blueprints: string[]; agents: string[]; skills: string[] }

export interface ScheduleEntry { name: string; everyMs: number; promptFile: string }

export const PATH_PART_PATTERN = directoryNameAndGitBranchPartAndCommandArgument();

export type AbsolutePath = string & { readonly __brand: 'AbsolutePath' };
export function absolutePath(path: string): AbsolutePath {
  if (!isAbsolute(path)) throw new Error(`absolutePath: '${path}' is not an absolute path. Give a path that starts with '/'.`);
  return path as AbsolutePath;
}

export interface Spec { workspace: WorkspaceSpec; harness: HarnessSpec; agent: AgentSpec }

function directoryNameAndGitBranchPartAndCommandArgument(): RegExp {
  const staysBelowItsRootAndGitAcceptsItInABranch = "(?!.*\\.\\.)";
  const gitAcceptsTheEndInABranch = "(?!.*\\.$)(?!.*\\.lock$)";
  const notAnOptionAndNotAHiddenFile = "[A-Za-z0-9]";
  const noSlashNoSpaceNoControlNoShellCharacter = "[A-Za-z0-9._-]*";
  return new RegExp(`^${staysBelowItsRootAndGitAcceptsItInABranch}${gitAcceptsTheEndInABranch}${notAnOptionAndNotAHiddenFile}${noSlashNoSpaceNoControlNoShellCharacter}$`);
}
