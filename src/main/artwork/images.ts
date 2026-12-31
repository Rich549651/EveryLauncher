const MAX_BYTES = 25 * 1024 ** 2;
const TIMEOUT = 30_000;

export interface ImageFile {
  data: Buffer;
  type: 'png' | 'jpg';
}

/** Where a store keeps a game's artwork. */
export interface ArtworkUrls {
  tall?: string;
  wide?: string;
}

/** Goes by the content, not by what the server or the file name claims. */
export function imageType(data: Uint8Array): ImageFile['type'] | null {
  const start = Buffer.from(data.subarray(0, 8)).toString('hex');
  return start === '89504e470d0a1a0a' ? 'png' : start.startsWith('ffd8ff') ? 'jpg' : null;
}

/** Downloads a PNG or JPEG from an expected host. */
export async function downloadImage(url: string, allowed: (url: URL) => boolean, get: typeof fetch = fetch): Promise<ImageFile> {
  if (!allowed(new URL(url))) throw new Error('Unexpected image host');
  const response = await get(url, { signal: AbortSignal.timeout(TIMEOUT) });
  // The server may have sent us on to another one.
  if (response.url && !allowed(new URL(response.url))) throw new Error('Unexpected image host');
  if (!response.ok || Number(response.headers.get('content-length')) > MAX_BYTES) throw new Error(`HTTP ${response.status}`);
  const data = Buffer.from(await response.arrayBuffer());
  const type = imageType(data);
  if (!type || data.length > MAX_BYTES) throw new Error('Not a usable image');
  return { data, type };
}

/** HTTPS on one of these domains or their subdomains. */
export const onDomain = (...domains: string[]) => ({ protocol, hostname }: URL) =>
  protocol === 'https:' && domains.some((domain) => hostname === domain || hostname.endsWith(`.${domain}`));
