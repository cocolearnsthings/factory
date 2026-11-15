import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as z from "zod";

export const CODEX_COMMAND = ["codex", "app-server"];

export function requireCodex(): string {
  const codex = Bun.which("codex");
  if (codex === null) {
    throw new Error("codex is not installed: the tests of the codex harness run the real program. Install Codex and log in with `codex login`.");
  }
  return codex;
}

export function drainSoThatAFullPipeDoesNotStopTheProgram(unread: ReadableStream<Uint8Array>): void {
  void new Response(unread).text();
}

export interface CodexSchema {
  problems(file: string, value: unknown): string[];
  properties(file: string): string[];
  close(): void;
}

export function generateCodexSchema(): CodexSchema {
  const codex = requireCodex();
  const directory = mkdtempSync(join(tmpdir(), "factory-codex-schema-"));
  const generated = Bun.spawnSync([codex, "app-server", "generate-json-schema", "--out", directory], {
    env: { PATH: process.env.PATH ?? "", HOME: directory, CODEX_HOME: directory },
    stdout: "ignore",
    stderr: "pipe",
  });
  if (generated.exitCode !== 0) {
    rmSync(directory, { recursive: true, force: true });
    throw new Error(`codex app-server generate-json-schema ended with the status ${generated.exitCode}: ${generated.stderr.toString()}`);
  }
  const files = new Map<string, { json: { properties?: Record<string, unknown> }; schema: z.ZodType }>();
  const load = (file: string) => {
    let loaded = files.get(file);
    if (!loaded) {
      const json = JSON.parse(readFileSync(join(directory, file), "utf8"));
      loaded = { json, schema: z.fromJSONSchema(json) };
      files.set(file, loaded);
    }
    return loaded;
  };
  return {
    problems: (file, value) => {
      const result = load(file).schema.safeParse(value);
      return result.success ? [] : [`${file}: ${z.prettifyError(result.error)}`];
    },
    properties: (file) => Object.keys(load(file).json.properties ?? {}),
    close: () => rmSync(directory, { recursive: true, force: true }),
  };
}
