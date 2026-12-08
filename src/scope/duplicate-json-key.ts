/**
 * The first key that appears twice in one object of a JSON text, or null. `JSON.parse` keeps the LAST of
 * duplicate keys silently, so a scope.json with two `"tables"` would be checked against the second list while a
 * reviewer reads the first. The text must already be valid JSON (`JSON.parse` succeeded): the scanner only
 * tracks strings, objects and arrays.
 */
export function duplicateJsonKey(text: string): string | null {
  const frames: { readonly object: boolean; readonly keys: Set<string>; expectKey: boolean }[] = [];
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index];
    const frame = frames[frames.length - 1];
    if (char === '"') {
      let end = index + 1;
      while (end < text.length && text[end] !== '"') {
        end += text[end] === '\\' ? 2 : 1;
      }
      if (frame?.object === true && frame.expectKey) {
        const key = JSON.parse(text.slice(index, end + 1)) as string;
        if (frame.keys.has(key)) {
          return key;
        }
        frame.keys.add(key);
        frame.expectKey = false;
      }
      index = end;
    } else if (char === '{' || char === '[') {
      frames.push({ object: char === '{', keys: new Set(), expectKey: char === '{' });
    } else if (char === '}' || char === ']') {
      frames.pop();
    } else if (char === ',' && frame?.object === true) {
      frame.expectKey = true;
    }
  }
  return null;
}
