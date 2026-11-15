export async function until<T>(condition: () => T | Promise<T>, limit: Limit): Promise<NonNullable<T>> {
  const deadline = performance.now() + limit.ms;
  for (;;) {
    const value = await condition();
    if (value) return value;
    if (performance.now() > deadline) throw new Error(`no result in ${limit.ms} ms: ${limit.what}`);
    await Bun.sleep(20);
  }
}

export interface Limit {
  ms: number;
  what: string;
}
