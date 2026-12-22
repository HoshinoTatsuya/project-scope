import type { ScopeFrame } from '../types/scope-frame.type';

/**
 * The scope frame is open for exactly one attempt of the work, not for the transaction around it. COMMIT, the
 * connection cleanup and the pause between attempts come after the work: a `withScope` started then (a timer, a
 * promise not awaited) is a call of its own and takes the full path with its own context. With a frame open until the
 * end of the transaction it was taken for a nested call, while the outer transaction no longer accepted one, and
 * its work ran WITHOUT a scope context.
 */
export async function duringWork<T>(frame: ScopeFrame, attempt: () => Promise<T>): Promise<T> {
  frame.active = true;
  frame.returned = false;
  try {
    return await attempt();
  } finally {
    frame.active = false;
  }
}
