import { sameArguments } from './same-arguments';

describe('sameArguments', () => {
  it.each([
    ['', ''],
    ['q text', 'text'],
    ['a int, b timestamptz DEFAULT now()', 'integer, timestamp with time zone'],
    ['IN a varchar(10), OUT total bigint', 'character varying'],
    ['VARIADIC list int[]', 'integer[]'],
    ['p numeric(10, 2)', 'p decimal'],
    ['x double precision', 'float8'],
  ])('(%s) and (%s) are one overload', (left, right) => {
    expect([sameArguments(left, right), sameArguments(right, left)]).toEqual([true, true]);
  });

  it.each([
    ['q text', 'int'],
    ['a int', ''],
    ['a int, b int', 'int'],
    ['a int[]', 'int'],
  ])('(%s) and (%s) are different overloads', (left, right) => {
    expect([sameArguments(left, right), sameArguments(right, left)]).toEqual([false, false]);
  });
});
