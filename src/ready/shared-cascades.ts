import type { ChangeEdge } from '../types/change-edge.type';
import type { ChangeOrigin } from '../types/change-origin.type';
import { changeOrigins } from './change-origins';

/**
 * The changes of relations outside `guarded` that a foreign key action carries into one of them: from the work of
 * scope A such a change reaches the rows of every scope, past the policies and past the privileges on the relations in
 * between. All levels: `regions → plans → docs` with DELETE only on `regions` still deletes `docs`; a view over
 * `plans`, or the partitioned table whose partition the key references, starts the same cascade.
 */
export function sharedCascades(
  edges: ReadonlyMap<string, readonly ChangeEdge[]>,
  guarded: readonly string[],
): ChangeOrigin[] {
  const inside = new Set(guarded);
  return guarded.flatMap((relation) =>
    (['DELETE', 'UPDATE'] as const).flatMap((event) =>
      changeOrigins(
        edges,
        { relation, event, columns: null },
        { enter: (source) => !inside.has(source) },
      ).filter((origin) => origin.key !== null),
    ),
  );
}
