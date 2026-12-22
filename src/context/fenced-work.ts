import { CLIENT_MISUSE, TransactionClientMisuseError } from '@hoshinotatsuya/pg-runtime';
import type { PoolClient } from 'pg';

/**
 * The caller's work and the check after it on one transaction connection. As
 * soon as the work returned (with success or a refusal), its queries are refused with
 * `TransactionClientMisuseError` (as in pg-runtime after the end of a work): otherwise
 * a query deferred by the work (`setImmediate`, a promise not awaited) would get into
 * the transaction between its end and the check — after the context check, before COMMIT.
 *
 * The work's queries go both through the raw connection and through the drizzle `tx` — both
 * through one connection, so its `query` method itself is closed (an own
 * instance property over the prototype method) and returned to the previous
 * state before leaving: pg-runtime sends COMMIT already without it. The check after the
 * work goes through the same pg-runtime connection (under a pooler, through its filter):
 * it only reads the parameters, and the session values are reset by pg-runtime itself
 * (`resetAppSettings`).
 *
 * Only for the outermost work. A fence of a nested one would stand on the SAME connection as the queries of the outer
 * work: they would pass through it, pg-runtime would count them as queries of the nested call, and a failed nested call
 * would be undone together with a finished write of the outer work (instead of `SavepointUndoError`).
 */
export async function fencedWork<T>(
  client: PoolClient,
  work: () => Promise<T>,
  afterWork: (query: PoolClient['query']) => Promise<void>,
): Promise<T> {
  const target = client as unknown as { query: unknown };
  const send = client.query.bind(client) as PoolClient['query'];
  const hadOwn = Object.hasOwn(client, 'query');
  const previous = hadOwn ? target.query : undefined;
  let open = true;
  target.query = (...args: unknown[]): unknown => {
    if (!open) {
      throw new TransactionClientMisuseError(CLIENT_MISUSE.afterEnd);
    }
    return (send as (...inner: unknown[]) => unknown)(...args);
  };
  try {
    const result = await work();
    open = false;
    await afterWork(send);
    return result;
  } finally {
    open = false;
    if (hadOwn) {
      target.query = previous;
    } else {
      delete target.query;
    }
  }
}
