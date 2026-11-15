import { afterEach, expect, spyOn, test } from "bun:test";
import { useEffect, useState } from "react";
import { openScreen, type Screen } from "./screen.tsx";
import { until } from "./wait.ts";

let screen: Screen | null = null;

afterEach(async () => {
  await screen?.close();
  screen = null;
});

test("the screen shows a text that the app changes on a timer, and React asks for no act call", async () => {
  const errors = spyOn(console, "error");
  screen = await openScreen(<TextThatATimerChanges />, { width: 40, height: 3 });

  const frame = await until(async () => ((await screen?.frame()) === "after the timer" ? "after the timer" : null), { ms: 5000, what: "the text after the timer" });

  expect(frame).toBe("after the timer");
  expect(errors.mock.calls.flat().filter((message) => String(message).includes("act("))).toEqual([]);
  errors.mockRestore();
});

test("the frame has no space at the end of a line and no empty line at the end", async () => {
  screen = await openScreen(<text>one line</text>, { width: 40, height: 3 });

  expect(await screen.frame()).toBe("one line");
});

function TextThatATimerChanges() {
  const [text, setText] = useState("before the timer");
  useEffect(() => {
    const timer = setTimeout(() => setText("after the timer"), 30);
    return () => clearTimeout(timer);
  }, []);
  return <text>{text}</text>;
}
