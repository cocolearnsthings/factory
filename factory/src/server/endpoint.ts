import { randomBytes } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";

export interface Endpoint {
  url: string;
  token: Secret;
  pid: number;
}

export class Secret {
  readonly #value: string;

  constructor(value: string) {
    this.#value = value;
  }

  reveal(): string {
    return this.#value;
  }

  toString(): string {
    return "<secret>";
  }

  toJSON(): string {
    return "<secret>";
  }
}

export function writeEndpoint(stateDir: string, endpoint: Endpoint): void {
  mkdirSync(stateDir, { recursive: true, mode: 0o700 });
  replaceFileAndFollowNoLink(endpointFile(stateDir), `${JSON.stringify({ ...endpoint, token: endpoint.token.reveal() })}\n`);
}

export function readEndpoint(stateDir: string): Endpoint | null {
  const file = endpointFile(stateDir);
  let text: string;
  try {
    text = readFileSync(file, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch (error) {
    throw new Error(`${file} is not JSON. If no factory process of this project runs, remove the file.`, { cause: error });
  }
  const endpoint = z.strictObject({ url: z.url(), token: z.string().min(1), pid: z.int().positive() }).safeParse(value);
  if (!endpoint.success) {
    throw new Error(
      `${file} is not a valid endpoint file. It must hold \`url\`, \`token\`, and \`pid\`. ` +
        `If no factory process of this project runs, remove the file.\n${z.prettifyError(endpoint.error)}`,
    );
  }
  return { ...endpoint.data, token: new Secret(endpoint.data.token) };
}

export function removeEndpoint(stateDir: string, endpoint: Endpoint): void {
  if (readEndpoint(stateDir)?.token.reveal() === endpoint.token.reveal()) rmSync(endpointFile(stateDir), { force: true });
}

function endpointFile(stateDir: string): string {
  return join(stateDir, "endpoint.json");
}

function replaceFileAndFollowNoLink(file: string, text: string): void {
  const failIfTheDraftExistsAlsoAsALink = "wx";
  const draft = `${file}.${randomBytes(8).toString("hex")}.tmp`;
  try {
    writeFileSync(draft, text, { mode: 0o600, flag: failIfTheDraftExistsAlsoAsALink });
    renameSync(draft, file);
  } catch (error) {
    rmSync(draft, { force: true });
    throw error;
  }
}
