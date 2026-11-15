import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { TuiTest } from "@microsoft/tui-test";

export interface TerminalOptions {
  cols: number;
  rows: number;
  cwd: string;
  env: Readonly<Record<string, string>>;
  exactEnv?: boolean;
  artifactsDir: string;
}

export class Terminal {
  static async start(command: readonly string[], options: TerminalOptions): Promise<Terminal> {
    const [program, ...args] = command;
    if (program === undefined) throw new Error("Terminal.start: the command is empty");
    const statusFile = join(options.artifactsDir, `terminal-${crypto.randomUUID()}.status`);
    const withStatus = withExitStatusWrittenTo(statusFile, [program, ...args]);
    const [wrapper, ...wrapperArgs] = options.exactEnv ? withExactEnvironment(options.env, withStatus) : withStatus;
    const driver = TuiTest.ephemeral("factory-test");
    try {
      await driver.run(wrapper, wrapperArgs, {
        cols: options.cols,
        rows: options.rows,
        cwd: options.cwd,
        env: { ...options.env },
      });
    } catch (error) {
      await driver.closeQuiet();
      throw error;
    }
    return new Terminal(driver, options.artifactsDir, statusFile);
  }

  private constructor(
    private readonly driver: TuiTest,
    private readonly artifactsDir: string,
    private readonly statusFile: string,
  ) {}

  async press(...keys: string[]): Promise<void> {
    await this.driver.press(...keys);
  }

  async waitForText(text: string, limitMs: number): Promise<void> {
    try {
      await this.driver.getByText(text).wait({ state: "visible", timeout: limitMs });
    } catch (error) {
      throw await this.failure(`the screen did not show ${JSON.stringify(text)} in ${limitMs} ms`, error);
    }
  }

  async text(): Promise<string> {
    return await this.driver.text();
  }

  async resize(cols: number, rows: number): Promise<void> {
    await this.driver.resize(cols, rows);
  }

  async screenshot(path: string): Promise<void> {
    try {
      await this.driver.screenshot(path);
    } catch (error) {
      const hint = path.endsWith(".png") ? " A .png needs a font of the machine for each character. A .svg needs no font." : "";
      throw new Error(`the screenshot ${path} failed: ${error instanceof Error ? error.message : String(error)}.${hint}`, { cause: error });
    }
  }

  async waitForExit(limitMs: number): Promise<number> {
    try {
      await this.driver.waitExit({ timeout: limitMs });
    } catch (error) {
      throw await this.failure(`the program did not end in ${limitMs} ms`, error);
    }
    if (!existsSync(this.statusFile)) throw new Error("the program ended, and its shell wrote no exit status");
    return Number.parseInt(readFileSync(this.statusFile, "utf8"));
  }

  async close(): Promise<void> {
    await this.driver.closeQuiet();
    rmSync(this.statusFile, { force: true });
  }

  private async failure(what: string, cause: unknown): Promise<Error> {
    const screen = await this.text();
    const file = join(this.artifactsDir, "screen.txt");
    writeFileSync(file, `${screen}\n`);
    return new Error(`${what}. The screen (${file}):\n${screen}`, { cause });
  }
}

type Command = [program: string, ...args: string[]];

function withExitStatusWrittenTo(statusFile: string, command: Command): Command {
  return ["/bin/sh", "-c", '"$@"; printf %s "$?" > "$0"', statusFile, ...command];
}

function withExactEnvironment(env: Readonly<Record<string, string>>, command: Command): Command {
  return ["/usr/bin/env", "-i", ...Object.entries(env).map(([name, value]) => `${name}=${value}`), ...command];
}
