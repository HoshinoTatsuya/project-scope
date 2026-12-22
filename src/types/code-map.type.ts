import type { ChangeOrigin } from './change-origin.type';
import type { ChangeRights } from './change-rights.type';
import type { CodeEntrance } from './code-entrance.type';
import type { CodeFacts } from './code-facts.type';
import type { CodeRoleFacts } from './code-role-facts.type';

/** Everything the walk over code with owner rights needs (`codeWalk`), read from the catalog beforehand. */
export interface CodeMap {
  readonly code: ReadonlyMap<string, CodeFacts>;
  readonly roles: ReadonlyMap<string, CodeRoleFacts>;
  readonly entrances: readonly CodeEntrance[];
  readonly rights: ChangeRights;
  /** The changes of shared tables that cascade into a scope table. */
  readonly cascades: readonly ChangeOrigin[];
  /**
   * For a relation, the relations whose name in a body means a query to it: itself and the views with the rights of
   * the caller over it.
   */
  readonly aliases: ReadonlyMap<string, ReadonlySet<string>>;
  /** Views over scope tables and their inheritance ancestors. */
  readonly derived: ReadonlySet<string>;
  /** The printed name of a relation. */
  readonly display: ReadonlyMap<string, string>;
}
