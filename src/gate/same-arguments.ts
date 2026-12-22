import { splitTopLevelCommas } from './split-top-level-commas';

/**
 * Whether two argument lists of a routine name the same overload. The list of CREATE carries names, modes and defaults,
 * the one of DROP or ALTER often only types, so each argument is compared by its possible readings: the whole text
 * as a type, and the text without its first word (the argument name). OUT arguments are not part of the identity.
 * Only `public` and `pg_catalog` are left out of a type name: a type of another schema is another type.
 */
export function sameArguments(left: string, right: string): boolean {
  const aliases: Readonly<Record<string, string>> = {
    int: 'integer',
    int4: 'integer',
    int8: 'bigint',
    int2: 'smallint',
    bool: 'boolean',
    float8: 'double precision',
    float: 'double precision',
    float4: 'real',
    varchar: 'character varying',
    char: 'character',
    bpchar: 'character',
    decimal: 'numeric',
    dec: 'numeric',
    timestamptz: 'timestamp with time zone',
    'timestamp without time zone': 'timestamp',
    timetz: 'time with time zone',
    'time without time zone': 'time',
  };
  const type = (text: string): string => {
    const bare = text
      .replace(/^float ?\( ?(\d+) ?\)/, (_, digits: string) => (Number(digits) < 25 ? 'real' : 'float8'))
      .replace(/ ?\([^)]*\)/g, '')
      .replace(/"([a-z_][a-z0-9_$]*)"/g, '$1')
      .replace(/^(?:pg_catalog|public) ?\. ?/, '');
    const array = /(?: ?\[[^\]]*\])+$/.exec(bare)?.[0] ?? '';
    const base = bare.slice(0, bare.length - array.length).trim();
    return `${aliases[base] ?? base}${array === '' ? '' : '[]'}`;
  };
  const readings = (list: string): string[][] =>
    splitTopLevelCommas(list)
      .map((argument) =>
        argument
          .toLowerCase()
          .replace(/(?: default\b| ?=).*$/, '')
          .trim(),
      )
      // The mode stands before the name or after it: `OUT total int`, `total OUT int`.
      .filter((argument) => !/^(?:\S+ )?out /.test(argument))
      .map((argument) => {
        const own = argument.replace(/^(\S+ )?(?:in|inout|variadic) /, '$1');
        const space = own.indexOf(' ');
        const unnamed = own.slice(space + 1);
        // `timestamp with time zone` is one type of several words, not an argument named `timestamp`.
        return space === -1 || /^(?:with|without) time zone\b|^(?:precision|varying)\b/.test(unnamed)
          ? [type(own)]
          : [type(own), type(unnamed)];
      });
  const [first, second] = [readings(left), readings(right)];
  return (
    first.length === second.length &&
    first.every((candidates, index) => candidates.some((candidate) => second[index]?.includes(candidate)))
  );
}
