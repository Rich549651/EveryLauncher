import { describe, expect, it } from 'vitest';
import { parseBinary, serializeBinary, type VdfNode } from '../../src/main/steam/vdf/binary';
import { parseText } from '../../src/main/steam/vdf/text';
import { EMPTY_SHORTCUTS } from '../../src/main/steam/shortcuts/merge';

const b = (s: string) => Buffer.from(s, 'latin1');

describe('binary VDF', () => {
  it('matches the 13-byte empty file Steam writes', () => {
    expect(EMPTY_SHORTCUTS).toEqual(b('\x00shortcuts\x00\x08\x08'));
    expect(EMPTY_SHORTCUTS).toHaveLength(13);
  });

  it('round-trips every type, odd encodings, order and extreme values', () => {
    const nodes: VdfNode[] = [
      { type: 'string', key: b('z'), value: b('\xff\xfe bad utf8') },
      { type: 'uint32', key: b('a'), value: 0xffffffff },
      { type: 'uint64', key: b('big'), value: 0xffffffffffffffffn },
      { type: 'map', key: b(''), value: [{ type: 'string', key: b('z'), value: b('') }] },
    ];
    const bytes = serializeBinary(nodes);
    expect(parseBinary(bytes)).toEqual(nodes);
    expect(serializeBinary(parseBinary(bytes))).toEqual(bytes);
  });

  it('rejects a file cut at any point', () => {
    const bytes = serializeBinary([{ type: 'map', key: b('m'), value: [{ type: 'uint32', key: b('n'), value: 7 }] }]);
    for (let length = 0; length < bytes.length; length++) {
      expect(() => parseBinary(bytes.subarray(0, length))).toThrow();
    }
  });

  it('rejects trailing bytes, unknown types and absurd nesting', () => {
    expect(() => parseBinary(Buffer.concat([EMPTY_SHORTCUTS, b('x')]))).toThrow(/unexpected bytes/);
    expect(() => parseBinary(b('\x03k\x00....\x08'))).toThrow(/Unknown value type 3/);
    expect(() => parseBinary(b('\x00k\x00'.repeat(100)))).toThrow(/deeply/);
  });

  it('refuses to write a string containing a zero byte', () => {
    expect(() => serializeBinary([{ type: 'string', key: b('k'), value: b('a\0b') }])).toThrow(/zero byte/);
  });
});

describe('text VDF', () => {
  it('parses nesting, escapes, comments and unquoted tokens', () => {
    const root = parseText('// c\n"Users"\n{\n "1" { "Name" "a \\"q\\" \\\\ {b}" flag 1 [$LINUX] }\n}\n');
    const user = (root.get('users') as Map<string, unknown>).get('1') as Map<string, unknown>;
    expect([...user]).toEqual([['name', 'a "q" \\ {b}'], ['flag', '1']]);
  });

  it.each(['"a" {', '}', '{ }', '"a"', '"a" "unterminated'])('rejects %j', (text) => {
    expect(() => parseText(text)).toThrow();
  });
});
