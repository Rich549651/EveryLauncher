import { execFileSync } from 'node:child_process';
import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';

export const AMAZON_CODE = 'ANtestcode+/12345';
export const PRODUCT = 'amzn1.adg.product.one';
const keys = generateKeyPairSync('rsa', { modulusLength: 2048, publicKeyEncoding: { type: 'spki', format: 'pem' }, privateKeyEncoding: { type: 'pkcs8', format: 'pem' } });
export const AMAZON_TEST_KEY = keys.publicKey;
const picture = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAgAAAAICAIAAABLbSncAAAAEUlEQVR42mMwmHAAK2IYWhIAXvNgASzR+iMAAAAASUVORK5CYII=', 'base64');
const sha256 = (data: Buffer | string) => createHash('sha256').update(data).digest();

const varint = (value: number): Buffer => {
  const bytes = [];
  for (; value > 127; value = Math.floor(value / 128)) bytes.push((value % 128) | 128);
  return Buffer.from([...bytes, value]);
};
const bytes = (field: number, data: Buffer | string) => Buffer.concat([varint(field * 8 + 2), varint(Buffer.byteLength(data)), Buffer.from(data)]);
const number = (field: number, value: number) => Buffer.concat([varint(field * 8), varint(value)]);

/** A signed file list in Amazon's format. */
export function manifest(files: Record<string, Buffer | string>, { xz = false, key = keys.privateKey } = {}): Buffer {
  const entries = Object.entries(files).map(([path, data]) =>
    bytes(2, Buffer.concat([bytes(1, path), number(2, 0o777), number(3, Buffer.byteLength(data)), bytes(5, bytes(2, sha256(data)))])));
  const list = bytes(1, Buffer.concat([bytes(1, 'required'), ...entries]));
  const header = Buffer.concat([bytes(1, xz ? number(1, 1) : Buffer.alloc(0)), bytes(3, bytes(2, sign('sha256', list, key)))]);
  const length = Buffer.alloc(4);
  length.writeUInt32BE(header.length);
  return Buffer.concat([length, header, xz ? execFileSync('xz', ['-c'], { input: list }) : list]);
}

/** Stands in for Amazon's web services, below `/amazon`. */
export class FakeAmazon {
  version = 'v1';
  files: Record<string, Buffer | string> = {
    'fuel.json': `\uFEFF{ // by hand\n "Main": {"Command": "bin\\\\GAME.exe", "Args": ["-w", "a b"], "WorkingSubdirOverride": "Bin",},\n "PostInstall": [{"Command": "redist\\\\vc.exe", "Args": ["/q"]}] }`,
    'Bin\\Game.exe': 'game 1',
    'bin/data.pak': Buffer.alloc(300_000, 'abc'),
    'redist/vc.exe': '',
    'settings.ini': 'default',
    'old\\gone.txt': 'old',
  };
  /** Cuts a file off after this many bytes, once. */
  cut: number | undefined;
  /** Changes with every new address, once set. Older addresses are refused. */
  address = 1;
  damage = false;
  revoked = false;
  expiresIn = '3600';
  readonly served: string[] = [];
  readonly targets: string[] = [];
  challenge: string | undefined;

  async handle(request: IncomingMessage, response: ServerResponse): Promise<boolean> {
    const url = new URL(request.url!, 'http://localhost');
    if (!url.pathname.startsWith('/amazon/')) return false;
    const base = `http://${request.headers.host}/amazon`;
    const path = url.pathname.slice(7);
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(chunk as Buffer);
    const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString()) : {};
    const json = (data: unknown) => void response.setHeader('content-type', 'application/json').end(JSON.stringify(data));
    const status = (code: number) => void response.writeHead(code).end('<No/>');
    const target = String(request.headers['x-amz-target'] ?? '').split('.').at(-1)!;
    if (target) this.targets.push(target);

    if (path === '/login') response.setHeader('content-type', 'text/html').end(`<title>Fake Amazon</title><a href="/amazon/leave">Log in</a>`);
    else if (path === '/leave') response.writeHead(302, { location: `/amazon/redirect?openid.oa2.authorization_code=${encodeURIComponent(AMAZON_CODE)}` }).end();
    // The shop's front page, which leads somewhere else.
    else if (path === '/redirect') response.writeHead(302, { location: '/amazon/shop' }).end();
    else if (path === '/shop') response.setHeader('content-type', 'text/html').end('shop');
    else if (path === '/cover.png') response.end(picture);
    else if (path === '/account/auth/register') {
      const { authorization_code, code_verifier, client_id } = body.auth_data;
      const { device_serial } = body.registration_data;
      const known = Buffer.from(client_id, 'hex').toString() === `${device_serial}#A2UMVHOX7UP4V7`;
      if (authorization_code !== AMAZON_CODE || !known || (this.challenge && sha256(code_verifier).toString('base64url') !== this.challenge)) return status(400), true;
      const bearer = { access_token: 'token1', refresh_token: 'refresh1', expires_in: this.expiresIn };
      json({ response: { success: { tokens: { bearer }, extensions: { device_info: { device_serial_number: device_serial }, customer_info: { given_name: 'Ann', user_id: 'u' } } } } });
    } else if (path === '/account/auth/token') {
      if (this.revoked || body.source_token !== 'refresh1') status(400);
      else json({ access_token: 'token2', expires_in: 3600 });
    } else if (path === '/account/auth/deregister') json({});
    else if (path.startsWith('/games/v2/public/download/channel/')) json({ downloadUrl: `${base}/cdn/app?sig=app`, versionId: 'app1' });
    else if (path.startsWith('/games/')) {
      if (!/^token[12]$/.test(String(request.headers['x-amzn-token'])) || this.revoked) return status(401), true;
      if (target === 'GetEntitlements') {
        const game = (id: string, title: string | null) => ({ id: `claim-${id}`, product: { id, title, sku: `sku-${id}`, productDetail: { iconUrl: `${base}/cover.png`, details: { backgroundUrl1: '', backgroundUrl2: `${base}/cover.png` } } } });
        json(body.nextToken ? { entitlements: [game(PRODUCT, 'Again'), game('two', null)] } : { entitlements: [game(PRODUCT, 'Amazon Test')], nextToken: 'more' });
      } else if (target === 'GetLiveVersionIds') json({ adgProductIdToVersionIdMap: Object.fromEntries(body.adgProductIds.map((id: string) => [id, this.version])) });
      else if (target === 'GetGameDownload' && body.entitlementId === `claim-${PRODUCT}`) json({ downloadUrl: `${base}/cdn/game?sig=${this.address}`, versionId: this.version });
      else status(400);
    } else if (path.startsWith('/cdn/')) {
      const [, , product, kind, hash] = path.split('/');
      const files = product === 'app' ? { 'Amazon Games Services/Legacy/FuelSDK_x64.dll': 'fuel', 'Amazon Games Services/AmazonGamesSDK/AmazonGamesSDK_1.dll': 'sdk', 'App.exe': 'not needed' } : this.files;
      if (kind === 'manifest.proto') return response.end(manifest(files, { xz: true })), true;
      if (product === 'game' && url.searchParams.get('sig') !== String(this.address)) return status(403), true;
      const [name, data] = Object.entries(files).find(([, d]) => sha256(d).toString('hex') === hash) ?? [];
      if (name === undefined) return status(403), true;
      const from = Number(/bytes=(\d+)-/.exec(request.headers.range ?? '')?.[1] ?? 0);
      this.served.push(`${name}${from ? `@${from}` : ''}`);
      let content = Buffer.from(data!).subarray(from);
      if (this.damage && content.length) content = Buffer.alloc(content.length, '!');
      response.writeHead(from ? 206 : 200, { 'content-length': content.length });
      if (this.cut !== undefined && content.length > this.cut) {
        response.write(content.subarray(0, this.cut), () => setTimeout(() => response.destroy(), 30));
        this.cut = undefined;
      } else response.end(content);
    } else status(404);
    return true;
  }
}
