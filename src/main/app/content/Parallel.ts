// Wait for every active worker before callers remove staging files on failure.
export async function parallelEach<T>(
  items: readonly T[],
  concurrency: number,
  work: (item: T, index: number) => Promise<void>,
  signal?: AbortSignal,
): Promise<void> {
  let next = 0;
  let failed = false;
  let failure: unknown;
  await Promise.all(
    Array.from(
      { length: Math.min(items.length, Math.max(1, concurrency)) },
      async () => {
        while (!failed) {
          const index = next++;
          if (index >= items.length) return;
          try {
            signal?.throwIfAborted();
            await work(items[index], index);
          } catch (error) {
            failed = true;
            failure ??= error;
          }
        }
      },
    ),
  );
  if (failed) throw failure;
  signal?.throwIfAborted();
}
