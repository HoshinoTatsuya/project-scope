import { classifyConnectError } from './classify-connect-error';
import type { ConnectOutcome } from './connect-outcome.type';

/**
 * Connects with retries until `deadlineMs` (a CI service container or a database pod may still be
 * starting). Only transient causes are retried (`classifyConnectError`). Before each attempt the
 * remaining budget is checked: an attempt with less than `minAttemptMs` left (1 s by default: a DNS answer
 * or a TCP and TLS handshake to a distant server takes hundreds of milliseconds) cannot succeed and would only
 * replace the real cause with "timeout"; each attempt gets the remaining budget, at most `maxAttemptMs`.
 */
export async function connectWithDeadline<T>(
  attempt: (attemptTimeoutMs: number) => Promise<T>,
  options: {
    readonly deadlineMs: number;
    readonly signal?: AbortSignal;
    readonly now?: () => number;
    readonly minAttemptMs?: number;
    readonly maxAttemptMs?: number;
    readonly onRetry?: (failure: string, attempt: number) => void;
  },
): Promise<ConnectOutcome<T>> {
  const now = options.now ?? Date.now;
  const minAttemptMs = options.minAttemptMs ?? 1_000;
  const maxAttemptMs = options.maxAttemptMs ?? 10_000;
  const until = now() + options.deadlineMs;
  let attempts = 0;
  let pause = 250;
  let last:
    | { readonly error: unknown; readonly failure: ReturnType<typeof classifyConnectError> }
    | undefined;
  for (;;) {
    if (options.signal?.aborted === true && last !== undefined) {
      return { ok: false, ...last, attempts, interrupted: true };
    }
    attempts += 1;
    try {
      const value = await attempt(Math.max(minAttemptMs, Math.min(maxAttemptMs, until - now())));
      return { ok: true, value, attempts };
    } catch (error) {
      const failure = classifyConnectError(error);
      last = { error, failure };
      const interrupted = options.signal?.aborted === true;
      if (!failure.retryable || interrupted || until - now() - pause < minAttemptMs) {
        return { ok: false, error, failure, attempts, interrupted };
      }
      options.onRetry?.(failure.reason, attempts);
    }
    await new Promise<void>((resolve) => {
      const wake = (): void => {
        clearTimeout(timer);
        options.signal?.removeEventListener('abort', wake);
        resolve();
      };
      const timer = setTimeout(wake, pause);
      options.signal?.addEventListener('abort', wake, { once: true });
    });
    pause = Math.min(pause * 2, 2_000);
  }
}
