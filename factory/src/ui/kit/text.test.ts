import { describe, expect, test } from "bun:test";
import { block, capitalizedOneLine, fit, localTimeOfDay, oneLine, padEndToColumns, screenText, terminalColumnsOf, withThousandsSeparators, wrap } from "./text.ts";

describe("text of a task is data", () => {
  test("oneLine removes each control character, so that a title cannot move the cursor or change a colour", () => {
    const title = "Fix \u001b[31mred\u001b[0m\u0007 and \u009b2J the\ttab\r\nnext line\u0000";

    const line: string = oneLine(title);

    expect(line).toBe("Fix [31mred[0m and 2J the tab next line");
    expect(line).not.toMatch(/[\u0000-\u001f\u007f-\u009f]/);
  });

  test("oneLine removes the characters that change the direction of the text around them", () => {
    expect<string>(oneLine("abc\u202edef\u2066ghi\u200f")).toBe("abcdefghi");
  });

  test("block keeps the line breaks and removes each other control character", () => {
    expect<string>(block("one\r\ntwo\rthree\n\tfour\u001b[2J\u0007")).toBe("one\ntwo\nthree\n  four[2J");
  });

  test("screenText joins the text of the source code and its values, and keeps each space", () => {
    expect<string>(screenText`${oneLine("○ Ready")}  (the status now) ${3}`).toBe("○ Ready  (the status now) 3");
    expect<string>(screenText``).toBe("");
  });

  test("capitalizedOneLine starts a message of an error with a capital letter", () => {
    expect<string>(capitalizedOneLine("the daemon of project `demo` does not answer")).toBe("The daemon of project `demo` does not answer");
  });
});

describe("the width of a text", () => {
  test("a wide character fills two columns", () => {
    expect(terminalColumnsOf("abc")).toBe(3);
    expect(terminalColumnsOf("計画")).toBe(4);
  });

  test("fit keeps a text that is not too long", () => {
    expect(fit("FAC-12", 6)).toBe("FAC-12");
  });

  test("fit cuts a text that is too long and ends it with `…`", () => {
    expect(fit("Create hello.txt", 10)).toBe("Create he…");
    expect(terminalColumnsOf(fit("Create hello.txt", 10))).toBe(10);
  });

  test("fit does not cut a wide character in two", () => {
    const fitted = fit("計画を立てる", 6);

    expect(fitted).toBe("計画…");
    expect(terminalColumnsOf(fitted)).toBeLessThanOrEqual(6);
  });

  test("fit gives an empty text for a width of 0 or below", () => {
    expect(fit("abc", 0)).toBe("");
    expect(fit("abc", -3)).toBe("");
  });

  test("padEndToColumns fills the width in columns, also for wide characters", () => {
    expect(padEndToColumns("計画", 6)).toBe("計画  ");
    expect(padEndToColumns("abcdef", 3)).toBe("abcdef");
  });

  test("wrap breaks at a space and keeps each line in the width", () => {
    const lines = wrap("the harness program ended with the exit status 1", 20);

    expect(lines).toEqual(["the harness program", "ended with the exit", "status 1"]);
    for (const line of lines) expect(terminalColumnsOf(line)).toBeLessThanOrEqual(20);
  });

  test("wrap continues a word that is longer than one line on the next line", () => {
    expect(wrap("/tmp/a-very-long-path/workspaces/FAC-1 end", 12)).toEqual(["/tmp/a-very-", "long-path/wo", "rkspaces/FAC", "-1 end"]);
  });

  test("wrap gives one empty line for an empty text, and no line for a width of 0", () => {
    expect(wrap("", 10)).toEqual([""]);
    expect(wrap("abc", 0)).toEqual([]);
  });
});

describe("numbers and times", () => {
  test("withThousandsSeparators puts a comma between each group of three digits", () => {
    expect(withThousandsSeparators(0)).toBe("0");
    expect(withThousandsSeparators(999)).toBe("999");
    expect(withThousandsSeparators(49772)).toBe("49,772");
    expect(withThousandsSeparators(5000000)).toBe("5,000,000");
  });

  test("localTimeOfDay gives the time of day in the time zone of the process", () => {
    const at = "2026-12-01T09:04:05.000Z";
    const local = new Date(at);
    const expected = [local.getHours(), local.getMinutes(), local.getSeconds()].map((part) => String(part).padStart(2, "0")).join(":");

    expect<string>(localTimeOfDay(at)).toBe(expected);
    expect<string>(localTimeOfDay(at)).toMatch(/^\d{2}:\d{2}:\d{2}$/);
  });

  test("localTimeOfDay shows a text that is not a time as it is, with no control character", () => {
    expect<string>(localTimeOfDay("soon\u001b[2J")).toBe("soon[2J");
  });
});
