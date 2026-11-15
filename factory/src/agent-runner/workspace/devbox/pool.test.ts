import { describe, expect, test } from "bun:test";
import { type Devbox, devboxNamePrefix, endReset, fill, type Pool, type PoolLimits, poolWithEachDevboxFree, remove, startReset, take } from "./pool.ts";

describe("poolWithEachDevboxFree", () => {
  test("the pool holds only a devbox name that is the prefix and a number, and each devbox is free", () => {
    const pool = poolWithEachDevboxFree(PREFIX, [
      "fac-0",
      "fac-12",
      "fac-",
      "fac-01",
      "fac-1x",
      "fac-1-old",
      "xfac-1",
      "FAC-1",
      "my-own-devbox",
    ]);

    expect(pool.devboxes).toEqual([
      { name: "fac-0", state: "free" },
      { name: "fac-12", state: "free" },
    ]);
  });
});

describe("take", () => {
  test("the same key gets the same devbox, and a different key gets a different devbox", () => {
    const first = _take(_makePool(), "FAC-1", { maxWorkspaces: 3, poolSize: 0 });
    const second = _take(first.pool, "FAC-2", { maxWorkspaces: 3, poolSize: 0 });
    const again = _take(second.pool, "FAC-1", { maxWorkspaces: 3, poolSize: 0 });

    expect(again.name).toBe(first.name);
    expect(second.name).not.toBe(first.name);
    expect(again.pool).toEqual(second.pool);
  });

  test("take gives a free devbox, and it makes no new devbox while one is free", () => {
    const pool = _makePool("fac-0", "fac-1");

    const first = _take(pool, "FAC-1", { maxWorkspaces: 5, poolSize: 0 });
    const second = _take(first.pool, "FAC-2", { maxWorkspaces: 5, poolSize: 0 });

    expect([first.name, second.name]).toEqual(["fac-0", "fac-1"]);
    expect(second.pool.devboxes).toEqual([
      { name: "fac-0", state: "inUse", key: "FAC-1" },
      { name: "fac-1", state: "inUse", key: "FAC-2" },
    ]);
  });

  test("take makes a new devbox with a name that no devbox of the pool has, when no devbox is free", () => {
    const used = _take(_makePool("fac-0", "fac-2"), "FAC-1", { maxWorkspaces: 5, poolSize: 0 });
    const full = _take(used.pool, "FAC-2", { maxWorkspaces: 5, poolSize: 0 });

    const taken = _take(full.pool, "FAC-3", { maxWorkspaces: 5, poolSize: 0 });

    expect(taken.name).toBe("fac-1");
    expect(taken.pool.devboxes).toContainEqual({ name: "fac-1", state: "inUse", key: "FAC-3" });
  });

  test("take gives null when no devbox is free and the pool has maxWorkspaces devboxes", () => {
    const limits = { maxWorkspaces: 2, poolSize: 0 };
    const full = _take(_take(_makePool(), "FAC-1", limits).pool, "FAC-2", limits).pool;

    expect(take(full, "FAC-3", limits)).toBeNull();
    expect(_take(full, "FAC-2", limits).name).toBe("fac-1");
  });

  test("take does not give a devbox in reset, and it gives the devbox after the reset", () => {
    const limits = { maxWorkspaces: 1, poolSize: 0 };
    const inReset = startReset(_take(_makePool(), "FAC-1", limits).pool, "fac-0");

    expect(take(inReset, "FAC-2", limits)).toBeNull();
    expect(take(inReset, "FAC-1", limits)).toBeNull();
    expect(_take(endReset(inReset, "fac-0"), "FAC-2", limits).name).toBe("fac-0");
  });

  test("a function gives a new pool and does not change the pool that it got", () => {
    const pool = _makePool("fac-0");
    const before = structuredClone(pool);

    const taken = _take(pool, "FAC-1", LIMITS);
    fill(taken.pool, LIMITS);
    endReset(startReset(taken.pool, "fac-0"), "fac-0");
    remove(taken.pool, "fac-0");

    expect(pool).toEqual(before);
    expect(taken.pool.devboxes).toEqual([{ name: "fac-0", state: "inUse", key: "FAC-1" }]);
  });
});

describe("fill", () => {
  test("fill makes free devboxes until poolSize devboxes are free", () => {
    const { pool, created } = fill(_makePool("fac-1"), { maxWorkspaces: 10, poolSize: 3 });

    expect(created).toEqual(["fac-0", "fac-2"]);
    expect(_count(pool, "free")).toBe(3);
  });

  test("fill makes nothing when poolSize devboxes are free", () => {
    const pool = _makePool("fac-0", "fac-1");

    expect(fill(pool, { maxWorkspaces: 10, poolSize: 2 })).toEqual({ pool, created: [] });
    expect(fill(pool, { maxWorkspaces: 10, poolSize: 0 })).toEqual({ pool, created: [] });
  });

  test("fill after a take makes one free devbox in the place of the taken one", () => {
    const limits = { maxWorkspaces: 10, poolSize: 2 };
    const taken = _take(fill(_makePool(), limits).pool, "FAC-1", limits);

    const { pool, created } = fill(taken.pool, limits);

    expect(created).toEqual(["fac-2"]);
    expect(_count(pool, "free")).toBe(2);
    expect(_count(pool, "inUse")).toBe(1);
  });

  test("fill stops at maxWorkspaces, with fewer free devboxes than poolSize", () => {
    const limits = { maxWorkspaces: 3, poolSize: 2 };
    const used = _take(_take(fill(_makePool(), limits).pool, "FAC-1", limits).pool, "FAC-2", limits).pool;

    const { pool, created } = fill(used, limits);

    expect(created).toEqual(["fac-2"]);
    expect(pool.devboxes).toHaveLength(3);
    expect(fill(pool, limits).created).toEqual([]);
  });

  test("a devbox in reset is not a free devbox for fill, and it is a devbox of the pool for maxWorkspaces", () => {
    const limits = { maxWorkspaces: 2, poolSize: 1 };
    const inReset = startReset(_take(_makePool(), "FAC-1", limits).pool, "fac-0");

    const { pool, created } = fill(inReset, limits);

    expect(created).toEqual(["fac-1"]);
    expect(fill(pool, limits).created).toEqual([]);
  });
});

describe("the pool in use", () => {
  test("no sequence of take, fill, reset, and remove makes more devboxes than maxWorkspaces, two devboxes with one name, or two devboxes for one key", () => {
    const limits = { maxWorkspaces: 4, poolSize: 2 };
    let pool = fill(_makePool("fac-0"), limits).pool;
    let seed = 7;
    const next = (below: number): number => {
      seed = (seed * 1103515245 + 12345) % 2147483648;
      return seed % below;
    };

    for (let step = 0; step < 2000; step += 1) {
      const devbox = pool.devboxes[next(Math.max(pool.devboxes.length, 1))];
      const action = next(5);
      if (action === 0 || action === 1) pool = take(pool, `FAC-${next(8)}`, limits)?.pool ?? pool;
      else if (action === 2) pool = fill(pool, limits).pool;
      else if (action === 3 && devbox?.state === "inUse") pool = startReset(pool, devbox.name);
      else if (action === 3 && devbox?.state === "inReset") pool = endReset(pool, devbox.name);
      else if (action === 4 && devbox?.state === "inReset") pool = remove(pool, devbox.name);

      const names = pool.devboxes.map(({ name }) => name);
      const keys = pool.devboxes.flatMap((each) => (each.state === "inUse" ? [each.key] : []));
      expect(pool.devboxes.length).toBeLessThanOrEqual(limits.maxWorkspaces);
      expect(new Set(names).size).toBe(names.length);
      expect(new Set(keys).size).toBe(keys.length);
    }
  });

  test("a devbox that a key gave back serves a different key", () => {
    const limits = { maxWorkspaces: 1, poolSize: 1 };
    const first = _take(fill(_makePool(), limits).pool, "FAC-1", limits);

    const second = _take(endReset(startReset(first.pool, first.name), first.name), "FAC-2", limits);

    expect(second.name).toBe(first.name);
    expect(second.pool.devboxes).toEqual([{ name: first.name, state: "inUse", key: "FAC-2" }]);
  });

  test("a removed devbox is not in the pool, and its name is free for a new devbox", () => {
    const limits = { maxWorkspaces: 1, poolSize: 0 };
    const inReset = startReset(_take(_makePool(), "FAC-1", limits).pool, "fac-0");

    const removed = remove(inReset, "fac-0");

    expect(removed.devboxes).toEqual([]);
    expect(_take(removed, "FAC-2", limits).name).toBe("fac-0");
  });

  test("startReset fails for a devbox that no key uses, and endReset fails for a devbox that is not in reset", () => {
    const pool = _makePool("fac-0");

    expect(() => startReset(pool, "fac-0")).toThrow("the devbox 'fac-0' is 'free'. Only a devbox that is 'inUse' can become 'inReset'.");
    expect(() => startReset(pool, "fac-9")).toThrow("the devbox 'fac-9' is not in the pool");
    expect(() => endReset(pool, "fac-0")).toThrow("Only a devbox that is 'inReset' can become 'free'.");
  });
});

describe("devboxNamePrefix", () => {
  test("a devbox name has only the characters that Coder permits and 32 characters at most, for a long template and preset", () => {
    const prefix = devboxNamePrefix("host.example.com", "demo", "a template with spaces and $ and ' ".repeat(20), "--preset=../x".repeat(20));

    const name = `${prefix}${Number.MAX_SAFE_INTEGER}`;

    expect(name).toMatch(/^[a-zA-Z0-9]+(?:-[a-zA-Z0-9]+)*$/);
    expect(name.length).toBeLessThanOrEqual(32);
    expect(prefix).toMatch(/^factory-[0-9a-f]{6}-$/);
  });

  test("the same machine, project, template, and preset give the same prefix, and a change of one of them gives a different prefix", () => {
    const prefix = devboxNamePrefix("host-a", "demo", "devbox", "large");

    expect(devboxNamePrefix("host-a", "demo", "devbox", "large")).toBe(prefix);
    expect(devboxNamePrefix("host-b", "demo", "devbox", "large")).not.toBe(prefix);
    expect(devboxNamePrefix("host-a", "demo-2", "devbox", "large")).not.toBe(prefix);
    expect(devboxNamePrefix("host-a", "demo", "devbox-2", "large")).not.toBe(prefix);
    expect(devboxNamePrefix("host-a", "demo", "devbox", "small")).not.toBe(prefix);
    expect(devboxNamePrefix("host-a", "demo", "devboxlarge", "")).not.toBe(devboxNamePrefix("host-a", "demo", "devbox", "large"));
    expect(devboxNamePrefix("host-a", "demodevbox", "", "large")).not.toBe(devboxNamePrefix("host-a", "demo", "devbox", "large"));
  });
});

const PREFIX = "fac-";
const LIMITS: PoolLimits = { maxWorkspaces: 3, poolSize: 1 };

function _makePool(...names: string[]): Pool {
  return poolWithEachDevboxFree(PREFIX, names);
}

function _take(pool: Pool, key: string, limits: PoolLimits): { pool: Pool; name: string } {
  const taken = take(pool, key, limits);
  if (taken === null) throw new Error(`the pool gave no devbox to the key '${key}'`);
  return taken;
}

function _count(pool: Pool, state: Devbox["state"]): number {
  return pool.devboxes.filter((devbox) => devbox.state === state).length;
}
