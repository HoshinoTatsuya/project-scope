import type { ChangePoint } from './change-point.type';

/** A change that leads to the target through zero or more steps (`changeOrigins`). */
export interface ChangeOrigin extends ChangePoint {
  /** The relations from this one to the target, both included. */
  readonly path: readonly string[];
  /** The foreign key action nearest to the target: its name and the role it runs as; null means no key on the way. */
  readonly key: { readonly name: string; readonly owner: string } | null;
}
