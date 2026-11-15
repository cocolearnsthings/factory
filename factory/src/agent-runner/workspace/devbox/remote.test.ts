import { afterEach, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { until } from "../../../../tests/support/wait.ts";
import { LaunchException } from "../../types.ts";
import {
  BRANCH_ABSENT_STATUS,
  branchCheckCommand,
  type ExecWithEnvOnStdin,
  execCommandWithEnvOnStdin,
  killCommand,
  killEachCommand,
  makeBranchCommand,
  stepsThatDiscardRepoChangesAndDeleteHomeFiles,
} from "./remote.ts";

describe("execCommandWithEnvOnStdin", () => {
  test("the program gets each argument unchanged, for arguments with a space, a quote, and a $", async () => {
    const { home, directory } = await _makeDirectories();
    const argv = ["printf", "%s\\n", "a b", "it's", 'say "hi"', "$HOME; echo x && `id` *", "", "-n", "two\nlines"];

    const result = await _runExecAsDevbox(execCommandWithEnvOnStdin("exec-1", directory, {}, argv), home, "");

    expect(result).toEqual({ stdout: `${argv.slice(2).join("\n")}\n`, stderr: "", status: 0 });
  });

  test("the program runs in the directory, for a path with a space, a quote, and a $, and it has the marker of the command", async () => {
    const { home, directory } = await _makeDirectories();

    const exec = execCommandWithEnvOnStdin("exec-1", directory, {}, ["sh", "-c", 'pwd; echo "$FACTORY_EXEC"']);

    const result = await _runExecAsDevbox(exec, home, "");

    expect(result).toEqual({ stdout: `${directory}\nexec-1\n`, stderr: "", status: 0 });
  });

  test("the program gets each variable of the command with its value unchanged, and a variable does not replace the marker", async () => {
    const { home, directory } = await _makeDirectories();
    const env = { GREETING: "it's a $HOME `id` \"x\" ", EMPTY: "", FACTORY_EXEC: "not-the-marker" };
    const print = ["sh", "-c", 'printf "%s\\n" "$GREETING" "${EMPTY-unset}" "$FACTORY_EXEC"'];

    const result = await _runExecAsDevbox(execCommandWithEnvOnStdin("exec-1", directory, env, print), home, "");

    expect(result).toEqual({ stdout: `${env.GREETING}\n\nexec-1\n`, stderr: "", status: 0 });
  });

  test("the value of a variable is only in the line for stdin: the command text does not hold it, also not in base64", async () => {
    const { home, directory } = await _makeDirectories();
    const value = "the-value-of-a-credential\nwith a second line";

    const exec = execCommandWithEnvOnStdin("exec-1", directory, { CREDENTIAL: value }, ["sh", "-c", 'printf %s "$CREDENTIAL"']);

    expect(exec.command).not.toContain("the-value-of-a-credential");
    expect(exec.command).not.toContain(Buffer.from("the-value-of-a-credential").toString("base64").slice(0, 20));
    expect(exec.envLineForStdin.endsWith("\n")).toBe(true);
    expect(exec.envLineForStdin.slice(0, -1)).not.toContain("\n");
    expect(await _runExecAsDevbox(exec, home, "")).toEqual({ stdout: value, stderr: "", status: 0 });
  });

  test("the program reads each byte of stdin that comes after the line of the variables", async () => {
    const { home, directory } = await _makeDirectories();
    const restOfStdin = '{"type":"user"}\nthe second line, with no line end';

    const result = await _runExecAsDevbox(execCommandWithEnvOnStdin("exec-1", directory, { NAME: "value" }, ["cat"]), home, restOfStdin);

    expect(result).toEqual({ stdout: restOfStdin, stderr: "", status: 0 });
  });

  test("the program does not run when stdin has no line of the variables, and the error output says so", async () => {
    const { home, directory } = await _makeDirectories();
    const exec = execCommandWithEnvOnStdin("exec-1", directory, {}, ["echo", "ran"]);

    const result = await _runAsDevbox(exec.command, home);

    expect(result).toEqual({ stdout: "", stderr: "the command got no line with its variables on stdin\n", status: 1 });
  });

  test("a variable name that a shell does not accept fails, and the error names the variable", () => {
    for (const name of ["A-B", "1A", "A B", "A=B", "", "A;id"]) {
      let error: unknown;
      try {
        execCommandWithEnvOnStdin("exec-1", "/tmp", { [name]: "value" }, ["true"]);
      } catch (thrown) {
        error = thrown;
      }

      expect(error).toBeInstanceOf(LaunchException);
      expect((error as LaunchException).reason).toBe("failed");
      expect((error as LaunchException).message).toContain(`'${name}'`);
    }
  });

  test("a program that does not exist ends with the status 127", async () => {
    const { home, directory } = await _makeDirectories();

    const exec = execCommandWithEnvOnStdin("exec-1", directory, {}, ["factory-absent-program", "--version"]);

    const result = await _runExecAsDevbox(exec, home, "");

    expect(result.status).toBe(127);
    expect(result.stdout).toBe("");
  });

  test("the program does not run when the directory does not exist", async () => {
    const { home, directory } = await _makeDirectories();

    const exec = execCommandWithEnvOnStdin("exec-1", join(directory, "absent"), {}, ["echo", "ran"]);

    const result = await _runExecAsDevbox(exec, home, "");

    expect(result.status).not.toBe(0);
    expect(result.stdout).toBe("");
  });
});

describe("killCommand", () => {
  test("the kill of one command stops each process of that command, and no process of a different command", async () => {
    const { home, directory } = await _makeDirectories();
    const execId = randomUUID();
    const otherExecId = `${execId}0`;
    const startInBackground = ["sh", "-c", "setsid sleep 600 & echo $!; wait"];
    const command = _startExecAsDevbox(execCommandWithEnvOnStdin(execId, directory, {}, startInBackground), home, "");
    const other = _startExecAsDevbox(execCommandWithEnvOnStdin(otherExecId, directory, {}, startInBackground), home, "");
    try {
      const background = await _firstLine(command.stdout);
      const otherBackground = await _firstLine(other.stdout);

      const result = await _runAsDevbox(killCommand(execId), home);

      expect(result).toEqual({ stdout: "", stderr: "", status: 0 });
      expect(await command.exited).not.toBe(0);
      await until(() => !existsSync(`/proc/${background}`), { ms: 5000, what: `the process ${background} of the command ended` });
      expect(existsSync(`/proc/${otherBackground}`)).toBe(true);
      expect(other.exitCode).toBeNull();

      expect((await _runAsDevbox(killCommand(otherExecId), home)).status).toBe(0);
      await until(() => !existsSync(`/proc/${otherBackground}`), { ms: 5000, what: `the process ${otherBackground} ended` });
    } finally {
      await _runAsDevbox(killCommand(execId), home);
      await _runAsDevbox(killCommand(otherExecId), home);
      command.kill("SIGKILL");
      other.kill("SIGKILL");
    }
  });

  test("the kill of a command with no process ends with the status 0", async () => {
    const { home } = await _makeDirectories();

    expect(await _runAsDevbox(killCommand(randomUUID()), home)).toEqual({ stdout: "", stderr: "", status: 0 });
  });

  test("the kill of each command is the kill of one command with a pattern for each marker", () => {
    expect(killEachCommand()).toBe(killCommand("exec-1").replace("^FACTORY_EXEC=exec-1$", "^FACTORY_EXEC="));
    expect(killEachCommand()).not.toBe(killCommand("exec-1"));
  });
});

describe("branchCheckCommand", () => {
  test("the check gives 17 for a branch that the repository does not have, and 0 for a branch that it has", async () => {
    const { root, home } = await _makeDirectories();
    const repo = _makeRepoOfDevbox(root, _makeOrigin(root));
    _git(repo, "branch", "factory/FAC-1");

    expect(BRANCH_ABSENT_STATUS).toBe(17);
    expect(await _runAsDevbox(branchCheckCommand(repo, "factory/FAC-2"), home)).toEqual({ stdout: "", stderr: "", status: 17 });
    expect(await _runAsDevbox(branchCheckCommand(repo, "factory/FAC-1"), home)).toEqual({ stdout: "", stderr: "", status: 0 });
  });

  test.each(["absent", "not a repository", "below the top directory"] as const)(
    "a path that is not the top directory of a repository fails with the status 1, the path, and the key to set (%s)",
    async (kind) => {
      const { root, home, directory } = await _makeDirectories();
      const repo = _makeRepoOfDevbox(root, _makeOrigin(root));
      await mkdir(join(repo, "below"));
      const path = { absent: join(directory, "it's $absent"), "not a repository": directory, "below the top directory": join(repo, "below") }[kind];

      const result = await _runAsDevbox(branchCheckCommand(path, "factory/FAC-1"), home);

      expect(result).toEqual({
        stdout: "",
        stderr:
          `the path '${path}' on the devbox is not the top directory of a git repository. Set \`workspace.repo\` in ` +
          "factory.yaml to the absolute path of the repository on a devbox of the template.\n",
        status: 1,
      });
    },
  );
});

describe("makeBranchCommand", () => {
  test("the script puts the repository on a new branch at the newest commit of the base branch of origin, at a path with a space, a quote, and a $", async () => {
    const { root, home } = await _makeDirectories();
    const origin = _makeOrigin(root);
    const repo = _makeRepoOfDevbox(root, origin);
    const newestOfMain = _commitFile(origin.repo, "newer");

    const result = await _runAsDevbox(makeBranchCommand(repo, "main", "factory/FAC-1"), home);

    expect(result).toMatchObject({ stdout: "", status: 0 });
    expect(_git(repo, "symbolic-ref", "--short", "HEAD")).toBe("factory/FAC-1");
    expect(_git(repo, "rev-parse", "HEAD")).toBe(newestOfMain);
    expect(_git(repo, "status", "--porcelain")).toBe("");
    expect(await readFile(join(repo, "newer.txt"), "utf8")).toBe("newer\n");
  });

  test("the new branch starts from a base branch that is not the branch of the checkout, and it has no upstream", async () => {
    const { root, home } = await _makeDirectories();
    const origin = _makeOrigin(root);
    const repo = _makeRepoOfDevbox(root, origin);

    const result = await _runAsDevbox(makeBranchCommand(repo, "release", "factory/FAC-1"), home);

    expect(result).toMatchObject({ stdout: "", status: 0 });
    expect(_git(repo, "symbolic-ref", "--short", "HEAD")).toBe("factory/FAC-1");
    expect(_git(repo, "rev-parse", "HEAD")).toBe(origin.commits.release);
    expect(existsSync(join(repo, "release.txt"))).toBe(true);
    expect(_git(repo, "config", "--default", "no upstream", "--get", "branch.factory/FAC-1.merge")).toBe("no upstream");
  });

  test.each(["v1", "commit", "it's not a ref"] as const)(
    "a base branch that origin does not have as a branch fails with its name and makes no branch, and the next run makes the branch (%s)",
    async (kind) => {
      const { root, home } = await _makeDirectories();
      const origin = _makeOrigin(root);
      const repo = _makeRepoOfDevbox(root, origin);
      const notABranch = kind === "commit" ? origin.commits.release : kind;

      const failed = await _runAsDevbox(makeBranchCommand(repo, notABranch, "factory/FAC-1"), home);

      expect(failed.status).not.toBe(0);
      expect(failed.stderr).toContain(`refs/heads/${notABranch}`);
      expect(_branches(repo)).toEqual(["main"]);

      const result = await _runAsDevbox(makeBranchCommand(repo, "main", "factory/FAC-1"), home);

      expect(result).toMatchObject({ stdout: "", status: 0 });
      expect(_git(repo, "rev-parse", "factory/FAC-1")).toBe(origin.commits.main);
    },
  );

  test("an origin that git cannot fetch from fails with the message of git, and makes no branch", async () => {
    const { root, home } = await _makeDirectories();
    const repo = _makeRepoOfDevbox(root, _makeOrigin(root));
    _git(repo, "remote", "set-url", "origin", join(root, "no-repository"));

    const result = await _runAsDevbox(makeBranchCommand(repo, "main", "factory/FAC-1"), home);

    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain(join(root, "no-repository"));
    expect(_branches(repo)).toEqual(["main"]);
  });
});

describe("stepsThatDiscardRepoChangesAndDeleteHomeFiles", () => {
  test("the steps discard each change that has no commit, delete the branch of each key, the session files, the history, and the credentials, and nothing else, and the script of the next key removes the files of each commit", async () => {
    const { root, home } = await _makeDirectories();
    const repo = _makeRepoOfDevbox(root, _makeOrigin(root));
    _git(repo, "branch", "branch-of-the-devbox-user");
    _git(repo, "branch", "factory/FAC-0");
    _git(repo, "checkout", "--quiet", "-b", "factory/FAC-1");
    _commitFile(repo, "committed-by-the-agent");
    await writeFile(join(repo, "main.txt"), "changed by the agent\n");
    await writeFile(join(repo, "staged.txt"), "staged by the agent\n");
    _git(repo, "add", "staged.txt");
    Bun.spawnSync(["git", "clone", "--quiet", repo, join(repo, "untracked", "a clone of the agent")]);
    const deleted = [
      join(repo, "staged.txt"),
      join(repo, "untracked.txt"),
      join(repo, "untracked", "below", "file.txt"),
      join(repo, "untracked", "a clone of the agent", "main.txt"),
      join(home, ".claude", "projects", "a-project", "session.jsonl"),
      join(home, ".claude", "history.jsonl"),
      join(home, ".codex", "sessions", "session.jsonl"),
      join(home, ".codex", "history.jsonl"),
      join(home, ".bash_history"),
      join(home, ".zsh_history"),
      join(home, ".git-credentials"),
      join(home, ".netrc"),
      join(home, ".aws", "credentials"),
    ];
    const kept = [
      join(repo, "ignored", "cache.txt"),
      join(home, ".claude", "settings.json"),
      join(home, ".codex", "auth.json"),
      join(home, ".gitconfig"),
      join(root, "outside.txt"),
    ];
    const textThatGitReadsAsAComment = "# text\n";
    for (const file of [...deleted, ...kept]) {
      await mkdir(join(file, ".."), { recursive: true });
      await writeFile(file, textThatGitReadsAsAComment);
    }

    const [stop, ...changes] = stepsThatDiscardRepoChangesAndDeleteHomeFiles(repo);
    const results = [];
    for (const { command } of changes) results.push(await _runAsDevbox(command, home));

    expect(stop?.command).toBe(killEachCommand());
    expect(results).toEqual([
      { stdout: "", stderr: "", status: 0 },
      { stdout: "", stderr: "", status: 0 },
      { stdout: "", stderr: "", status: 0 },
    ]);
    expect(deleted.filter((file) => existsSync(file))).toEqual([]);
    expect(kept.filter((file) => !existsSync(file))).toEqual([]);
    expect(await readFile(join(repo, "main.txt"), "utf8")).toBe("main\n");
    expect(_git(repo, "status", "--porcelain")).toBe("");
    expect(_branches(repo)).toEqual(["branch-of-the-devbox-user", "main"]);

    await _runAsDevbox(makeBranchCommand(repo, "main", "factory/FAC-2"), home);

    expect(existsSync(join(repo, "committed-by-the-agent.txt"))).toBe(false);
    expect(_git(repo, "status")).toBe("On branch factory/FAC-2\nnothing to commit, working tree clean");
  });

  test.each(["rebase", "merge"] as const)(
    "after a %s that the agent did not finish, the steps and the script of the next key give a clean repository on the new branch",
    async (operation) => {
      const { root, home } = await _makeDirectories();
      const repo = _makeRepoOfDevbox(root, _makeOrigin(root));
      _git(repo, "checkout", "--quiet", "-b", "other");
      await writeFile(join(repo, "main.txt"), "the other change\n");
      _git(repo, "commit", "--quiet", "--all", "-m", "Change main.txt on other");
      _git(repo, "checkout", "--quiet", "-b", "factory/FAC-1", "main");
      await writeFile(join(repo, "main.txt"), "the change of the agent\n");
      _git(repo, "commit", "--quiet", "--all", "-m", "Change main.txt on the branch of the key");
      const stopsOnAConflict = Bun.spawnSync(["git", "-c", "user.name=Factory Test", "-c", "user.email=factory-test@example.com", "-C", repo, operation, "other"]);
      expect(stopsOnAConflict.exitCode).not.toBe(0);

      for (const { command } of stepsThatDiscardRepoChangesAndDeleteHomeFiles(repo).slice(1)) {
        expect(await _runAsDevbox(command, home)).toEqual({ stdout: "", stderr: "", status: 0 });
      }
      const result = await _runAsDevbox(makeBranchCommand(repo, "main", "factory/FAC-2"), home);

      expect(result).toMatchObject({ stdout: "", status: 0 });
      expect(_git(repo, "status")).toBe("On branch factory/FAC-2\nnothing to commit, working tree clean");
      expect(await readFile(join(repo, "main.txt"), "utf8")).toBe("main\n");
    },
  );

  test("the steps are safe to repeat on a devbox with no change in the repository and none of the files", async () => {
    const { root, home } = await _makeDirectories();
    const repo = _makeRepoOfDevbox(root, _makeOrigin(root));

    for (const _pass of [1, 2]) {
      for (const { command } of stepsThatDiscardRepoChangesAndDeleteHomeFiles(repo).slice(1)) {
        expect(await _runAsDevbox(command, home)).toEqual({ stdout: "", stderr: "", status: 0 });
      }
    }
    expect(_branches(repo)).toEqual(["main"]);
  });

  test("a step that deletes in the home directory fails when HOME is empty", async () => {
    const { root } = await _makeDirectories();

    const inHome = stepsThatDiscardRepoChangesAndDeleteHomeFiles(join(root, "repo")).slice(2);

    expect(inHome).toHaveLength(2);
    for (const { command } of inHome) {
      const result = await _runAsDevbox(command, "");

      expect(result.status).not.toBe(0);
      expect(result.stderr).toContain("HOME");
    }
  });

  test("each step says what it does", () => {
    expect(stepsThatDiscardRepoChangesAndDeleteHomeFiles("/home/coder/work/demo").map(({ purpose }) => purpose)).toEqual([
      "stop each process of a command",
      "discard each change in the repository and delete the branch of each key",
      "delete the session files and the history files of the harness",
      "delete the shell history and the credentials that the agent wrote",
    ]);
  });
});

const roots: string[] = [];

afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});

async function _makeDirectories(): Promise<{ root: string; home: string; directory: string }> {
  const root = await mkdtemp(join(tmpdir(), "factory-devbox-remote-"));
  roots.push(root);
  const home = join(root, "home");
  const directory = join(root, `it's a $HOME "dir"`);
  await mkdir(home);
  await mkdir(directory);
  return { root, home, directory };
}

interface ScriptResult {
  stdout: string;
  stderr: string;
  status: number;
}

function _runAsDevbox(text: string, home: string): Promise<ScriptResult> {
  return _resultOf(_startAsDevbox(text, home, ""));
}

function _runExecAsDevbox(exec: ExecWithEnvOnStdin, home: string, restOfStdin: string): Promise<ScriptResult> {
  return _resultOf(_startExecAsDevbox(exec, home, restOfStdin));
}

function _startExecAsDevbox(exec: ExecWithEnvOnStdin, home: string, restOfStdin: string): Bun.Subprocess<"pipe", "pipe", "pipe"> {
  return _startAsDevbox(exec.command, home, `${exec.envLineForStdin}${restOfStdin}`);
}

async function _resultOf(child: Bun.Subprocess<"pipe", "pipe", "pipe">): Promise<ScriptResult> {
  const [stdout, stderr, status] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  return { stdout, stderr, status };
}

function _startAsDevbox(text: string, home: string, stdin: string): Bun.Subprocess<"pipe", "pipe", "pipe"> {
  if (home !== "" && !roots.some((root) => home.startsWith(`${root}/`))) {
    throw new Error(`the home directory '${home}' of a script is not below a temporary root of this test`);
  }
  const child = Bun.spawn({
    cmd: ["sh", "-c", text],
    cwd: tmpdir(),
    env: { PATH: process.env.PATH ?? "", HOME: home },
    stdin: "pipe",
    stdout: "pipe",
    stderr: "pipe",
  });
  child.stdin.write(stdin);
  child.stdin.end();
  return child;
}

async function _firstLine(stream: ReadableStream<Uint8Array>): Promise<string> {
  const reader = stream.getReader();
  const decoder = new TextDecoder();
  let text = "";
  while (!text.includes("\n")) {
    const { done, value } = await reader.read();
    if (done) throw new Error(`the stream ended before its first line: '${text}'`);
    text += decoder.decode(value, { stream: true });
  }
  reader.releaseLock();
  return text.slice(0, text.indexOf("\n"));
}

function _makeOrigin(root: string): { repo: string; commits: { main: string; release: string } } {
  const repo = join(root, `the origin's "$repo"`);
  mkdirSync(repo);
  _git(repo, "init", "--quiet", "--initial-branch=main");
  writeFileSync(join(repo, ".gitignore"), "ignored/\n");
  const main = _commitFile(repo, "main");
  _git(repo, "checkout", "--quiet", "-b", "release");
  const release = _commitFile(repo, "release");
  _git(repo, "tag", "v1");
  _git(repo, "checkout", "--quiet", "main");
  return { repo, commits: { main, release } };
}

function _makeRepoOfDevbox(root: string, origin: { repo: string }): string {
  const repo = join(root, `the devbox's "$repo"`);
  const clone = Bun.spawnSync(["git", "clone", "--quiet", origin.repo, repo]);
  if (clone.exitCode !== 0) throw new Error(`git clone of '${origin.repo}' failed: ${clone.stderr.toString()}`);
  return repo;
}

function _commitFile(repo: string, file: string): string {
  writeFileSync(join(repo, `${file}.txt`), `${file}\n`);
  _git(repo, "add", "--all");
  _git(repo, "commit", "--quiet", "-m", `Add ${file}.txt`);
  return _git(repo, "rev-parse", "HEAD");
}

function _branches(repo: string): string[] {
  return _git(repo, "for-each-ref", "--format=%(refname:short)", "refs/heads").split("\n");
}

function _git(directory: string, ...args: string[]): string {
  const identity = ["-c", "user.name=Factory Test", "-c", "user.email=factory-test@example.com"];
  const result = Bun.spawnSync(["git", ...identity, "-C", directory, ...args]);
  if (result.exitCode !== 0) throw new Error(`git ${args.join(" ")} failed in '${directory}': ${result.stderr.toString()}`);
  return result.stdout.toString().trim();
}
