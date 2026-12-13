import { AsyncLocalStorage } from "node:async_hooks";

export const installContext = new AsyncLocalStorage<{
  signal: AbortSignal;
  concurrency: number;
}>();
export function checkInstall(): void {
  installContext.getStore()?.signal.throwIfAborted();
}
export function installSignal(timeout: number): AbortSignal {
  const signal = installContext.getStore()?.signal;
  return signal
    ? AbortSignal.any([signal, AbortSignal.timeout(timeout)])
    : AbortSignal.timeout(timeout);
}
export async function runInstallerTask<T>(task: {
  startAndWait(): Promise<T>;
  cancel(): Promise<void>;
}): Promise<T> {
  const signal = installContext.getStore()?.signal;
  signal?.throwIfAborted();
  let canceling: Promise<void> | undefined;
  const cancel = (): void => {
    canceling = task.cancel().catch(() => undefined);
  };
  const result = task.startAndWait();
  signal?.addEventListener("abort", cancel, { once: true });
  try {
    const value = await result;
    signal?.throwIfAborted();
    return value;
  } finally {
    signal?.removeEventListener("abort", cancel);
    await canceling;
  }
}
