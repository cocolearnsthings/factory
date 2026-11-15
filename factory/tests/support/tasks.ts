import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parse } from "yaml";
import type { Project } from "./project.ts";

export interface TaskFile {
  text: string;
  frontMatter: Record<string, unknown>;
  body: string;
}

export function writeTask(project: Project, name: string, text: string): void {
  writeFileSync(taskPath(project, name), text);
}

export function editTask(project: Project, name: string, change: (text: string) => string): void {
  writeTask(project, name, change(readFileSync(taskPath(project, name), "utf8")));
}

export function readTask(project: Project, name: string): TaskFile {
  const path = taskPath(project, name);
  const text = readFileSync(path, "utf8");
  const match = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/.exec(text);
  if (match === null) throw new Error(`${path} has no front matter between two '---' lines`);
  return { text, frontMatter: parse(match[1]!) as Record<string, unknown>, body: match[2]! };
}

function taskPath(project: Project, name: string): string {
  return join(project.trackerDir, `${name}.md`);
}
