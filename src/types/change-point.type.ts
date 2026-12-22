import type { ChangeEvent } from './change-event.type';

/** An event on a relation, at the start, in the middle or at the end of a chain of changes. */
export interface ChangePoint {
  readonly relation: string;
  readonly event: ChangeEvent;
  /** The columns the UPDATE has to touch; null means any of them. */
  readonly columns: readonly string[] | null;
}
