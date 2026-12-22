import type { CodeFacts } from '../types/code-facts.type';
import type { CodeMap } from '../types/code-map.type';
import type { CodeNode } from '../types/code-node.type';
import type { CodeRoleFacts } from '../types/code-role-facts.type';
import { codeNodeKey } from './code-node-key';
import { codeWalk } from './code-walk';

const routine = (oid: string, over: Partial<CodeFacts> = {}): CodeFacts => ({
  oid,
  name: `${oid}()`,
  owner: 'plain',
  owner_name: 'plain',
  definer: true,
  execute: true,
  everyone: true,
  event_trigger: false,
  opaque: false,
  verbless: false,
  verbs: [],
  calls: [],
  names: [],
  sets_scope: false,
  leakproof: false,
  ...over,
});
const role = (oid: string, over: Partial<CodeRoleFacts> = {}): CodeRoleFacts => ({
  oid,
  name: oid,
  bypass: false,
  reachable: false,
  files: false,
  policies: [],
  truncate: [],
  owns: [],
  exposed: [],
  execute: [],
  ...over,
});
const mapOf = (routines: CodeFacts[], roles: CodeRoleFacts[]): CodeMap => ({
  code: new Map(routines.map((one) => [one.oid, one])),
  roles: new Map(roles.map((one) => [one.oid, one])),
  entrances: [],
  rights: new Map(),
  cascades: [],
  aliases: new Map(),
  derived: new Set(),
  display: new Map(),
});
const node = (oid: string, under = 'plain'): CodeNode => ({ routine: oid, role: under, unforced: false });
const ROLES = [role('plain'), role('super', { bypass: true })];

describe('codeWalk', () => {
  it('names the nearest reason and the routine where it happens; a root without one is not in the answer', () => {
    const map = mapOf(
      [
        routine('a', { calls: ['b'] }),
        routine('b', { calls: ['c'] }),
        routine('c', { owner: 'super' }),
        routine('clean', { calls: ['leaf'] }),
        routine('leaf'),
      ],
      ROLES,
    );
    const roots = [node('a'), node('c', 'super'), node('clean')];
    const answer = codeWalk(map, roots);
    expect(roots.map((one) => answer.get(codeNodeKey(one))?.via)).toEqual(['c()', null, undefined]);
    expect(answer.get(codeNodeKey(node('a')))).toEqual({
      kind: 'bypass',
      role: 'super',
      object: null,
      via: 'c()',
    });
    expect(answer.size).toBe(2);
  });

  it('a routine that the role may not execute ends the chain', () => {
    const closed = routine('c', { owner: 'super', everyone: false });
    const caller = routine('a', { calls: ['c'] });
    expect(codeWalk(mapOf([caller, closed], ROLES), [node('a')]).size).toBe(0);
    const granted = [role('plain', { execute: ['c'] }), role('super', { bypass: true })];
    expect(codeWalk(mapOf([caller, closed], granted), [node('a')]).size).toBe(1);
  });

  it('mutual recursion ends, and a body that hides its calls reaches everything the role may execute', () => {
    const circle = [routine('a', { calls: ['b'] }), routine('b', { calls: ['a'] })];
    expect(codeWalk(mapOf(circle, ROLES), [node('a')]).size).toBe(0);
    const hidden = [routine('a', { opaque: true, verbless: true }), routine('c', { owner: 'super' })];
    expect([...codeWalk(mapOf(hidden, ROLES), [node('a')]).values()]).toEqual([
      { kind: 'bypass', role: 'super', object: null, via: 'c()' },
    ]);
  });
});
