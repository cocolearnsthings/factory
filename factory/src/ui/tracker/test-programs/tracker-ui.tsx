import { nullLogger } from "../../../logger/index.ts";
import { createFileTracker } from "../../../tracker/obsidian/index.ts";
import { runTrackerUi } from "../index.tsx";

const [dir, project] = process.argv.slice(2);
if (dir === undefined || project === undefined) {
  console.error("usage: bun tracker-ui.tsx <directory of the task files> <project name>");
  process.exit(2);
}
await runTrackerUi(createFileTracker({ dir, idPrefix: "FAC" }, nullLogger), { project });
