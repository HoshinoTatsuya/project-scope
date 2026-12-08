import type { ConnectionDisplay } from './connection-display.type';

/** A connection taken from the environment (`connectionFromEnv`). */
export interface ConnectionSettings {
  /** The URL; undefined with `--pg-env` (the driver reads the libpq variables itself). */
  readonly connectionString: string | undefined;
  readonly display: ConnectionDisplay;
}
