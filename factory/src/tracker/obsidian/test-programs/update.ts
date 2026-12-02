import { nullLogger } from "../../../logger/index.ts";
import type { Owner, Status, TaskUpdate } from "../../types.ts";
import { createFileTracker } from "../index.ts";

const [dir, id, json] = process.argv.slice(2);
if (dir === undefined || id === undefined || json === undefined) {
  throw new Error("usage: bun update.ts <task directory> <task id> <arguments as JSON>");
}
const { newStatus, updates, owner } = JSON.parse(json) as { newStatus?: Status; updates?: TaskUpdate[]; owner?: Owner | null };

const tracker = createFileTracker({ dir, idPrefix: "FAC" }, nullLogger);
console.log("ready");
await Bun.stdin.text();
const result = await tracker.updateTask(id, newStatus, updates, owner).then(
  (task) => ({ task }),
  (error: unknown) => ({ error: String(error) }),
);
console.log(JSON.stringify(result));
