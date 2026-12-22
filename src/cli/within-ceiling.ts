/**
 * The result of `work`, or a rejection after `ms` or as soon as `signal` aborts. The work itself is not stopped: the
 * caller destroys the connection it runs on.
 */
export async function withinCeiling<T>(work: Promise<T>, ms: number, signal?: AbortSignal): Promise<T> {
  const cleanup: (() => void)[] = [];
  const stopped = new Promise<never>((_resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`no answer within ${ms} ms`)), ms);
    const abort = (): void => reject(new Error('interrupted'));
    cleanup.push(
      () => clearTimeout(timer),
      () => signal?.removeEventListener('abort', abort),
    );
    if (signal?.aborted === true) {
      abort();
    } else {
      signal?.addEventListener('abort', abort, { once: true });
    }
  });
  try {
    return await Promise.race([work, stopped]);
  } finally {
    for (const step of cleanup) {
      step();
    }
  }
}
