/** A foreign key from a scope table to a shared table with a cascade that the session role can change. */
export interface SharedCascadeFacts {
  name: string;
  child: string;
  parent: string;
  /** The key actions: `ON DELETE …`, `ON UPDATE …` — those that change the child rows. */
  actions: string[];
}
