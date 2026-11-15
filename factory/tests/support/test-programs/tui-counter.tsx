import { createCliRenderer } from "@opentui/core";
import { createRoot, useKeyboard, useTerminalDimensions } from "@opentui/react";
import { useState } from "react";

const renderer = await createCliRenderer({ exitOnCtrlC: true });
createRoot(renderer).render(<Counter />);

function Counter() {
  const [count, setCount] = useState(0);
  const { width, height } = useTerminalDimensions();
  useKeyboard((key) => {
    if (key.name === "up") setCount((value) => value + 1);
    if (key.name === "q") {
      renderer.destroy();
      process.exit(0);
    }
  });
  return (
    <box border title="rig counter" style={{ flexDirection: "column", padding: 1 }}>
      <text fg="#55ff55">count: {count}</text>
      <text>size: {width} x {height}</text>
    </box>
  );
}
