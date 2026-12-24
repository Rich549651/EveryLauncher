import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { z } from 'zod';
import { AppError } from '../../errors';
import type { RemoteFile, Source } from './download';
import { readManifest } from './manifest';

const TIMEOUT = 30_000;
const MAX_PAGES = 200;
/** How the Amazon Games app introduces itself. */
const APP = { app_name: 'AGSLauncher for Windows', app_version: '1.0.0' };
const DEVICE_TYPE = 'A2UMVHOX7UP4V7';
const KEY_ID = 'd5dc8b8b-86c8-4fc4-ae93-18c0def5314d';
/** The app's own download, which contains the libraries that some games need. */
const APP_CHANNEL = '87d38116-4cbf-4af0-a371-a5b498975346';

export const AMAZON_ENDPOINTS = {
  account: 'https://api.amazon.com',
  games: 'https://gaming.amazon.com/api/distribution',
};
export type AmazonEndpoints = typeof AMAZON_ENDPOINTS;

/** One try at signing in. Amazon's answer only works together with these. */
export interface SignInAttempt {
  serial: string;
  clientId: string;
  verifier: string;
}
export function newAttempt(): SignInAttempt {
  const serial = randomUUID().replace(/-/g, '').toUpperCase();
  return { serial, clientId: Buffer.from(`${serial}#${DEVICE_TYPE}`).toString('hex'), verifier: randomBytes(32).toString('base64url') };
}

export function signInUrl({ clientId, verifier }: SignInAttempt): string {
  const anyone = 'http://specs.openid.net/auth/2.0/identifier_select';
  return `https://www.amazon.com/ap/signin?${new URLSearchParams({
    'openid.ns': 'http://specs.openid.net/auth/2.0',
    'openid.claimed_id': anyone,
    'openid.identity': anyone,
    'openid.mode': 'checkid_setup',
    'openid.ns.oa2': 'http://www.amazon.com/ap/ext/oauth/2',
    'openid.oa2.scope': 'device_auth_access',
    'openid.oa2.response_type': 'code',
    'openid.oa2.client_id': `device:${clientId}`,
    'openid.oa2.code_challenge_method': 'S256',
    'openid.oa2.code_challenge': createHash('sha256').update(verifier).digest('base64url'),
    'openid.return_to': 'https://www.amazon.com',
    'openid.pape.max_auth_age': '0',
    'openid.assoc_handle': 'amzn_sonic_games_launcher',
    pageId: 'amzn_sonic_games_launcher',
    marketPlaceId: 'ATVPDKIKX0DER',
    language: 'en_US',
  })}`;
}

/** Secret: never log it. */
export const sessionSchema = z.object({
  access: z.string().min(1),
  refresh: z.string().min(1),
  /** When `access` stops working, in ms. */
  expires: z.number(),
  serial: z.string().min(1),
  /** Shown by some games. */
  name: z.string(),
});
export type AmazonSession = z.infer<typeof sessionSchema>;

const seconds = z.coerce.number().positive();
const registeredSchema = z.object({
  response: z.object({
    success: z.object({
      tokens: z.object({ bearer: z.object({ access_token: z.string(), refresh_token: z.string(), expires_in: seconds }) }),
      extensions: z.object({
        device_info: z.object({ device_serial_number: z.string() }),
        customer_info: z.object({ given_name: z.string().catch('') }),
      }),
    }),
  }),
});
const refreshedSchema = z.object({ access_token: z.string(), expires_in: seconds });

const text = z.string().nullish().catch(null);
const entitlementsSchema = z.object({
  nextToken: z.string().nullish(),
  entitlements: z.array(z.object({
    id: z.string(),
    product: z.object({
      id: z.string(),
      title: text,
      sku: z.string().catch(''),
      productDetail: z.object({
        iconUrl: text,
        details: z.object({ backgroundUrl1: text, backgroundUrl2: text }).nullish().catch(null),
      }).nullish().catch(null),
    }),
  })),
});
export interface Entitlement {
  /** The product, which is what the rest of the app calls the game. */
  id: string;
  title: string;
  /** This account's claim to it. */
  entitlement: string;
  sku: string;
  tall?: string;
  wide?: string;
}
const versionsSchema = z.object({ adgProductIdToVersionIdMap: z.record(z.string(), z.string()) });
const downloadSchema = z.object({ downloadUrl: z.string(), versionId: z.string() });
export type AmazonDownload = z.infer<typeof downloadSchema>;

/** Amazon's web services for its games. It has no public ones, so these are what its own app uses. */
export class AmazonApi {
  constructor(
    private readonly urls: AmazonEndpoints = AMAZON_ENDPOINTS,
    private readonly key?: string,
    private readonly get: typeof fetch = fetch,
  ) {}

  /** Null when Amazon does not accept the code. */
  async register(code: string, { serial, clientId, verifier }: SignInAttempt): Promise<AmazonSession | null> {
    const response = await this.post(`${this.urls.account}/auth/register`, {
      auth_data: { authorization_code: code, client_domain: 'DeviceLegacy', client_id: clientId, code_algorithm: 'SHA-256', code_verifier: verifier, use_global_authentication: false },
      registration_data: { ...APP, device_model: 'Windows', device_name: null, device_serial: serial, device_type: DEVICE_TYPE, domain: 'Device', os_version: '10.0.19044.0' },
      requested_extensions: ['customer_info', 'device_info'],
      requested_token_type: ['bearer', 'mac_dms'],
      user_context_map: {},
    });
    if (response.status >= 400 && response.status < 500) return null;
    const { tokens: { bearer }, extensions } = (await parse(registeredSchema, response)).response.success;
    return {
      access: bearer.access_token,
      refresh: bearer.refresh_token,
      expires: Date.now() + bearer.expires_in * 1000,
      serial: extensions.device_info.device_serial_number,
      name: extensions.customer_info.given_name,
    };
  }

  /** Null when the sign-in is no longer valid. */
  async refresh(session: AmazonSession): Promise<AmazonSession | null> {
    const response = await this.post(`${this.urls.account}/auth/token`, {
      ...APP,
      source_token: session.refresh,
      source_token_type: 'refresh_token',
      requested_token_type: 'access_token',
    });
    if (response.status === 400 || response.status === 401) return null;
    const { access_token, expires_in } = await parse(refreshedSchema, response);
    return { ...session, access: access_token, expires: Date.now() + expires_in * 1000 };
  }

  /** Takes this device off the account. */
  async deregister({ access }: AmazonSession): Promise<void> {
    await this.post(`${this.urls.account}/auth/deregister`, { request_metadata: APP }, { authorization: `Bearer ${access}` });
  }

  async library(session: AmazonSession): Promise<Entitlement[]> {
    const games = new Map<string, Entitlement>();
    let next: string | null | undefined;
    for (let page = 0; page < MAX_PAGES; page++) {
      const { entitlements, nextToken } = await this.call(entitlementsSchema, `${this.urls.games}/entitlements`, 'entitlement.AnimusEntitlementsService.GetEntitlements', session, {
        Operation: 'GetEntitlements',
        clientId: 'Sonic',
        syncPoint: null,
        nextToken: next ?? null,
        maxResults: 50,
        productIdFilter: null,
        keyId: KEY_ID,
        hardwareHash: createHash('sha256').update(session.serial).digest('hex').toUpperCase(),
      });
      for (const { id, product } of entitlements) {
        if (games.has(product.id)) continue; // claimed more than once
        const tall = product.productDetail?.iconUrl;
        const wide = product.productDetail?.details?.backgroundUrl1 || product.productDetail?.details?.backgroundUrl2;
        games.set(product.id, { id: product.id, title: product.title?.trim() || product.id, entitlement: id, sku: product.sku, ...(tall && { tall }), ...(wide && { wide }) });
      }
      next = nextToken;
      if (!next) break;
    }
    return [...games.values()];
  }

  /** The newest version of each game. */
  async versions(session: AmazonSession, ids: readonly string[]): Promise<Record<string, string>> {
    if (ids.length === 0) return {};
    const body = { Operation: 'GetLiveVersions', adgProductIds: ids };
    return (await this.call(versionsSchema, `${this.urls.games}/v2/public`, `${DISTRIBUTION}.GetLiveVersionIds`, session, body)).adgProductIdToVersionIdMap;
  }

  download(session: AmazonSession, entitlement: string): Promise<AmazonDownload> {
    return this.call(downloadSchema, `${this.urls.games}/v2/public`, `${DISTRIBUTION}.GetGameDownload`, session, { Operation: 'GetGameDownload', entitlementId: entitlement });
  }

  /** The Amazon Games app itself. Needs no account. */
  async appDownload(): Promise<AmazonDownload> {
    return parse(downloadSchema, await this.request(`${this.urls.games}/v2/public/download/channel/${APP_CHANNEL}`));
  }

  async files({ downloadUrl }: AmazonDownload): Promise<RemoteFile[]> {
    const response = await this.request(within(downloadUrl, 'manifest.proto'));
    if (!response.ok) throw unreachable();
    return readManifest(Buffer.from(await response.arrayBuffer().catch(() => { throw unreachable(); })), this.key);
  }

  /** `again` asks for a new address, because each works for a limited time. */
  source(first: AmazonDownload, again: () => Promise<AmazonDownload>): Source {
    let current = first;
    let renewing: Promise<void> | undefined;
    const url = (file: RemoteFile) => within(current.downloadUrl, `files/${file.hash}`);
    return {
      url,
      renew: (refused) => {
        // Several files are refused at the same time, but one new address is enough.
        if (new URL(refused).search !== new URL(current.downloadUrl).search) return Promise.resolve();
        return (renewing ??= again().then((download) => {
          if (download.versionId !== first.versionId) throw new AppError('unavailable', 'A newer version came out during the download. Resume to get it.', true);
          current = download;
        }).finally(() => (renewing = undefined)));
      },
    };
  }

  private async call<T>(schema: z.ZodType<T>, url: string, target: string, { access }: AmazonSession, body: object): Promise<T> {
    const response = await this.post(url, body, { 'x-amz-target': `com.amazon.animusdistributionservice.${target}`, 'x-amzn-token': access, 'content-encoding': 'amz-1.0' });
    if (response.status === 401) throw expired();
    return parse(schema, response);
  }

  private post(url: string, body: object, headers: Record<string, string> = {}): Promise<Response> {
    return this.request(url, { method: 'POST', body: JSON.stringify(body), headers: { 'content-type': 'application/json', ...headers } });
  }

  private async request(url: string, init: RequestInit = {}): Promise<Response> {
    try {
      return await this.get(url, { ...init, headers: { 'user-agent': 'AGSLauncher/1.0.0', ...(init.headers as Record<string, string>) }, signal: AbortSignal.timeout(TIMEOUT) });
    } catch {
      throw unreachable();
    }
  }
}

const DISTRIBUTION = 'external.AnimusDistributionService';
const unreachable = () => new AppError('unavailable', 'Amazon could not be reached.', true);
export const expired = () => new AppError('unavailable', 'Your Amazon sign-in has expired. Sign out of Amazon Games, then sign in again.');

/** Adds to the path of an address whose query is its signature. */
function within(base: string, path: string): string {
  const url = new URL(base);
  url.pathname = `${url.pathname.replace(/\/$/, '')}/${path}`;
  return url.href;
}

async function parse<T>(schema: z.ZodType<T>, response: Response): Promise<T> {
  if (!response.ok) throw unreachable();
  try {
    return schema.parse(await response.json());
  } catch {
    throw new AppError('unavailable', 'Amazon sent an answer that could not be read.', true);
  }
}
