import { describe, expect, test } from "bun:test";
import { PATH_PART_PATTERN } from "../../config/types.ts";
import { workspaceKey } from "./key.ts";

describe("workspaceKey", () => {
  test("an identifier that obeys the pattern is the key itself", () => {
    expect(workspaceKey("FAC-12")).toBe("FAC-12");
    expect(workspaceKey("10042")).toBe("10042");
  });

  test.each(["../a b", "a/b", "-D", "a..b", "x.lock", " "])(
    "the identifier '%s' gives task- and 16 hexadecimal characters, and the key obeys the pattern",
    (identifier) => {
      const key = workspaceKey(identifier);

      expect(key).toMatch(/^task-[0-9a-f]{16}$/);
      expect(PATH_PART_PATTERN.test(key)).toBe(true);
    },
  );

  test("the key of a bad identifier holds the start of its SHA-256", () => {
    expect(workspaceKey("a/b")).toBe("task-c14cddc033f64b9d");
  });

  test("the same identifier gives the same key, and two different identifiers give different keys", () => {
    expect(workspaceKey("a/b")).toBe(workspaceKey("a/b"));
    expect(workspaceKey("a/b")).not.toBe(workspaceKey("a/c"));
    expect(workspaceKey("-D")).not.toBe(workspaceKey("-M"));
  });

  test("an empty identifier fails, and the error says that the text is empty", () => {
    expect(() => workspaceKey("")).toThrow("workspaceKey: the text is empty");
  });
});

describe("PATH_PART_PATTERN", () => {
  test.each(["FAC-12", "fac-12-a1b2c3", "10042", "run_3", "v1.2", "a.b.c", "prompt.md", "stream.jsonl", "x.locked", "lock"])(
    "permits '%s'",
    (part) => {
      expect(PATH_PART_PATTERN.test(part)).toBe(true);
    },
  );

  test.each([
    ["an empty value", ""],
    ["the current directory", "."],
    ["the parent directory", ".."],
    ["an option of a command", "-D"],
    ["an option of a command", "-f"],
    ["an option of a command", "--force"],
    ["a hidden file", ".hidden"],
    ["a first character that is not a letter or a digit", "_a"],
    ["two dots", "a..b"],
    ["two dots at the start", ".._a_b"],
    ["a dot at the end", "x."],
    [".lock at the end", "x.lock"],
    ["a slash", "a/b"],
    ["a backslash", "a\\b"],
    ["a space", "a b"],
    ["a line end", "FAC-1\n"],
    ["a control character", "a\u0000b"],
    ["a shell character", "a;b"],
    ["a shell character", "a$b"],
    ["a shell character", "a`b"],
    ["a character that git refuses in a branch name", "a~b"],
    ["a character that git refuses in a branch name", "a:b"],
    ["a character that git refuses in a branch name", "a@{b"],
    ["a letter outside ASCII", "é"],
  ])("refuses %s: '%s'", (_form, part) => {
    expect(PATH_PART_PATTERN.test(part)).toBe(false);
  });
});
