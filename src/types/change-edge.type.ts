import type { ChangeEvent } from './change-event.type';

/**
 * One step by which the server turns a change of one relation into a change of another, without asking the role that
 * made the first one for rights on the second (`changeEdges`).
 */
export interface ChangeEdge {
  /** `key`: a foreign key action; `child`: a partition or a child; `view`: an updatable view; `rule`: a rewrite rule. */
  kind: 'key' | 'child' | 'view' | 'rule';
  /** The foreign key or the rule; null for the others. */
  name: string | null;
  source: string;
  source_event: ChangeEvent;
  /** The columns of the source that an UPDATE has to touch for the step to happen; null means any. */
  source_columns: string[] | null;
  target: string;
  target_event: ChangeEvent;
  /** The columns of the target that the step changes; null means any. */
  target_columns: string[] | null;
  /** The owner of the target: a foreign key action runs as this role. */
  target_owner: string;
  /** The target is changed with the rights of the caller (`security_invoker`): the role needs its own rights on it. */
  caller: boolean;
}
