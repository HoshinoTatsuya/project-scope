import type { ProjectScope } from '../types/project-scope.type';

/** The scope of a call and where it came from: the config file (path and text) or the flags (both null). */
export interface ScopeInput {
  readonly scope: ProjectScope;
  readonly configPath: string | null;
  readonly configText: string | null;
}
