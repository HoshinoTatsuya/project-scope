import type { ConnectionDisplay } from '../cli-kit/connection-display.type';
import type { ConnectionSettings } from '../cli-kit/connection-settings.type';
import type { CliSession } from './cli-session.type';

/** Everything the CLI touches outside itself (the bin wires the process; specs may wire their own). */
export interface ProjectScopeCliIo {
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly cwd: string;
  readonly toolVersion: string;
  /** Raw writers: the CLI passes every text through its scrubber before calling them. */
  readonly stdout: (text: string) => void;
  readonly stderr: (text: string) => void;
  readonly readFile: (path: string) => Uint8Array;
  /** Why `connect` cannot work (the driver package is missing), or null: checked before connecting (exit 2). */
  readonly driverProblem: () => string | null;
  /**
   * The host, port, database and user the driver will use: the URL with its query, then the `PG*` variables and the
   * driver's defaults. The reports answer "which database did it check" with this, not with a second parser.
   */
  readonly describe: (settings: ConnectionSettings) => ConnectionDisplay;
  /** Rejects as soon as `signal` aborts, with the socket destroyed. */
  readonly connect: (
    settings: ConnectionSettings,
    attemptTimeoutMs: number,
    signal: AbortSignal,
  ) => Promise<CliSession>;
  /** Subscribes to SIGINT/SIGTERM; returns the unsubscribe function. */
  readonly onSignal: (handler: (signal: string) => void) => () => void;
  readonly now: () => Date;
}
