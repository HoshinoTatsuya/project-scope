import { TRANSACTION_OPTION_NAMES } from '../constants/transaction-option-names.constant';
import type { ScopeTransactionOptions } from '../types/scope-transaction-options.type';

/**
 * The options read once, by name, into a plain object the whole call works with. A spread copies own properties only:
 * with options from a class (getters) or `Object.create(base)` it would lose `transactionPooler`, and neither the
 * pooler filter nor the connection cleanup would run. A promise, an array or a Map is refused as in pg-runtime, which
 * would otherwise see an empty object here. `for … in` adds what this package does not know by name, so an option of a
 * newer pg-runtime is passed on. `wrapFailure` keeps its `this`.
 */
export function ownTransactionOptions(
  caller: string,
  options: ScopeTransactionOptions,
): ScopeTransactionOptions {
  if (typeof options !== 'object' || options === null || Symbol.iterator in options || 'then' in options) {
    throw new Error(`${caller}: options must be an object`);
  }
  const names = new Set<string>(Object.keys(TRANSACTION_OPTION_NAMES));
  for (const name in options) {
    names.add(name);
  }
  const source = options as Readonly<Record<string, unknown>>;
  const read: Record<string, unknown> = {};
  for (const name of names) {
    const value = source[name];
    if (value !== undefined && value !== null) {
      read[name] = value;
    }
  }
  const wrapFailure = read.wrapFailure;
  if (typeof wrapFailure === 'function') {
    read.wrapFailure = (...args: unknown[]): unknown => Reflect.apply(wrapFailure, options, args);
  }
  return read as ScopeTransactionOptions;
}
