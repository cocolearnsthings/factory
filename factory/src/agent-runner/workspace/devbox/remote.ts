import { LaunchException } from "../../types.ts";

export interface ExecWithEnvOnStdin {
  command: string;
  envLineForStdin: string;
}

export function execCommandWithEnvOnStdin(
  execId: string,
  cwd: string,
  env: Readonly<Record<string, string>>,
  argv: readonly string[],
): ExecWithEnvOnStdin {
  const invalid = Object.keys(env).find((name) => !/^[A-Za-z_][A-Za-z0-9_]*$/.test(name));
  if (invalid !== undefined) {
    throw new LaunchException(
      "failed",
      `cannot give the variable '${invalid}' to a command on a devbox. A variable name has only letters, digits, ` +
        "and '_', and its first character is not a digit.",
    );
  }
  const exports = Object.entries(env).map(([name, value]) => `export ${name}=${quote(value)}`);
  const noEnvLine = "the command got no line with its variables on stdin";
  const readEnvLineAndLeaveRestOfStdinToProgram =
    `{ IFS= read -r envLine || { printf '%s\\n' ${quote(noEnvLine)} >&2; exit 1; }; } && ` +
    'exports=$(printf %s "$envLine" | base64 -d) && eval "$exports"';
  const exportMarkerLastSoThatNoVariableReplacesIt = `export ${MARKER}=${quote(execId)}`;
  return {
    command: asOneStringForCoderSsh(
      [
        readEnvLineAndLeaveRestOfStdinToProgram,
        exportMarkerLastSoThatNoVariableReplacesIt,
        `cd -- ${quote(cwd)}`,
        `exec -- ${argv.map(quote).join(" ")}`,
      ].join(" && "),
    ),
    envLineForStdin: `${Buffer.from(exports.join("\n")).toString("base64")}\n`,
  };
}

export function killCommand(execId: string): string {
  return killEachProcessWithMarker(`^${MARKER}=${execId}$`);
}

export function killEachCommand(): string {
  return killEachProcessWithMarker(`^${MARKER}=`);
}

export const BRANCH_ABSENT_STATUS = 17;

export function branchCheckCommand(repo: string, branch: string): string {
  const notARepository =
    `the path '${repo}' on the devbox is not the top directory of a git repository. Set \`workspace.repo\` in ` +
    "factory.yaml to the absolute path of the repository on a devbox of the template.";
  const isTopDirectoryOfRepository =
    'test "$(git rev-parse --is-inside-work-tree 2>/dev/null)$(git rev-parse --show-cdup 2>/dev/null)" = true';
  return asOneStringForCoderSsh(
    [
      `cd -- ${quote(repo)} 2>/dev/null && ${isTopDirectoryOfRepository} || { printf '%s\\n' ${quote(notARepository)} >&2; exit 1; };`,
      `git show-ref --verify --quiet -- ${quote(`refs/heads/${branch}`)} || exit ${BRANCH_ABSENT_STATUS}`,
    ].join(" "),
  );
}

export function makeBranchCommand(repo: string, baseBranch: string, branch: string): string {
  const baseBranchOfOrigin = `refs/remotes/origin/${baseBranch}`;
  const checkoutLastBecauseTheBranchIsTheMarkOfAFinishedPrepare = `git checkout --quiet --no-track -b ${quote(branch)} ${quote(baseBranchOfOrigin)}`;
  return asOneStringForCoderSsh(
    [
      `cd -- ${quote(repo)} &&`,
      `git fetch --quiet origin ${quote(`+refs/heads/${baseBranch}:${baseBranchOfOrigin}`)} &&`,
      checkoutLastBecauseTheBranchIsTheMarkOfAFinishedPrepare,
    ].join(" "),
  );
}

export interface ResetStep {
  purpose: string;
  command: string;
}

export function stepsThatDiscardRepoChangesAndDeleteHomeFiles(repo: string): ResetStep[] {
  const homeOrFailBecauseAnEmptyHomeGivesPathsBelowRoot = "${HOME:?}";
  const inHome = (...paths: string[]): string =>
    paths.map((path) => `"${homeOrFailBecauseAnEmptyHomeGivesPathsBelowRoot}/${path}"`).join(" ");
  const stopRebaseBecauseCheckoutKeepsItsState = "{ git rebase --quit 2>/dev/null || true; }";
  const deleteUntrackedFilesAndNestedRepositoriesAndKeepIgnoredFiles = "-ffd";
  return [
    { purpose: "stop each process of a command", command: killEachCommand() },
    {
      purpose: "discard each change in the repository and delete the branch of each key",
      command: asOneStringForCoderSsh(
        [
          `cd -- ${quote(repo)} &&`,
          `${stopRebaseBecauseCheckoutKeepsItsState} &&`,
          "git checkout --quiet --force --detach &&",
          `git clean --quiet ${deleteUntrackedFilesAndNestedRepositoriesAndKeepIgnoredFiles} &&`,
          `git for-each-ref --format='delete %(refname)' ${quote(`refs/heads/${BRANCH_PREFIX}`)} | git update-ref --stdin`,
        ].join(" "),
      ),
    },
    {
      purpose: "delete the session files and the history files of the harness",
      command: asOneStringForCoderSsh(
        `rm -rf -- ${inHome(".claude/projects", ".claude/history.jsonl", ".codex/sessions", ".codex/history.jsonl")}`,
      ),
    },
    {
      purpose: "delete the shell history and the credentials that the agent wrote",
      command: asOneStringForCoderSsh(
        `rm -rf -- ${inHome(".bash_history", ".zsh_history", ".git-credentials", ".netrc", ".aws")}`,
      ),
    },
  ];
}

export const BRANCH_PREFIX = "factory/";

const MARKER = "FACTORY_EXEC";

function killEachProcessWithMarker(markerPattern: string): string {
  const passesBecauseAKilledProcessStaysInProcForAShortTime = [1, 2, 3, 4, 5];
  const pauseBetweenPassesSeconds = 0.2;
  // Do NOT read the exit status of `grep`: it is 2 when one file is not
  // readable, also when a different file has the marker.
  return asOneStringForCoderSsh(
    [
      `for pass in ${passesBecauseAKilledProcessStaysInProcForAShortTime.join(" ")}; do`,
      `files=$(grep -lz -- ${quote(markerPattern)} /proc/[0-9]*/environ 2>/dev/null);`,
      '[ -z "$files" ] && exit 0;',
      "for file in $files; do",
      "pid=${file#/proc/};",
      'kill -KILL "${pid%/environ}" 2>/dev/null;',
      "done;",
      `sleep ${pauseBetweenPassesSeconds};`,
      "done;",
      'echo "a process of the factory did not stop" >&2;',
      "exit 1",
    ].join(" "),
  );
}

function asOneStringForCoderSsh(script: string): string {
  const bashThatReadsNoProfile = "bash -c";
  return `${bashThatReadsNoProfile} ${quote(script)}`;
}

function quote(text: string): string {
  return `'${text.replaceAll("'", "'\\''")}'`;
}
