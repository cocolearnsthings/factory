import { testRender } from "@opentui/react/test-utils";
import type { ReactNode } from "react";

export async function openScreen(app: ReactNode, size: { width: number; height: number }): Promise<Screen> {
  const setup = await testRender(app, size);
  tellReactThatNoActCallHoldsTheTimerReads();
  return {
    keys: setup.mockInput,
    async frame() {
      await setup.renderOnce();
      return setup
        .captureCharFrame()
        .split("\n")
        .map((line) => line.trimEnd())
        .join("\n")
        .trimEnd();
    },
    resize: (width, height) => setup.resize(width, height),
    close: () => setup.dispose(),
  };
}

export interface Screen {
  keys: Awaited<ReturnType<typeof testRender>>["mockInput"];
  frame(): Promise<string>;
  resize(width: number, height: number): void;
  close(): Promise<void>;
}

function tellReactThatNoActCallHoldsTheTimerReads(): void {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = false;
}
