export interface ScopePolicySqlOptions {
  /**
   * Which tables (by default all scope tables). Names outside the scope
   * list are allowed — for partitions of a partitioned scope table: a query
   * directly to a partition passes the partition's own policies, not the parent's.
   */
  readonly tables?: readonly string[];
}
