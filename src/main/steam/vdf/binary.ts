/**
 * Lossless binary VDF codec. Keys and strings stay as raw bytes, so unknown fields,
 * ordering and non-UTF-8 names survive a round trip. Anything unexpected throws.
 */
export type VdfNode =
  | { type: 'map'; key: Buffer; value: VdfNode[] }
  | { type: 'string'; key: Buffer; value: Buffer }
  | { type: 'uint32'; key: Buffer; value: number }
  | { type: 'uint64'; key: Buffer; value: bigint };

const MAP = 0x00;
const STRING = 0x01;
const UINT32 = 0x02;
const UINT64 = 0x07;
const END = 0x08;
const MAX_DEPTH = 32;

export class VdfError extends Error {}

export function parseBinary(data: Buffer): VdfNode[] {
  let at = 0;
  const need = (count: number) => {
    if (at + count > data.length) throw new VdfError(`Unexpected end of file at byte ${at}`);
  };
  const cstring = (): Buffer => {
    const end = data.indexOf(0, at);
    if (end < 0) throw new VdfError(`Unterminated string at byte ${at}`);
    const value = Buffer.from(data.subarray(at, end));
    at = end + 1;
    return value;
  };
  const body = (depth: number): VdfNode[] => {
    if (depth > MAX_DEPTH) throw new VdfError('Nested too deeply');
    const nodes: VdfNode[] = [];
    for (;;) {
      need(1);
      const type = data[at++];
      if (type === END) return nodes;
      if (type !== MAP && type !== STRING && type !== UINT32 && type !== UINT64) {
        throw new VdfError(`Unknown value type ${type} at byte ${at - 1}`);
      }
      const key = cstring();
      if (type === MAP) nodes.push({ type: 'map', key, value: body(depth + 1) });
      else if (type === STRING) nodes.push({ type: 'string', key, value: cstring() });
      else if (type === UINT32) {
        need(4);
        nodes.push({ type: 'uint32', key, value: data.readUInt32LE(at) });
        at += 4;
      } else {
        need(8);
        nodes.push({ type: 'uint64', key, value: data.readBigUInt64LE(at) });
        at += 8;
      }
    }
  };
  const root = body(0);
  if (at !== data.length) throw new VdfError(`${data.length - at} unexpected bytes after the end`);
  return root;
}

export function serializeBinary(nodes: readonly VdfNode[]): Buffer {
  const parts: Buffer[] = [];
  const cstring = (value: Buffer) => {
    if (value.includes(0)) throw new VdfError('Strings cannot contain a zero byte');
    parts.push(value, Buffer.of(0));
  };
  const body = (list: readonly VdfNode[]) => {
    for (const node of list) {
      if (node.type === 'map') {
        parts.push(Buffer.of(MAP));
        cstring(node.key);
        body(node.value);
      } else if (node.type === 'string') {
        parts.push(Buffer.of(STRING));
        cstring(node.key);
        cstring(node.value);
      } else if (node.type === 'uint32') {
        parts.push(Buffer.of(UINT32));
        cstring(node.key);
        const bytes = Buffer.alloc(4);
        bytes.writeUInt32LE(node.value);
        parts.push(bytes);
      } else {
        parts.push(Buffer.of(UINT64));
        cstring(node.key);
        const bytes = Buffer.alloc(8);
        bytes.writeBigUInt64LE(node.value);
        parts.push(bytes);
      }
    }
    parts.push(Buffer.of(END));
  };
  body(nodes);
  return Buffer.concat(parts);
}

/** Steam is inconsistent about key case (`appname` / `AppName`), so lookups ignore it. */
export function findKey(nodes: readonly VdfNode[], key: string): VdfNode | undefined {
  const wanted = key.toLowerCase();
  return nodes.find((node) => node.key.toString('latin1').toLowerCase() === wanted);
}
