import { createCliRenderer } from "@opentui/core";
import { createRoot } from "@opentui/react";
import { Component, type ReactNode } from "react";
import type { TrackerClient } from "../../tracker/types.ts";
import { App } from "./app.tsx";

/**
 * Resolves when the human presses `q` or `Ctrl+C`, or the process gets a
 * signal, after the terminal is in its normal mode again. It fails, also
 * after it restored the terminal, when an error occurs that is not an
 * error of a tracker call.
 */
export async function runTrackerUi(tracker: TrackerClient, options: { project: string }): Promise<void> {
  const keepStackOfAnErrorOffTheScreen = { openConsoleOnError: false };
  const renderer = await createCliRenderer({ exitOnCtrlC: true, ...keepStackOfAnErrorOffTheScreen });
  const failures: unknown[] = [];
  const fail = (error: unknown) => {
    failures.push(error);
    renderer.destroy();
  };
  process.on("uncaughtException", fail);
  process.on("unhandledRejection", fail);

  try {
    createRoot(renderer).render(
      <ErrorBoundary onError={fail}>
        <App tracker={tracker} project={options.project} onQuit={() => renderer.destroy()} />
      </ErrorBoundary>,
    );
    await renderer.closed;
  } finally {
    process.off("uncaughtException", fail);
    process.off("unhandledRejection", fail);
  }

  const [failure] = failures;
  if (failure !== undefined) throw failure;
}

class ErrorBoundary extends Component<{ onError(error: unknown): void; children: ReactNode }, { failed: boolean }> {
  override state = { failed: false };

  static getDerivedStateFromError(): { failed: boolean } {
    return { failed: true };
  }

  override componentDidCatch(error: unknown): void {
    this.props.onError(error);
  }

  override render(): ReactNode {
    return this.state.failed ? null : this.props.children;
  }
}
