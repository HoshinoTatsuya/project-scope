import type { RelationPosition } from './relation-position.type';

/** A routine created by migrations: what the gate knows about it from the text. One entry per overload. */
export interface RoutineFacts {
  /** The argument list as written, without the outer parentheses. */
  readonly arguments: string;
  /** Runs with the owner's rights. */
  definer: boolean;
  /** The body cannot be read: dynamic SQL, a placeholder of the migration tool or a language other than sql and plpgsql. */
  readonly opaque: boolean;
  /** Has `TRUNCATE` or `COPY`: which rows they leave is not worked out. */
  readonly bulk: boolean;
  /** Calls a function that reads server files. */
  readonly readsFiles: boolean;
  /** The names in the text: scope tables, views over them and calls of other routines are looked up among them. */
  names: readonly string[];
  /** The relations the body changes: their triggers run with the rights the body has. */
  readonly changes: readonly RelationPosition[];
  /** The tables under `TRUNCATE … CASCADE`: the tables that reference them are erased too. */
  readonly truncated: readonly string[];
  /** The migration where the routine became like this. */
  file: string;
}
