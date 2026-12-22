import type { ChangeEdge } from '../types/change-edge.type';

/** The steps by what they change (`relation/event`), the index that `changeOrigins` walks. */
export function edgesByTarget(edges: readonly ChangeEdge[]): Map<string, ChangeEdge[]> {
  const index = new Map<string, ChangeEdge[]>();
  for (const edge of edges) {
    const key = `${edge.target}/${edge.target_event}`;
    const list = index.get(key);
    if (list === undefined) {
      index.set(key, [edge]);
    } else {
      list.push(edge);
    }
  }
  return index;
}
