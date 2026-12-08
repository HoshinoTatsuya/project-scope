/** The flags a command accepts, by kind (names without the leading dashes). */
export interface CliArgsSpec {
  readonly strings: readonly string[];
  readonly lists: readonly string[];
  readonly flags: readonly string[];
  /** The most positionals the command takes (the command name included). */
  readonly maxPositionals: number;
}
