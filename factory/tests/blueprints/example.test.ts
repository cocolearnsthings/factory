import { expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { loadConfig } from "../../src/config/load.ts";

const BLUEPRINTS_DIR = join(import.meta.dir, "../../../blueprints");
const SKILLS_DIR = join(import.meta.dir, "../../../skills");

test("`blueprints/example/factory.yaml` loads, and its prompt file is the bundled file `lead.md`", async () => {
  const config = await loadConfig(join(BLUEPRINTS_DIR, "example"), { HOME: "/home/of-the-test" });

  expect(config.project).toBe("demo");
  expect(config.agent).toEqual({
    model: "opus",
    promptFile: join(BLUEPRINTS_DIR, "lead.md"),
    autoCompactTokens: 280_000,
    tools: [
      { name: "confluence", url: "https://mcp.example.com/confluence", headers: { Authorization: "Bearer <token>" } },
      { name: "slack", url: "https://mcp.example.com/slack", headers: { Authorization: "Bearer <token>" } },
    ],
  });
});

test("`blueprints/example/factory.yaml` copies each bundled blueprint, each bundled role, and each skill that a blueprint names", async () => {
  const { workspaceFiles } = await loadConfig(join(BLUEPRINTS_DIR, "example"), { HOME: "/home/of-the-test" });
  const markdownFilesOf = (directory: string, except: string[] = []): string[] =>
    readdirSync(directory)
      .filter((name) => name.endsWith(".md") && !except.includes(name))
      .map((name) => join(directory, name))
      .sort();
  const blueprints = markdownFilesOf(BLUEPRINTS_DIR, ["README.md", "lead.md"]);
  const skillsThatABlueprintNames = [...new Set(blueprints.flatMap((file) => [...readFileSync(file, "utf8").matchAll(/\.claude\/skills\/([a-z-]+)\//g)].map((match) => match[1]!)))];

  expect([...workspaceFiles.blueprints].sort()).toEqual(blueprints);
  expect([...workspaceFiles.agents].sort()).toEqual(markdownFilesOf(join(BLUEPRINTS_DIR, "roles")));
  expect([...workspaceFiles.skills].sort()).toEqual(skillsThatABlueprintNames.map((name) => join(SKILLS_DIR, name)).sort());
});
