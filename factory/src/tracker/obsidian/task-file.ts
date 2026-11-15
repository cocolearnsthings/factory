import { basename } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { isNode, isScalar, parse as parseYaml, parseDocument, type Scalar } from "yaml";
import { STATUSES, type Status, type TaskUpdate, type IsoUtcTimestamp, TrackerError } from "../types.ts";

export interface TaskFile {
  path: string;
  text: string;
  frontMatter: Record<string, unknown>;
  id: string | null;
  status: Status;
  owner: string | null;
  dependsOn: string[];
  desc: string;
  updates: TaskUpdate[];
  created: IsoUtcTimestamp;
  hasCreated: boolean;
}

export function parseTaskFile(path: string, text: string, fileCreated: Date): TaskFile {
  let id = basename(path, ".md");
  const fail: (field: string, problem: string) => never = (field, problem) => {
    throw new InvalidTaskFile(path, id, field, problem);
  };

  const lines = splitLines(text);
  const close = closingLine(lines);
  if (close === -1) fail("front matter", "the file must start with a `---` line, the fields, and a second `---` line");
  const fieldLines = lines.slice(1, close);
  let fields: Record<string, unknown>;
  try {
    const parsed: unknown = parseYaml(fieldLines.join("")) ?? {};
    if (typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("it is not a set of `name: value` lines");
    fields = parsed as Record<string, unknown>;
  } catch (error) {
    return fail("front matter", `it is not valid YAML: ${(error as Error).message.split("\n")[0]}`);
  }

  const textOf = (field: string): string | null => {
    const value = fields[field] ?? "";
    if (typeof value !== "string") return fail(field, `the value ${JSON.stringify(value)} is not text. Put it in quotes.`);
    return value === "" ? null : value;
  };

  const fileId = textOf("id");
  id = fileId ?? id;
  const status = STATUSES.find((name) => name === fields.status);
  if (status === undefined) {
    fail("status", `the value ${JSON.stringify(fields.status ?? null)} is not a status. The valid values are: ${STATUSES.join(", ")}.`);
  }
  const owner = textOf("owner");
  const dependencies = fields.dependsOn ?? "";
  if (dependencies !== "" && !Array.isArray(dependencies)) {
    fail("dependsOn", `the value ${JSON.stringify(dependencies)} is not a list`);
  }
  const dependsOn = (Array.isArray(dependencies) ? dependencies : []).map(
    (entry: unknown) =>
      dependencyId(entry) ??
      fail("dependsOn", `the entry ${JSON.stringify(entry)} is not a task id and not a wikilink such as "[[FAC-11]]"`),
  );
  const created = textOf("created");
  if (created !== null && Number.isNaN(Date.parse(created))) {
    fail("created", `the value '${created}' is not a time in ISO 8601 form, for example 2026-12-01T09:14:00.000Z`);
  }

  const notEditable = fieldThatAnEditCannotFindAsOneLine(fieldLines, fields);
  if (notEditable !== undefined) fail(notEditable, `the field must be one line of the form '${notEditable}: <value>'`);

  const body = lines.slice(close + 1).map(withoutLineEnd);
  const fences = codeFences(body);
  const heading = updatesHeading(body, fences);
  if (heading === -1 && fences.unclosed !== null) {
    fail("desc", `the code fence '${body[fences.unclosed]}' has no closing line. Close the code fence.`);
  }
  const desc = trimBlankLines(
    (heading === -1 ? body : body.slice(0, heading))
      .map((line, index) => (fences.fenced[index] ? line : UPDATES_HEADING_LINE.withOneEscapeLess(line)))
      .join("\n"),
  );
  if (desc === "") fail("desc", "the file has no text below the front matter. The first line of that text is the title of the task.");

  const updates: TaskUpdate[] = [];
  for (const line of heading === -1 ? [] : body.slice(heading + 1)) {
    const entry = UPDATE_HEADING_LINE.pattern.exec(line);
    const last = updates.at(-1);
    if (entry !== null) {
      const time = new Date(entry[1]!);
      if (Number.isNaN(time.getTime())) fail("updates", `the heading '${line}' does not have a valid time`);
      updates.push({ id: entry[2]!, created: time.toISOString(), comment: "" });
    } else if (last !== undefined) {
      last.comment += `${UPDATE_HEADING_LINE.withOneEscapeLess(line)}\n`;
    } else if (line.trim() !== "") {
      fail(
        "updates",
        `the text '${line}' is before the first update. An update starts with a heading such as ` +
          "'### 2026-12-01T09:14:00.000Z u-4f2a': the time in UTC, and an id with no space.",
      );
    }
  }
  for (const update of updates) update.comment = trimBlankLines(update.comment);

  return {
    path,
    text,
    frontMatter: fields,
    id: fileId,
    status,
    owner,
    dependsOn,
    desc,
    updates,
    created: (created === null ? fileCreated : new Date(created)).toISOString(),
    hasCreated: created !== null,
  };
}

export class InvalidTaskFile extends TrackerError {
  constructor(
    readonly path: string,
    readonly id: string,
    readonly field: string,
    problem: string,
  ) {
    super("invalid", `task ${id} (file '${path}'), field '${field}': ${problem}`);
  }
}

export interface TaskFileEdit {
  fields?: Partial<Record<"id" | "status" | "owner", string | null>>;
  updates?: readonly TaskUpdate[];
}

export function editTaskFile(file: TaskFile, edit: TaskFileEdit): TaskFile {
  const current: Record<string, string | null> = { id: file.id, status: file.status, owner: file.owner };
  const fields: NonNullable<TaskFileEdit["fields"]> = Object.fromEntries(
    Object.entries(edit.fields ?? {}).filter(([field, value]) => value !== undefined && value !== current[field]),
  );
  const updates: TaskUpdate[] = [];
  for (const update of edit.updates ?? []) {
    if (![...file.updates, ...updates].some((known) => known.id === update.id)) updates.push(update);
  }
  if (Object.keys(fields).length === 0 && updates.length === 0) return file;

  let text = withFields(file.text, { ...fields, ...(file.hasCreated ? {} : { created: file.created }) });
  for (const update of updates) text = withUpdate(text, update);
  return verifyEditByYamlRead(file, { fields, updates }, text);
}

export function verifyEditByYamlRead(file: TaskFile, edit: TaskFileEdit, text: string): TaskFile {
  const fields = edit.fields ?? {};
  const updates = (edit.updates ?? []).map(asWritten);
  const expected: Record<string, unknown> = { ...file.frontMatter, ...fields };
  if (!file.hasCreated) expected.created = file.created;
  const edited = [...Object.keys(fields), ...(file.hasCreated ? [] : ["created"])];
  const lineSubject = edited[0] ?? "front matter";
  const bodySubject = updates.length > 0 ? "updates" : lineSubject;
  const fail: (field: string, problem: string) => never = (field, problem) => {
    const id = file.id ?? basename(file.path, ".md");
    throw new InvalidTaskFile(file.path, id, field, `the tracker cannot change this file, and it did not write it: ${problem}`);
  };

  let after: TaskFile;
  try {
    after = parseTaskFile(file.path, text, new Date(file.created));
  } catch (error) {
    if (!(error instanceof InvalidTaskFile)) throw error;
    return fail(bodySubject, `the result is not a valid task file (${error.message})`);
  }
  for (const field of new Set([...Object.keys(expected), ...Object.keys(after.frontMatter)])) {
    if (!isDeepStrictEqual(after.frontMatter[field], expected[field])) {
      const [found, correct] = [JSON.stringify(after.frontMatter[field]), JSON.stringify(expected[field])];
      fail(field, `the result has the value ${found} in this field, and the correct value is ${correct}`);
    }
  }
  const frontMatterOf = (content: string) => {
    const lines = splitLines(content);
    const close = closingLine(lines);
    return { opening: lines[0]!, fieldLines: lines.slice(1, close), closing: lines[close]! };
  };
  const [old, result] = [frontMatterOf(file.text), frontMatterOf(text)];
  const editedLines = new Map<number, string>();
  for (const field of edited) {
    const [oldSpan, newSpan] = [fieldSpan(old.fieldLines, field), fieldSpan(result.fieldLines, field)];
    if (oldSpan !== null) editedLines.set(oldSpan.start, field);
    else if (newSpan !== null) result.fieldLines.splice(newSpan.start, 1);
  }
  const isSameLine = (line: string, index: number): boolean => {
    const now = result.fieldLines[index]!;
    const field = editedLines.get(index);
    if (field === undefined) return now === line;
    return now.startsWith(line.slice(0, line.indexOf(":", field.length) + 1)) && now.endsWith(textAfterValue(line, field));
  };
  if (
    result.opening !== old.opening ||
    result.closing !== old.closing ||
    result.fieldLines.length !== old.fieldLines.length ||
    !old.fieldLines.every(isSameLine)
  ) {
    fail(lineSubject, "the result has a change in the front matter that is not the value of the edit");
  }

  const [oldBody, newBody] = [bodyOf(file.text), bodyOf(text)];
  if (updates.length === 0) {
    if (newBody !== oldBody) fail(bodySubject, "the result has a change in the text below the front matter");
    return after;
  }
  const isOldWithUpdates =
    newBody.startsWith(oldBody) && after.desc === file.desc && isDeepStrictEqual(after.updates, [...file.updates, ...updates]);
  if (!isOldWithUpdates) fail(bodySubject, "the result is not the old text with each new update at its end");
  return after;
}

export interface NewTask {
  desc: string;
  status: "backlog" | "ready";
  dependsOn: readonly string[];
}

export function newTaskFile(path: string, id: string, task: NewTask, created: Date): TaskFile {
  const lines = trimBlankLines(withLineEndLf(task.desc)).split("\n");
  const { fenced } = codeFences(lines);
  const desc = lines.map((line, index) => (fenced[index] ? line : UPDATES_HEADING_LINE.withOneEscapeMore(line))).join("\n");
  const text = [
    "---",
    `id: ${yamlScalar(id)}`,
    `status: ${task.status}`,
    "owner:",
    `dependsOn: [${task.dependsOn.map(yamlScalar).join(", ")}]`,
    `created: ${created.toISOString()}`,
    "---",
    desc,
    "",
  ].join("\n");
  return verifyNewTaskByYamlRead(path, id, task, created, text);
}

export function verifyNewTaskByYamlRead(path: string, id: string, task: NewTask, created: Date, text: string): TaskFile {
  const fail: (field: string, problem: string) => never = (field, problem) => {
    throw new InvalidTaskFile(path, id, field, `the tracker cannot write this task, and it did not write a file: ${problem}`);
  };
  let file: TaskFile;
  try {
    file = parseTaskFile(path, text, created);
  } catch (error) {
    if (!(error instanceof InvalidTaskFile)) throw error;
    return fail(error.field, `the text of the new file is not a valid task file (${error.message})`);
  }
  const fields: Array<[field: string, found: unknown, correct: unknown]> = [
    ["id", file.id, id],
    ["status", file.status, task.status],
    ["owner", file.owner, null],
    ["dependsOn", file.dependsOn, task.dependsOn],
    ["created", file.created, created.toISOString()],
    ["desc", file.desc, trimBlankLines(withLineEndLf(task.desc))],
    ["updates", file.updates, []],
  ];
  for (const [field, found, correct] of fields) {
    if (!isDeepStrictEqual(found, correct)) {
      fail(field, `a read of the new file gives ${JSON.stringify(found)}, and the task has ${JSON.stringify(correct)}`);
    }
  }
  return file;
}

export function descProblem(desc: string): string | null {
  const lines = withLineEndLf(desc).split("\n");
  if (lines.every((line) => line.trim() === "")) return "the text is empty. Its first line is the title of the task.";
  const { unclosed } = codeFences(lines);
  return unclosed === null ? null : `the code fence '${lines[unclosed]}' has no closing line. Close the code fence.`;
}

export function fitsInUpdateHeading(updateId: string): boolean {
  return /^\S+$/.test(updateId);
}

const UPDATES_HEADING = "## Updates";

// Do NOT use these patterns with the flag `m` on a full comment. A line
// of the file ends at `\n` only, and the flag `m` of a JavaScript regular expression ends a line also at
// `\r`.
const UPDATES_HEADING_LINE = escapableLine(/## Updates[ \t]*/);
const UPDATE_HEADING_LINE = escapableLine(/### (\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?Z) (\S+)[ \t]*/);

function escapableLine(form: RegExp) {
  const withEscapes = new RegExp(`^(\\\\*${form.source})$`);
  const withOneEscapeOrMore = new RegExp(`^\\\\(\\\\*${form.source})$`);
  return {
    pattern: new RegExp(`^${form.source}$`),
    withOneEscapeMore: (line: string): string => line.replace(withEscapes, "\\$1"),
    withOneEscapeLess: (line: string): string => line.replace(withOneEscapeOrMore, "$1"),
  };
}

function withFields(
  text: string,
  changes: Partial<Record<"id" | "status" | "owner" | "created", string | null>>,
): string {
  const lines = splitLines(text);
  const close = closingLine(lines);
  if (close === -1) throw new Error("the text has no front matter; give only the text of a `TaskFile`");
  const fieldLines = lines.slice(1, close);
  const lineEnd = lineEndOf(lines[0]!);
  for (const [field, value] of Object.entries(changes)) {
    const scalar = value === null ? null : yamlScalar(value);
    const span = fieldSpan(fieldLines, field);
    if (span !== null) {
      fieldLines[span.start] = withValue(fieldLines[span.start]!, field, scalar);
    } else {
      const line = scalar === null ? `${field}:` : `${field}: ${scalar}`;
      fieldLines.splice(field === "id" ? 0 : fieldLines.length, 0, line + lineEnd);
    }
  }
  return [lines[0], ...fieldLines, ...lines.slice(close)].join("");
}

function withUpdate(text: string, update: TaskUpdate): string {
  const lines = splitLines(text);
  const bodyLines = lines.slice(closingLine(lines) + 1).map(withoutLineEnd);
  const hasHeading = updatesHeading(bodyLines, codeFences(bodyLines)) !== -1;
  const afterBlank = bodyLines.at(-1)?.trim() === "";
  const { id, created, comment } = asWritten(update);
  const addition =
    (text.endsWith("\n") ? "" : "\n") +
    (afterBlank ? "" : "\n") +
    (hasHeading ? "" : `${UPDATES_HEADING}\n\n`) +
    `### ${created} ${id}\n\n` +
    `${comment.split("\n").map(UPDATE_HEADING_LINE.withOneEscapeMore).join("\n")}\n`;
  return text + addition.replaceAll("\n", lineEndOf(lines[0]!));
}

function asWritten(update: TaskUpdate): TaskUpdate {
  return {
    id: update.id,
    created: new Date(update.created).toISOString(),
    comment: trimBlankLines(withLineEndLf(update.comment)),
  };
}

function splitLines(text: string): string[] {
  return text.match(/[^\n]*\n|[^\n]+$/g) ?? [];
}

function lineEndOf(line: string): string {
  return /\r?\n$/.exec(line)?.[0] ?? "";
}

function withoutLineEnd(line: string): string {
  return line.slice(0, line.length - lineEndOf(line).length);
}

function codeFences(lines: readonly string[]): { fenced: boolean[]; unclosed: number | null } {
  let open: { index: number; marker: string } | null = null;
  const fenced = lines.map((line, index) => {
    const [isFenceLine, marker = "", infoString = ""] = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line) ?? [];
    if (open === null) {
      const isBacktickFenceWithBacktickInInfoString = marker.startsWith("`") && infoString.includes("`");
      if (isFenceLine !== undefined && !isBacktickFenceWithBacktickInInfoString) open = { index, marker };
      return open !== null;
    }
    const closes = isFenceLine !== undefined && infoString.trim() === "" && marker.startsWith(open.marker);
    if (closes) open = null;
    return true;
  });
  return { fenced, unclosed: (open as { index: number } | null)?.index ?? null };
}

function updatesHeading(body: readonly string[], fences: { fenced: boolean[] }): number {
  return body.findIndex((line, index) => !fences.fenced[index] && UPDATES_HEADING_LINE.pattern.test(line));
}

function lineValue(line: string, field: string): Scalar | null {
  const value = parseDocument(line).get(field, true);
  if (!isScalar(value) || value.type === "BLOCK_LITERAL" || value.type === "BLOCK_FOLDED") return null;
  return value.range && value.range[1] > withoutLineEnd(line).length ? null : value;
}

function textAfterValue(line: string, field: string): string {
  const value = parseDocument(line).get(field, true);
  const range = isNode(value) ? value.range : null;
  const hasText = range != null && range[1] > range[0] && range[1] <= withoutLineEnd(line).length;
  return line.slice(hasText ? range[1] : line.indexOf(":", field.length) + 1);
}

function bodyOf(text: string): string {
  const lines = splitLines(text);
  return lines.slice(closingLine(lines) + 1).join("");
}

function withLineEndLf(text: string): string {
  return text.replace(/\r+(\n|$)/g, "$1");
}

function withValue(line: string, field: string, value: string | null): string {
  const colon = line.indexOf(":", field.length);
  const old = lineValue(line, field);
  const rangeOfTheValueText = old?.range && old.range[1] > old.range[0] ? old.range : null;
  if (!rangeOfTheValueText) return value === null ? line : `${line.slice(0, colon + 1)} ${value}${line.slice(colon + 1)}`;
  return value === null
    ? line.slice(0, colon + 1) + line.slice(rangeOfTheValueText[1])
    : line.slice(0, rangeOfTheValueText[0]) + value + line.slice(rangeOfTheValueText[1]);
}

function closingLine(lines: readonly string[]): number {
  if (lines[0]?.trimEnd() !== "---") return -1;
  return lines.findIndex((line, index) => index > 0 && line.trimEnd() === "---");
}

function fieldThatAnEditCannotFindAsOneLine(fieldLines: readonly string[], fields: Record<string, unknown>): string | undefined {
  return ["id", "status", "owner", "created"].find((field) => {
    const span = fieldSpan(fieldLines, field);
    const isOneLine = span !== null && span.end - span.start === 1;
    return field in fields && !(isOneLine && lineValue(fieldLines[span.start]!, field) !== null);
  });
}

function fieldSpan(fieldLines: readonly string[], field: string): { start: number; end: number } | null {
  const indentOrListEntryOrCommentOrBlankLine = /^([ \t#-]|\r?\n|$)/;
  const blankOrCommentLine = /^[ \t]*(#.*)?\r?\n?$/;
  const start = fieldLines.findIndex(
    (line) => line.startsWith(field) && /^[ \t]*:([ \t\r\n]|$)/.test(line.slice(field.length)),
  );
  if (start === -1) return null;
  let end = start + 1;
  while (end < fieldLines.length && indentOrListEntryOrCommentOrBlankLine.test(fieldLines[end]!)) end += 1;
  while (end > start + 1 && blankOrCommentLine.test(fieldLines[end - 1]!)) end -= 1;
  return { start, end };
}

function dependencyId(entry: unknown): string | null {
  const name = unwrapWikilinkThatYamlReadAsNestedList(entry);
  if (typeof name !== "string") return null;
  const wikilink = /^\[\[(?:[^\]|#]*\/)?([^\]|#/]+)(?:[|#][^\]]*)?\]\]$/.exec(name);
  return (wikilink?.[1] ?? name).trim() || null;
}

function unwrapWikilinkThatYamlReadAsNestedList(entry: unknown): unknown {
  let name = entry;
  while (Array.isArray(name) && name.length === 1) name = name[0];
  return name;
}

function yamlScalar(text: string): string {
  if (/^[A-Za-z0-9_][A-Za-z0-9 ._:/-]*$/.test(text)) {
    try {
      const [read, ...more]: unknown[] = parseYaml(`[${text}]`);
      if (read === text && more.length === 0) return text;
    } catch {
    }
  }
  return JSON.stringify(text);
}

function trimBlankLines(text: string): string {
  if (text.trim() === "") return "";
  return text.replace(/^([ \t]*\n)+/, "").replace(/(\n[ \t]*)+$/, "");
}
