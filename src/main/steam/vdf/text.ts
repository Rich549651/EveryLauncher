/** Minimal read-only text VDF parser. Keys are lowercased because Steam varies their case. */
export type TextMap = Map<string, TextValue>;
type TextValue = string | TextMap;

const TOKEN = /\s+|\/\/[^\n]*|"((?:\\[\s\S]|[^"\\])*)"|([{}])|(\[[^\]\n]*\])|([^\s"{}]+)/y;
const ESCAPES: Record<string, string> = { n: '\n', t: '\t' };

export function parseText(source: string): TextMap {
  const text = source.replace(/^\uFEFF/, '');
  const root: TextMap = new Map();
  const stack: TextMap[] = [root];
  let key: string | undefined;
  TOKEN.lastIndex = 0;
  while (TOKEN.lastIndex < text.length) {
    const at = TOKEN.lastIndex;
    const match = TOKEN.exec(text);
    if (!match) throw new Error(`Invalid VDF text at offset ${at}`);
    const [, quoted, brace, , bare] = match;
    const current = stack[stack.length - 1]!;
    if (brace === '{') {
      if (key === undefined) throw new Error(`Unexpected { at offset ${at}`);
      const child: TextMap = new Map();
      current.set(key, child);
      stack.push(child);
      key = undefined;
    } else if (brace === '}') {
      if (key !== undefined || stack.length === 1) throw new Error(`Unexpected } at offset ${at}`);
      stack.pop();
    } else if (quoted !== undefined || bare !== undefined) {
      const value = quoted?.replace(/\\([\s\S])/g, (_, c: string) => ESCAPES[c] ?? c) ?? bare!;
      if (key === undefined) key = value.toLowerCase();
      else {
        current.set(key, value);
        key = undefined;
      }
    }
  }
  if (stack.length !== 1 || key !== undefined) throw new Error('Unexpected end of VDF text');
  return root;
}
