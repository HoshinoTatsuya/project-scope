/**
 * The rights of roles on relations by `role/relation/event` (`changeRights`): the columns the right is limited to,
 * null means the whole relation, no entry means no right. `role` is an oid or `session`: any role whose rights the
 * session can use.
 */
export type ChangeRights = ReadonlyMap<string, readonly string[] | null>;
