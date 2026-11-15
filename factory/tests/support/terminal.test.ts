import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Terminal } from "./terminal.ts";

const COUNTER = [process.execPath, join(import.meta.dir, "test-programs", "tui-counter.tsx")];
const PNG_SIGNATURE = "89504e470d0a1a0a";

let scratch: string;
let terminal: Terminal | null = null;

afterEach(async () => {
  await terminal?.close();
  terminal = null;
  if (process.env.FACTORY_TEST_KEEP === "1") console.log(`[kept] terminal test files: ${scratch}`);
  else rmSync(scratch, { recursive: true, force: true });
});

test("Terminal drives an OpenTUI program in a pseudo-terminal: keys, text, resize, PNG, exit status", async () => {
  terminal = await _startCounter(60, 12);

  await terminal.waitForText("count: 0", 5000);
  expect(await terminal.text()).toContain("size: 60 x 12");
  await terminal.press("Up", "Up", "Up");
  await terminal.waitForText("count: 3", 5000);
  await terminal.resize(80, 20);
  await terminal.waitForText("size: 80 x 20", 5000);

  const png = join(scratch, "counter.png");
  await terminal.screenshot(png);
  expect(readFileSync(png).subarray(0, 8).toString("hex")).toBe(PNG_SIGNATURE);

  await terminal.press("q");
  expect(await terminal.waitForExit(5000)).toBe(0);
});

test("a wait that fails writes screen.txt and puts the screen in the error", async () => {
  terminal = await _startCounter(60, 12);
  await terminal.waitForText("count: 0", 5000);

  const failure = await terminal.waitForText("a text that the program never shows", 200).catch((error: Error) => error);

  expect(failure).toBeInstanceOf(Error);
  expect((failure as Error).message).toStartWith(
    `the screen did not show "a text that the program never shows" in 200 ms. The screen (${join(scratch, "screen.txt")}):\n`,
  );
  expect((failure as Error).message).toContain("count: 0");
  expect(readFileSync(join(scratch, "screen.txt"), "utf8")).toContain("rig counter");
});

test("a program that does not end fails waitForExit with the limit and the screen", async () => {
  terminal = await _startCounter(60, 12);
  await terminal.waitForText("count: 0", 5000);

  const failure = await terminal.waitForExit(200).catch((error: Error) => error);

  expect((failure as Error).message).toStartWith(`the program did not end in 200 ms. The screen (${join(scratch, "screen.txt")}):\n`);
  expect(readFileSync(join(scratch, "screen.txt"), "utf8")).toContain("count: 0");
});

test("exactEnv gives the program only the variables of `env`; without it, the variables of the test process stay", async () => {
  scratch = mkdtempSync(join(tmpdir(), "factory-rig-terminal-"));
  const options = { cols: 100, rows: 40, cwd: scratch, env: { PATH: process.env.PATH!, TERM: "xterm-256color", RIG_ONLY: "yes" }, artifactsDir: scratch };
  const program = ["/bin/sh", "-c", 'echo "count: $(env | grep -c =)"; echo "home: [${HOME-absent}] only: [$RIG_ONLY]"; sleep 60'];

  terminal = await Terminal.start(program, { ...options, exactEnv: true });
  await terminal.waitForText("home: [absent] only: [yes]", 5000);
  expect(await terminal.text()).toMatch(/count: [3-6]\n/);
  await terminal.close();

  terminal = await Terminal.start(program, options);
  await terminal.waitForText(`home: [${process.env.HOME}] only: [yes]`, 5000);
});

test("a .png of a character with no font of the machine fails and names the .svg form, which works", async () => {
  scratch = mkdtempSync(join(tmpdir(), "factory-rig-terminal-"));
  terminal = await Terminal.start(["/bin/sh", "-c", "printf '\\360\\235\\222\\234 rare\\n'; sleep 60"], { cols: 40, rows: 5, cwd: scratch, env: {}, artifactsDir: scratch });
  await terminal.waitForText("rare", 5000);

  const png = await terminal.screenshot(join(scratch, "rare.png")).then(
    () => "written",
    (error: Error) => error.message,
  );
  await terminal.screenshot(join(scratch, "rare.svg"));

  if (png !== "written") expect(png).toContain("A .svg needs no font.");
  expect(readFileSync(join(scratch, "rare.svg"), "utf8")).toContain("<svg");
});

async function _startCounter(cols: number, rows: number): Promise<Terminal> {
  scratch = mkdtempSync(join(tmpdir(), "factory-rig-terminal-"));
  return await Terminal.start(COUNTER, { cols, rows, cwd: scratch, env: process.env as Record<string, string>, artifactsDir: scratch });
}
