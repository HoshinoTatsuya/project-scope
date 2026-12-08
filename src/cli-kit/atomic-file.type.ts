/** A report file opened before the work (`openAtomicFile`): written whole at the end, or not at all. */
export interface AtomicFile {
  readonly path: string;
  /** Writes the content to the temporary file and renames it over `path`. */
  write(content: string): void;
  /** Removes the temporary file without writing `path`. */
  discard(): void;
}
