/** What a work must leave in the scope parameters by its end. */
export interface ExpectedContext {
  /** The scope value; null means the context is empty (cross-scope access). */
  readonly value: string | null;
  /** The cross-scope access reason; null means there is no reason (a scope work). */
  readonly reason: string | null;
}
