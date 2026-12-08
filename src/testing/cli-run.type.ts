/** One run of the built CLI: exit code, the streams and every file the run left in its directory. */
export interface CliRun {
  readonly code: number | null;
  readonly stdout: string;
  readonly stderr: string;
  readonly files: Readonly<Record<string, string>>;
}
