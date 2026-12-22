/** A role under which code with owner rights runs (`codeRoleFacts`): what it can do past the scope policies. */
export interface CodeRoleFacts {
  oid: string;
  name: string;
  /** The policies do not apply: a superuser, BYPASSRLS, a member of such a role or of the cross-scope access role. */
  bypass: boolean;
  /** The session can use its rights: what the role may do is judged as the session's own. */
  reachable: boolean;
  /** It may read or write server files. */
  files: boolean;
  /** Permissive policies of its own on scope tables. */
  policies: { relation: string; name: string }[];
  /** Scope tables it may TRUNCATE. */
  truncate: string[];
  /** Scope tables whose owner's rights it has: without FORCE their policies do not apply to it. */
  owns: string[];
  /** Relations over scope data without protection whose rows it may read, change or delete. */
  exposed: string[];
  /** Routines it may execute that not everyone may. */
  execute: string[];
}
