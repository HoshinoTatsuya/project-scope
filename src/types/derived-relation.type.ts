/** A view or a materialized view created by migrations. */
export interface DerivedRelation {
  readonly kind: 'view' | 'matview';
  /** `security_invoker` is on. */
  invoker: boolean;
  readonly file: string;
  /** Every name in the query (`referencedNames`): whether it touches scope data is decided at the end of the history. */
  names: readonly string[];
  /** The names in the position of a relation (`fromClauseNames`): the silent reads follow them. */
  relations: readonly string[];
  /** The relations it certainly reads (`viewSources`): it is dropped together with them. */
  sources: readonly string[];
}
