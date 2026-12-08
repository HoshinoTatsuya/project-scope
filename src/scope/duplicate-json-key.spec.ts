import { duplicateJsonKey } from './duplicate-json-key';

describe('duplicateJsonKey', () => {
  it.each([
    ['{"a":1,"a":2}', 'a'],
    ['{"version":1,"tables":["x"],"tables":["y"]}', 'tables'],
    ['{"a\\"b":1,"a\\"b":2}', 'a"b'],
    ['{"a":1,"b":{"a":2},"c":[{"a":3},{"a":4}]}', null],
    ['{"a":"a","b":"a,\\"a\\":"}', null],
    ['[{"a":1},{"a":1}]', null],
  ])('%s → %p', (text, key) => {
    JSON.parse(text);
    expect(duplicateJsonKey(text)).toBe(key);
  });
});
