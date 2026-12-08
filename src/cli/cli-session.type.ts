import type { ScopeCatalogSession } from '../types/scope-catalog-session.type';

/** A connection the CLI opened: the check session, a graceful close and a hard destroy of the socket. */
export interface CliSession {
  readonly session: ScopeCatalogSession;
  close(): Promise<void>;
  /** For a session the check left unusable (a query may still run): the server rolls back on its own. */
  destroy(): void;
}
