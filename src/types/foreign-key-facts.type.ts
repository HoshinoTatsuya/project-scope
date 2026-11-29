/** A foreign key that references a scope table. */
export interface ForeignKeyFacts {
  name: string;
  child: string;
  parent: string;
  /** The scope column of the referencing table stands in the key paired with the scope column of the parent. */
  paired: boolean;
}
