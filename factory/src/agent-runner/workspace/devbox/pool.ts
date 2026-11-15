import { createHash } from "node:crypto";

export interface Pool {
  readonly namePrefix: string;
  readonly devboxes: readonly Devbox[];
}

export type Devbox =
  | { readonly name: string; readonly state: "free" }
  | { readonly name: string; readonly state: "inUse"; readonly key: string }
  | { readonly name: string; readonly state: "inReset" };

export interface PoolLimits {
  readonly maxWorkspaces: number;
  readonly poolSize: number;
}

export function poolWithEachDevboxFree(namePrefix: string, names: readonly string[]): Pool {
  const isExactlyPrefixAndNumber = (name: string): boolean =>
    name.startsWith(namePrefix) && /^(0|[1-9][0-9]*)$/.test(name.slice(namePrefix.length));
  return { namePrefix, devboxes: names.filter(isExactlyPrefixAndNumber).map((name) => ({ name, state: "free" })) };
}

export function take(pool: Pool, key: string, limits: PoolLimits): { pool: Pool; name: string } | null {
  const ofKey = pool.devboxes.find((devbox) => devbox.state === "inUse" && devbox.key === key);
  if (ofKey !== undefined) return { pool, name: ofKey.name };
  const free = pool.devboxes.find((devbox) => devbox.state === "free");
  if (free !== undefined) return { pool: move(pool, free.name, "free", { name: free.name, state: "inUse", key }), name: free.name };
  if (pool.devboxes.length >= limits.maxWorkspaces) return null;
  const name = unusedName(pool);
  return { pool: { ...pool, devboxes: [...pool.devboxes, { name, state: "inUse", key }] }, name };
}

export function fill(pool: Pool, limits: PoolLimits): { pool: Pool; created: readonly string[] } {
  const created: string[] = [];
  let filled = pool;
  while (
    filled.devboxes.filter((devbox) => devbox.state === "free").length < limits.poolSize &&
    filled.devboxes.length < limits.maxWorkspaces
  ) {
    const name = unusedName(filled);
    created.push(name);
    filled = { ...filled, devboxes: [...filled.devboxes, { name, state: "free" }] };
  }
  return { pool: filled, created };
}

export function startReset(pool: Pool, name: string): Pool {
  return move(pool, name, "inUse", { name, state: "inReset" });
}

export function endReset(pool: Pool, name: string): Pool {
  return move(pool, name, "inReset", { name, state: "free" });
}

export function remove(pool: Pool, name: string): Pool {
  return { ...pool, devboxes: pool.devboxes.filter((devbox) => devbox.name !== name) };
}

export function devboxNamePrefix(host: string, project: string, template: string, preset: string): string {
  const coderNameMaxChars = 32;
  const charsLeftForTheNumber = 17;
  const hashChars = coderNameMaxChars - "factory--".length - charsLeftForTheNumber;
  const hash = createHash("sha256").update(JSON.stringify([host, project, template, preset])).digest("hex").slice(0, hashChars);
  return `factory-${hash}-`;
}

function move(pool: Pool, name: string, from: Devbox["state"], to: Devbox): Pool {
  const devbox = pool.devboxes.find((candidate) => candidate.name === name);
  if (devbox?.state !== from) {
    const found = devbox === undefined ? "not in the pool" : `'${devbox.state}'`;
    throw new Error(`the devbox '${name}' is ${found}. Only a devbox that is '${from}' can become '${to.state}'.`);
  }
  return { ...pool, devboxes: pool.devboxes.map((candidate) => (candidate.name === name ? to : candidate)) };
}

function unusedName(pool: Pool): string {
  const used = new Set(pool.devboxes.map(({ name }) => name));
  let number = 0;
  while (used.has(`${pool.namePrefix}${number}`)) number += 1;
  return `${pool.namePrefix}${number}`;
}
