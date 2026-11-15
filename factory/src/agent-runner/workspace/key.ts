import { createHash } from "node:crypto";
import { PATH_PART_PATTERN } from "../../config/types.ts";

export function workspaceKey(text: string): string {
  if (text === "") throw new Error("workspaceKey: the text is empty. A workspace key needs a text of one character or more.");
  if (PATH_PART_PATTERN.test(text)) return text;
  return `task-${createHash("sha256").update(text).digest("hex").slice(0, 16)}`;
}
