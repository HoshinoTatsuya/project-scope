import type { ChangeEdge } from '../types/change-edge.type';
import type { ChangeOrigin } from '../types/change-origin.type';
import type { ChangePoint } from '../types/change-point.type';

/**
 * Every change that leads to `target` through the steps of `changeEdges`, `target` itself first (the shortest path of
 * each). `enter` limits the relations a chain may pass through; `ownRows` starts from a statement-level trigger, which
 * a change of the parent does not fire.
 *
 * A step from a view with the rights of the caller is no origin (the role would need its own rights on the table, and
 * then the table is one), but a chain may go on through it.
 */
export function changeOrigins(
  edges: ReadonlyMap<string, readonly ChangeEdge[]>,
  target: ChangePoint,
  options: { readonly enter?: (relation: string) => boolean; readonly ownRows?: boolean } = {},
): ChangeOrigin[] {
  const found: ChangeOrigin[] = [];
  const seen = new Set<string>();
  let layer: { readonly origin: ChangeOrigin; readonly caller: boolean }[] = [
    { origin: { ...target, path: [target.relation], key: null }, caller: false },
  ];
  while (layer.length > 0) {
    const next: typeof layer = [];
    for (const { origin, caller } of layer) {
      const id = JSON.stringify([origin.relation, origin.event, origin.columns, origin.key, caller]);
      if (seen.has(id)) {
        continue;
      }
      seen.add(id);
      if (!caller) {
        found.push(origin);
      }
      for (const edge of edges.get(`${origin.relation}/${origin.event}`) ?? []) {
        const changed = edge.target_columns;
        if (
          (options.enter !== undefined && !options.enter(edge.source)) ||
          (options.ownRows === true && edge.kind === 'child' && origin.path.length === 1) ||
          (changed !== null &&
            origin.columns !== null &&
            !origin.columns.some((column) => changed.includes(column)))
        ) {
          continue;
        }
        next.push({
          origin: {
            relation: edge.source,
            event: edge.source_event,
            columns: edge.kind === 'child' ? origin.columns : edge.source_columns,
            path: [edge.source, ...origin.path],
            key:
              origin.key ??
              (edge.kind === 'key' ? { name: edge.name ?? '', owner: edge.target_owner } : null),
          },
          caller: edge.caller,
        });
      }
    }
    layer = next;
  }
  return found;
}
