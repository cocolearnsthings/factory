import { expect, test } from "bun:test";
import { until } from "./wait.ts";

test("until gives the first truthy value of the condition", async () => {
  let calls = 0;

  const value = await until(() => (++calls >= 3 ? `call ${calls}` : null), { ms: 5000, what: "the third call" });

  expect(value).toBe("call 3");
});

test("until accepts a condition that is a promise", async () => {
  expect(await until(async () => 7, { ms: 5000, what: "a number" })).toBe(7);
});

test("until fails after the time limit and names the condition", async () => {
  await expect(until(() => false, { ms: 60, what: "a condition that is never true" })).rejects.toThrow(
    "no result in 60 ms: a condition that is never true",
  );
});
