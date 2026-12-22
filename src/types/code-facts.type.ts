/** A function, a procedure or an aggregate outside the system schemas (`codeFacts`). */
export interface CodeFacts {
  oid: string;
  /** `regprocedure`. */
  name: string;
  owner: string;
  owner_name: string;
  definer: boolean;
  /** The session can execute it. */
  execute: boolean;
  /** Every role can execute it. */
  everyone: boolean;
  /** It is the function of an enabled event trigger. */
  event_trigger: boolean;
  /** The body names what is not in its text: dynamic SQL, a language other than sql and plpgsql. */
  opaque: boolean;
  /** The body runs statements whose verb is not in its text (`EXECUTE query`, another language). */
  verbless: boolean;
  /** The words of the body that are among `CODE_VERBS` or `SERVER_FILE_FUNCTIONS`. */
  verbs: string[];
  /** The routines whose names are among the words of the body. */
  calls: string[];
  /** The relations of the question whose names are among the words of the body. */
  names: string[];
  /** The definition sets the scope or reason parameter (`proconfig`). */
  sets_scope: boolean;
  leakproof: boolean;
}
