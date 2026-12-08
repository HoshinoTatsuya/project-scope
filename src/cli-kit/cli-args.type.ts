/** Arguments read by `readCliArgs`: string flags (the last one wins), repeatable flags, presence flags, positionals. */
export interface CliArgs {
  readonly strings: Readonly<Record<string, string>>;
  readonly lists: Readonly<Record<string, readonly string[]>>;
  readonly flags: ReadonlySet<string>;
  readonly positionals: readonly string[];
}
