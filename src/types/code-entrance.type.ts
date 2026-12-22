import type { ChangePoint } from './change-point.type';

/** A change or a query that runs a routine whose name is not in the text: a trigger, a function in a view (`codeEntrances`). */
export interface CodeEntrance extends ChangePoint {
  readonly routine: string;
  readonly how: 'trigger' | 'view';
  /** The role it runs as unless it is SECURITY DEFINER; null means the role that made the change. */
  readonly owner: string | null;
  /** It runs inside a foreign key action: FORCE ROW LEVEL SECURITY is off for the owner of the tables. */
  readonly unforced: boolean;
  /** The relations from the change to the table of the trigger. */
  readonly path: readonly string[];
}
