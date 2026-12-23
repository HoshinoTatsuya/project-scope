import type { DataChange } from './data-change.type';

/** A name of a statement that stands where a relation stands. */
export interface RelationPosition {
  readonly name: string;
  /** The command that changes the relation; null: the relation is only read. */
  readonly changedBy: DataChange | null;
}
