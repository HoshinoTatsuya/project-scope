import type { CodeNode } from '../types/code-node.type';

/** The identity of a node of the walk in a map. */
export function codeNodeKey(node: CodeNode): string {
  return `${node.routine}/${node.role}/${node.unforced ? 'unforced' : 'forced'}`;
}
