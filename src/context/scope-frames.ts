import { AsyncLocalStorage } from 'node:async_hooks';

import type { ScopeFrame } from '../types/scope-frame.type';

/**
 * Open scope works in the current call chain. One instance per copy of
 * the package: two copies in a monorepo do not see each other — a known limit
 * (the same as for pg-runtime transactions).
 */
export const SCOPE_FRAMES = new AsyncLocalStorage<readonly ScopeFrame[]>();
