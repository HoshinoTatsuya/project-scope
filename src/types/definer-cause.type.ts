/** Why code with owner rights is a way past the scope policies. */
export interface DefinerCause {
  /**
   * - `bypass`: the role bypasses the policies;
   * - `policy`: a permissive policy of its own opens rows to it;
   * - `relation`: the code queries a relation over scope data that has no protection;
   * - `truncate`: the role may TRUNCATE a scope table;
   * - `files`: the role may read or write server files;
   * - `cascade`: the role may change a shared table whose change cascades into a scope table;
   * - `unforced`: the code runs inside a foreign key action as the table owner, where FORCE does not apply.
   */
  kind: 'bypass' | 'policy' | 'relation' | 'truncate' | 'files' | 'cascade' | 'unforced';
  /** The role under which the code runs at that point. */
  role: string;
  /** The routine reached from the first one where this happens; null means the first one itself. */
  via: string | null;
  /** The policy (`name on table`), the relation or the chain of the cascade; null for `bypass` and `files`. */
  object: string | null;
}
