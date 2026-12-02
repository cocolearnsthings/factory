import { writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { makeFakeAgentRuntime } from "../../../tests/fixtures/fake-agent-runtime.ts";
import { loadConfig } from "../../config/load.ts";
import { nullLogger } from "../../logger/index.ts";
import { createOrchestrator } from "../../orchestrator/orchestrator.ts";
import { createTaskDriver } from "../../orchestrator/task-driver.ts";
import { createProjectServer } from "../../server/project-server.ts";
import { createFileStore } from "../../storage/file-store.ts";
import { createFileTracker } from "../../tracker/obsidian/index.ts";
import { runMcpServer } from "../server.ts";

const [projectDir, doneFile] = process.argv.slice(2);
if (projectDir === undefined || doneFile === undefined) throw new Error("usage: bun serve.ts <project directory> <done file>");

const config = await loadConfig(projectDir, process.env);
const tracker = createFileTracker(config.tracker, nullLogger);
const store = createFileStore(config.stateDir);
const { runtime } = makeFakeAgentRuntime({ root: join(dirname(projectDir), "fixture-workspaces") });
const taskDriver = createTaskDriver({ config, tracker, runtime, store, logger: nullLogger });
const orchestrator = createOrchestrator({ taskDriver, store, logger: nullLogger });

await runMcpServer({ server: createProjectServer({ orchestrator, taskDriver, store, config }), tracker });
writeFileSync(doneFile, "");
