/** The files of a migrations directory (paths relative to the directory, with `/`). */
export interface MigrationDirectory {
  /** Files that the layout tool sees: the top level or the whole tree. */
  readonly visible: readonly string[];
  /** Files of subdirectories that the tool does not walk (golang-migrate, dbmate). */
  readonly nested: readonly string[];
}
