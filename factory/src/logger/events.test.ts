import { expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { EVENTS } from "./events.ts";

const DESIGN_DOC = join(import.meta.dir, "..", "..", "..", "docs", "design-docs", "logger.md");

test("the design doc lists each event of EVENTS with its level, and no other event", () => {
  const inCode = Object.entries(EVENTS).map(([event, row]) => `${event} ${row.level}`);

  const inDoc = _tableRows("Event").map(([event, level]) => `${_unquoted(event)} ${level}`);

  expect(inDoc.sort()).toEqual(inCode.sort());
});

test("the design doc lists each field of each event, and no other field", () => {
  const fieldsInCode = _fieldsThatTheSourceDeclares();

  for (const [event, , fields] of _tableRows("Event")) {
    const inDoc = _quotedNames((fields ?? "").replaceAll(/\([^)]*\)/g, ""));
    const inCode = fieldsInCode.get(_unquoted(event)) ?? [];
    expect([_unquoted(event), ...inDoc.sort()]).toEqual([_unquoted(event), ...inCode.sort()]);
  }
});

test("the design doc lists each metric of EVENTS with its kind, unit, attributes, and events", () => {
  const inCode = new Map<string, { kind: string; unit: string; attributes: string[]; events: string[] }>();
  for (const [event, row] of Object.entries(EVENTS)) {
    for (const metric of row.metrics) {
      const attributes = [...metric.attributes, ...Object.keys(metric.fixed ?? {})].sort();
      const known = inCode.get(metric.name) ?? { kind: metric.kind, unit: metric.unit, attributes, events: [] };
      expect([metric.name, metric.kind, metric.unit, attributes]).toEqual([metric.name, known.kind, known.unit, known.attributes]);
      inCode.set(metric.name, { ...known, events: [...known.events, event].sort() });
    }
  }

  const inDoc = new Map(
    _tableRows("Metric").map(([name, kind, unit, attributes, events]) => [
      _unquoted(name),
      { kind, unit, attributes: attributes === "none" ? [] : _quotedNames(attributes).sort(), events: _quotedNames(events).sort() },
    ]),
  );

  expect([...inDoc.keys()].sort()).toEqual([...inCode.keys()].sort());
  for (const [name, metric] of inCode) expect({ name, ...inDoc.get(name) }).toEqual({ name, ...metric });
});

test("no metric attribute is a task, a session, or a workspace", () => {
  const attributes = Object.values(EVENTS).flatMap((row) => row.metrics.flatMap((metric) => [...metric.attributes]));

  expect(attributes.filter((attribute) => ["task", "session", "workspace", "job"].includes(attribute))).toEqual([]);
});

test("a test file of a component names each event of EVENTS", () => {
  const packageRoot = join(import.meta.dir, "..", "..");
  const directoriesThatTheTestScriptRuns = ["src", "tests/support", "tests/fixtures", "tests/agent-runner", "tests/blueprints"];
  const testsOfTheComponents = directoriesThatTheTestScriptRuns
    .flatMap((directory) => readdirSync(join(packageRoot, directory), { recursive: true, encoding: "utf8" }).map((file) => join(directory, file)))
    .filter((file) => /\.test\.tsx?$/.test(file) && !file.startsWith(join("src", "logger")))
    .map((file) => readFileSync(join(packageRoot, file), "utf8"))
    .join("\n");
  const isNamed = (event: string): boolean =>
    new RegExp(`(?<![a-z.])${event.replaceAll(".", "\\.")}(?!\\.?[a-z])`).test(testsOfTheComponents);

  expect(Object.keys(EVENTS).filter((event) => !isNamed(event))).toEqual([]);
});

function _tableRows(firstHeader: "Event" | "Metric"): string[][] {
  const lines = readFileSync(DESIGN_DOC, "utf8").split("\n");
  const rows: string[][] = [];
  lines.forEach((line, index) => {
    if (!line.startsWith(`| ${firstHeader} |`)) return;
    for (const row of lines.slice(index + 2)) {
      if (!row.startsWith("|")) break;
      rows.push(row.slice(1, -1).split("|").map((cell) => cell.trim()));
    }
  });
  return rows;
}

function _fieldsThatTheSourceDeclares(): Map<string, string[]> {
  const source = readFileSync(join(import.meta.dir, "events.ts"), "utf8");
  const body = source.slice(source.indexOf("export interface Events {"), source.indexOf("export type EventName"));
  const found = new Map<string, string[]>();
  for (const [, event, fields] of body.matchAll(/"([a-z.]+)": \{([^}]*)\}/g)) {
    found.set(event ?? "", [...(fields ?? "").matchAll(/([A-Za-z]+)\??:/g)].map(([, field]) => field ?? ""));
  }
  return found;
}

function _quotedNames(cell: string | undefined): string[] {
  return [...(cell ?? "").matchAll(/`([^`]+)`/g)].map(([, name]) => name ?? "");
}

function _unquoted(cell: string | undefined): string {
  return (cell ?? "").replaceAll("`", "");
}
