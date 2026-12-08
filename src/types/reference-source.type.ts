import type { ScopeCatalogSession } from './scope-catalog-session.type';

/**
 * Where the policy reference is built when it is not the checked session (a hot standby does not
 * write): `label` names it in an `undetermined` reason, `open` hands out a session and the function
 * that gives it back (with the error that made it unusable, if any).
 */
export interface ReferenceSource {
  readonly label: string;
  open(): Promise<{
    readonly session: ScopeCatalogSession;
    release(broken: Error | undefined): void;
  }>;
}
