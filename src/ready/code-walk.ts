import type { CodeMap } from '../types/code-map.type';
import type { CodeNode } from '../types/code-node.type';
import type { DefinerCause } from '../types/definer-cause.type';
import { codeNextNodes } from './code-next-nodes';
import { codeNodeCause } from './code-node-cause';
import { codeNodeKey } from './code-node-key';

/**
 * For each of `roots` the nearest reason why it leads past the scope policies (by `codeNodeKey`); a root that is not
 * in the answer does not.
 *
 * The graph is walked once for all roots: forward to collect the nodes and their reasons, then backward from the
 * reasons. The cost is the size of the graph, not the number of roots times it: databases with logic in functions
 * have thousands of them.
 */
export function codeWalk(map: CodeMap, roots: readonly CodeNode[]): Map<string, DefinerCause> {
  const nodes = new Map<string, CodeNode>();
  const previous = new Map<string, string[]>();
  const queue = [...roots];
  for (let index = 0; index < queue.length; index += 1) {
    const node = queue[index] as CodeNode;
    const key = codeNodeKey(node);
    if (nodes.has(key)) {
      continue;
    }
    nodes.set(key, node);
    for (const next of codeNextNodes(map, node)) {
      const nextKey = codeNodeKey(next);
      const list = previous.get(nextKey);
      if (list === undefined) {
        previous.set(nextKey, [key]);
      } else {
        list.push(key);
      }
      queue.push(next);
    }
  }
  const reasons = new Map<string, DefinerCause & { readonly routine: string }>();
  let layer: string[] = [];
  for (const [key, node] of nodes) {
    const cause = codeNodeCause(map, node);
    if (cause !== null) {
      reasons.set(key, { ...cause, via: null, routine: node.routine });
      layer.push(key);
    }
  }
  while (layer.length > 0) {
    const next: string[] = [];
    for (const key of layer) {
      const reason = reasons.get(key) as DefinerCause & { readonly routine: string };
      for (const caller of previous.get(key) ?? []) {
        if (!reasons.has(caller)) {
          reasons.set(caller, reason);
          next.push(caller);
        }
      }
    }
    layer = next;
  }
  const answer = new Map<string, DefinerCause>();
  for (const root of roots) {
    const key = codeNodeKey(root);
    const reason = reasons.get(key);
    if (reason !== undefined) {
      const { routine, ...cause } = reason;
      answer.set(key, {
        ...cause,
        via: routine === root.routine ? null : (map.code.get(routine)?.name ?? routine),
      });
    }
  }
  return answer;
}
