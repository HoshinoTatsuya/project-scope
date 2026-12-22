/** A routine under the role it runs as at that point of the walk (`codeWalk`). */
export interface CodeNode {
  readonly routine: string;
  readonly role: string;
  /** Inside a foreign key action: FORCE ROW LEVEL SECURITY is off for the owner of the tables. */
  readonly unforced: boolean;
}
