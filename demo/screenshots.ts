import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { LAST_RUN_DIR, REPO_ROOT } from "./setup.ts";

const IMAGES_DIR = join(REPO_ROOT, "docs", "images");

const SCREEN_OF_IMAGE: Readonly<Record<string, string>> = {
  "factory-ui.png": "overview-DEMO-7-runs",
  "factory-ui-task.png": "task-view-DEMO-1",
  "tracker-ui.png": "tracker-board-DEMO-4-in-progress",
  "tracker-ui-task.png": "tracker-task-view-DEMO-4",
};

process.exit(copyScreensOfLastRun());

function copyScreensOfLastRun(): number {
  const resultFile = join(LAST_RUN_DIR, "result.txt");
  const verdict = existsSync(resultFile) ? /^demo: (\d+) of (\d+) conditions passed/m.exec(readFileSync(resultFile, "utf8")) : null;
  if (verdict === null || verdict[1] !== verdict[2]) {
    console.error(`screenshots: ${resultFile} does not hold a demo run that passed. Run the demo first: ${join(REPO_ROOT, "dev")} demo`);
    return 1;
  }

  const screensDir = join(LAST_RUN_DIR, "screens");
  const screens = readdirSync(screensDir).filter((name) => name.endsWith(".png"));
  const fileOfScreen = (screen: string) => screens.find((name) => name.replace(/^\d+-/, "") === `${screen}.png`);
  const absent = Object.values(SCREEN_OF_IMAGE).filter((screen) => fileOfScreen(screen) === undefined);
  if (absent.length > 0) {
    console.error(
      `screenshots: ${screensDir} holds no image of the screen ${absent.join(", ")}. It holds: ${screens.join(", ")}. ` +
        `Correct SCREEN_OF_IMAGE in ${import.meta.path}.`,
    );
    return 1;
  }

  mkdirSync(IMAGES_DIR, { recursive: true });
  for (const [image, screen] of Object.entries(SCREEN_OF_IMAGE)) {
    const file = fileOfScreen(screen)!;
    copyFileSync(join(screensDir, file), join(IMAGES_DIR, image));
    console.log(`screenshots: ${relative(REPO_ROOT, join(IMAGES_DIR, image))} is ${file} of the last demo run`);
  }
  return 0;
}
