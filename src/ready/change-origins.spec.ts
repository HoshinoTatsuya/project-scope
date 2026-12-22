import type { ChangeEdge } from '../types/change-edge.type';
import { changeOrigins } from './change-origins';

const edge = (source: string, target: string, over: Partial<ChangeEdge> = {}): ChangeEdge => ({
  kind: 'key',
  name: `${target}_fkey`,
  source,
  source_event: 'DELETE',
  source_columns: null,
  target,
  target_event: 'DELETE',
  target_columns: null,
  target_owner: 'owner',
  caller: false,
  ...over,
});
const byTarget = (...edges: ChangeEdge[]): Map<string, ChangeEdge[]> => {
  const map = new Map<string, ChangeEdge[]>();
  for (const one of edges) {
    const key = `${one.target}/${one.target_event}`;
    map.set(key, [...(map.get(key) ?? []), one]);
  }
  return map;
};
const paths = (...args: Parameters<typeof changeOrigins>): string[] =>
  changeOrigins(...args).map(({ path, event }) => `${event} ${path.join('>')}`);
const DELETED = { relation: 'docs', event: 'DELETE', columns: null } as const;

describe('changeOrigins', () => {
  it('every level of a chain, the target first; a cycle of keys ends', () => {
    const edges = byTarget(edge('plans', 'docs'), edge('regions', 'plans'), edge('docs', 'regions'));
    expect(paths(edges, DELETED)).toEqual([
      'DELETE docs',
      'DELETE plans>docs',
      'DELETE regions>plans>docs',
      'DELETE docs>regions>plans>docs',
    ]);
  });

  it('the key of an origin is the one nearest to the target', () => {
    const edges = byTarget(
      edge('plans', 'docs', { name: 'near', target_owner: 'a' }),
      edge('regions', 'plans', { name: 'far', target_owner: 'b' }),
    );
    expect(changeOrigins(edges, DELETED).map(({ key }) => key)).toEqual([
      null,
      { name: 'near', owner: 'a' },
      { name: 'near', owner: 'a' },
    ]);
  });

  it('an UPDATE goes on only through a key over the changed columns', () => {
    const update = { source_event: 'UPDATE', target_event: 'UPDATE' } as const;
    const edges = byTarget(
      edge('plans', 'docs', { ...update, source_columns: ['id'], target_columns: ['plan_id'] }),
      edge('regions', 'plans', { ...update, source_columns: ['id'], target_columns: ['region_id'] }),
      edge('codes', 'plans', { ...update, source_columns: ['code'], target_columns: ['id', 'code'] }),
    );
    const point = { relation: 'docs', event: 'UPDATE', columns: null } as const;
    expect(paths(edges, point)).toEqual(['UPDATE docs', 'UPDATE plans>docs', 'UPDATE codes>plans>docs']);
    expect(paths(edges, { ...point, columns: ['title'] })).toEqual(['UPDATE docs']);
  });

  it('a view with the rights of the caller is no origin, a chain goes on through it', () => {
    const edges = byTarget(
      edge('mine', 'docs', { kind: 'view', caller: true }),
      edge('outer', 'mine', { kind: 'view' }),
    );
    expect(paths(edges, DELETED)).toEqual(['DELETE docs', 'DELETE outer>mine>docs']);
  });

  it('enter keeps a relation out of the chain; ownRows does not start from the parent of a partition', () => {
    const edges = byTarget(
      edge('parent', 'docs', { kind: 'child' }),
      edge('plans', 'docs'),
      edge('parent', 'plans', { kind: 'child' }),
    );
    expect(paths(edges, DELETED, { enter: (name) => name !== 'plans' })).toEqual([
      'DELETE docs',
      'DELETE parent>docs',
    ]);
    expect(paths(edges, DELETED, { ownRows: true })).toEqual([
      'DELETE docs',
      'DELETE plans>docs',
      'DELETE parent>plans>docs',
    ]);
  });
});
