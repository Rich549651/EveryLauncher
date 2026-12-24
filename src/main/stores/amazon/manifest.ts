import { execFile } from 'node:child_process';
import { verify } from 'node:crypto';
import { AppError } from '../../errors';
import { childEnv } from '../../runtime/env';
import type { RemoteFile } from './download';

/** Amazon signs every file list with this key. */
const AMAZON_KEY = `-----BEGIN PUBLIC KEY-----
MIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEA6fSRMUi3VpTtv9P4+KvM
AcAIP4SYbTQfB1ns7vyUjsj8nrF2lGNtQTtGLnrNmM2ElZ2R7VmQtNiRtPMxToIW
Rajin0H0OyzGrHA8P6w96Mj4q1JeORCzJeVFgLOBClCCMmB+5bJBWnJcq/sEMwu9
gGynCeiYNLt7ZMVpL1GOsNjl+yLk7OMMGpMj1JWCVFfgYE9Lud1QZJllFAWhRBoT
wTctAUZTikObFUoBm+KEiCsKIcay4WOybvJwxTNBUl2GL8c+ihrT2ntLPpb9aIJE
/gXU3Ihl5oXe/0P/QN0CRu/ybXWLiGzIYqKIok4nepkdo8V3gWR55K801pOuck0B
awIDAQAB
-----END PUBLIC KEY-----`;
const MAX_SIZE = 512 * 1024 ** 2;

type Fields = Map<number, (number | Buffer)[]>;

/** Protocol Buffers: numbered fields, each a number or bytes. */
function read(data: Buffer): Fields {
  const fields: Fields = new Map();
  let at = 0;
  const number = () => {
    let value = 0;
    for (let scale = 1; ; scale *= 128) {
      const byte = data[at++];
      if (byte === undefined) throw new Error('Cut short');
      value += (byte & 127) * scale;
      if (byte < 128) return value;
    }
  };
  const bytes = (length: number) => {
    if (at + length > data.length) throw new Error('Cut short');
    return data.subarray(at, (at += length));
  };
  while (at < data.length) {
    const tag = number();
    const type = tag & 7;
    const field = Math.floor(tag / 8);
    if (type !== 0 && type !== 1 && type !== 2 && type !== 5) throw new Error('Unknown field type');
    const value = type === 0 ? number() : bytes(type === 2 ? number() : type === 1 ? 8 : 4);
    fields.set(field, [...(fields.get(field) ?? []), value]);
  }
  return fields;
}
const messages = (fields: Fields, field: number) => (fields.get(field) ?? []).filter((value) => typeof value !== 'number');
const bytesOf = (fields: Fields, field: number) => messages(fields, field)[0] ?? Buffer.alloc(0);
const numberOf = (fields: Fields, field: number) => {
  const value = fields.get(field)?.[0];
  return typeof value === 'number' ? value : 0;
};

/** Node cannot read xz, but SteamOS always has Python, which can. */
const unpack = (data: Buffer) =>
  new Promise<Buffer>((resolve, reject) => {
    const code = 'import lzma, sys; sys.stdout.buffer.write(lzma.decompress(sys.stdin.buffer.read()))';
    const child = execFile('/usr/bin/python3', ['-I', '-c', code], { env: childEnv(process.env), encoding: 'buffer', maxBuffer: MAX_SIZE, timeout: 60_000 }, (error, stdout) =>
      error ? reject(error) : resolve(stdout),
    );
    child.stdin!.on('error', () => {}); // reported by the exit code
    child.stdin!.end(data);
  });

/** Reads Amazon's list of a game's files, after checking that it really comes from Amazon. */
export async function readManifest(data: Buffer, key = AMAZON_KEY): Promise<RemoteFile[]> {
  try {
    const headerEnd = 4 + data.readUInt32BE(0);
    const header = read(data.subarray(4, headerEnd));
    const packed = data.subarray(headerEnd);
    const list = numberOf(read(bytesOf(header, 1)), 1) === 1 ? await unpack(packed) : packed;
    if (!verify('sha256', list, key, bytesOf(read(bytesOf(header, 3)), 2))) throw new Error('Wrong signature');
    // Further packages are optional extras.
    return messages(read(bytesOf(read(list), 1)), 2).map((raw) => {
      const file = read(raw);
      const hash = read(bytesOf(file, 5));
      if (numberOf(hash, 1) !== 0) throw new Error('Unknown kind of checksum');
      return { path: bytesOf(file, 1).toString('utf8'), size: numberOf(file, 3), hash: bytesOf(hash, 2).toString('hex') };
    });
  } catch {
    throw new AppError('unavailable', "Amazon's list of files for this game could not be read.", true);
  }
}

/**
 * Turns Windows paths into ours. Windows ignores case but we do not, so a folder keeps the spelling
 * it was first seen with, starting with `existing` paths.
 */
export function layOut(files: readonly RemoteFile[], existing: readonly string[] = []): RemoteFile[] {
  const spelling = new Map<string, string>();
  const place = (path: string) => {
    let result = '';
    for (const part of path.split(/[\\/]/).filter((p) => p && p !== '.')) {
      if (part === '..' || part.includes(':') || part.includes('\0')) throw new AppError('bad-file', 'This game contains an unsafe file name.');
      const next = result ? `${result}/${part}` : part;
      const known = spelling.get(next.toLowerCase());
      if (known === undefined) spelling.set(next.toLowerCase(), next);
      result = known ?? next;
    }
    if (!result) throw new AppError('bad-file', 'This game contains an unsafe file name.');
    return result;
  };
  existing.forEach(place);
  return [...new Map(files.map((file) => ({ ...file, path: place(file.path) })).map((file) => [file.path, file])).values()];
}
