import { createHash } from 'node:crypto';
import { mkdir, readFile, stat, utimes, writeFile } from 'node:fs/promises';
import { dirname, join, normalize } from 'node:path';
import { gzipSync, inflateSync } from 'node:zlib';
import { z } from 'zod';
import type { ArtworkUrls } from '../../artwork/images';
import { AppError } from '../../errors';
import { scan } from '../../saves/files';

const TIMEOUT = 30_000;
const MAX_PAGES = 200;
/** GOG keeps an entry with this hash for a deleted save file. */
const DELETED = 'aadd86936a80ee8a369579c3926f1b3c';

export const GOG_ENDPOINTS = {
  library: 'https://embed.gog.com',
  content: 'https://content-system.gog.com',
  config: 'https://remote-config.gog.com',
  artwork: 'https://gamesdb.gog.com',
  storage: 'https://cloudstorage.gog.com',
};
export type GogEndpoints = typeof GOG_ENDPOINTS;

export interface GogToken {
  access_token: string;
  user_id: string;
}

const productsSchema = z.object({
  totalPages: z.number(),
  products: z.array(z.object({
    id: z.union([z.number(), z.string()]).transform(String),
    title: z.string(),
    worksOn: z.object({ Windows: z.boolean() }).catch({ Windows: true }),
    isHidden: z.boolean().catch(false),
  })),
});
const buildsSchema = z.object({
  items: z.array(z.object({ build_id: z.string(), branch: z.string().nullish(), link: z.string() })),
});
export type GogBuild = z.infer<typeof buildsSchema>['items'][number];
const manifestSchema = z.object({
  clientId: z.string().optional(),
  clientSecret: z.string().optional(),
  scriptInterpreter: z.boolean().catch(false),
  products: z.array(z.object({ productId: z.coerce.string(), temp_executable: z.string().catch('') })).catch([]),
  product: z.object({ support_commands: z.array(z.object({ executable: z.string(), gameID: z.coerce.string() })).catch([]) }).optional().catch(undefined),
});
export interface GogManifest {
  /** The game's own identity, needed for its cloud saves. Older games have none. */
  identity: { clientId: string; clientSecret: string } | null;
  /** GOG's shared tool sets the game up. */
  interpreted: boolean;
  /** Otherwise these do, by path in its support folder. */
  setupPrograms: string[];
}

export const saveRulesSchema = z.object({
  clientId: z.string().min(1),
  locations: z.array(z.object({ name: z.string().regex(/^[^/\\]+$/), location: z.string().min(1) })).min(1),
});
export type SaveRules = z.infer<typeof saveRulesSchema>;
const configSchema = z.object({
  content: z.object({ Windows: z.object({ cloudStorage: z.object({ enabled: z.boolean(), locations: z.array(z.unknown()).catch([]) }) }) }),
});

const picture = z.object({ url_format: z.string() }).nullish().catch(null);
const artworkSchema = z.object({ game: z.object({ vertical_cover: picture, background: picture }) });

const storedSchema = z.array(z.object({ name: z.string(), hash: z.string(), last_modified: z.string().optional() }));
type Stored = z.infer<typeof storedSchema>;

/** The parts of GOG's web services that its download helper does not cover. */
export class GogApi {
  constructor(
    private readonly urls: GogEndpoints = GOG_ENDPOINTS,
    private readonly get: typeof fetch = fetch,
  ) {}

  /** Owned games that have a Windows version. */
  async games({ access_token }: GogToken): Promise<{ id: string; title: string }[]> {
    const games: { id: string; title: string }[] = [];
    for (let page = 1, pages = 1; page <= pages && page <= MAX_PAGES; page++) {
      const { totalPages, products } = await this.json(productsSchema, `${this.urls.library}/account/getFilteredProducts?mediaType=1&page=${page}`, access_token);
      pages = totalPages;
      games.push(...products.filter((p) => p.worksOn.Windows && !p.isHidden).map(({ id, title }) => ({ id, title: title.trim() || id })));
    }
    return [...new Map(games.map((game) => [game.id, game])).values()];
  }

  /** The newest public Windows version. */
  async latestBuild(id: string): Promise<GogBuild> {
    const { items } = await this.json(buildsSchema, `${this.urls.content}/products/${id}/os/windows/builds?generation=2`);
    const build = items.find((item) => !item.branch);
    if (!build) throw new AppError('unavailable', 'GOG only offers this game as an installer, which is not supported yet.');
    return build;
  }

  async manifest(id: string, { link }: GogBuild): Promise<GogManifest> {
    const data = Buffer.from(await (await this.request(link)).arrayBuffer());
    let text = data;
    try {
      text = inflateSync(data);
    } catch {
      // older builds are not compressed
    }
    const { clientId, clientSecret, scriptInterpreter, products, product } = parse(manifestSchema, text.toString('utf8'));
    return {
      identity: clientId && clientSecret ? { clientId, clientSecret } : null,
      interpreted: scriptInterpreter,
      setupPrograms: [
        ...products.filter((p) => p.productId === id).map((p) => p.temp_executable),
        ...(product?.support_commands ?? []).filter((c) => c.gameID === id).map((c) => c.executable),
      ].filter(Boolean),
    };
  }

  async saveRules(clientId: string): Promise<SaveRules | undefined> {
    const response = await this.request(`${this.urls.config}/components/galaxy_client/clients/${clientId}?component_version=2.0.45`, {}, [404]);
    if (response.status === 404) return undefined;
    const storage = configSchema.safeParse(await response.json()).data?.content.Windows.cloudStorage;
    if (!storage?.enabled) return undefined;
    // GOG's own folder for games that do not name one.
    const standard = [{ name: '__default', location: `<?APPLICATION_DATA_LOCAL?>/GOG.com/Galaxy/Applications/${clientId}/Storage/Shared/Files` }];
    return saveRulesSchema.safeParse({ clientId, locations: storage.locations.length > 0 ? storage.locations : standard }).data;
  }

  async artwork(id: string): Promise<ArtworkUrls> {
    const response = await this.request(`${this.urls.artwork}/platforms/gog/external_releases/${id}`, {}, [404]);
    if (response.status === 404) return {};
    const { game } = parse(artworkSchema, await response.text());
    const url = (image: z.infer<typeof picture>) => image?.url_format.replace('{formatter}', '').replace('{ext}', 'jpg');
    const [tall, wide] = [url(game.vertical_cover), url(game.background)];
    return { ...(tall && { tall }), ...(wide && { wide }) };
  }

  /** Saved files in these locations. Their names start with the location. */
  async stored(token: GogToken, { clientId, locations }: SaveRules, signal: AbortSignal): Promise<Stored> {
    const response = await this.request(this.storage(token, clientId), { headers: { ...bearer(token), accept: 'application/json' }, signal }, [404]);
    if (response.status === 404) return [];
    const files = parse(storedSchema, await response.text());
    return files.filter(({ name, hash }) => hash !== DELETED && locations.some((location) => name.startsWith(`${location.name}/`)));
  }

  async downloadSaves(token: GogToken, rules: SaveRules, transfer: string, signal: AbortSignal): Promise<void> {
    for (const { name, last_modified } of await this.stored(token, rules, signal)) {
      const path = normalize(name.replace(/\\/g, '/'));
      if (path.startsWith('..') || path.startsWith('/')) throw new AppError('bad-file', 'The cloud save has an unsafe file name.');
      const response = await this.request(this.storage(token, rules.clientId, name), { headers: bearer(token), signal });
      const to = join(transfer, path);
      await mkdir(dirname(to), { recursive: true });
      await writeFile(to, Buffer.from(await response.arrayBuffer()));
      const date = new Date(response.headers.get('x-object-meta-locallastmodified') ?? last_modified ?? '');
      if (!Number.isNaN(date.getTime())) await utimes(to, date, date);
    }
  }

  /** Makes the cloud match `transfer`. */
  async uploadSaves(token: GogToken, rules: SaveRules, transfer: string, signal: AbortSignal): Promise<void> {
    const before = await this.stored(token, rules, signal);
    const { files } = await scan(transfer);
    for (const { path, from } of files) {
      const body = gzipSync(await readFile(from), { level: 6 });
      const hash = createHash('md5').update(body).digest('hex');
      if (before.some((file) => file.name === path && file.hash === hash)) continue;
      const headers = {
        ...bearer(token),
        etag: hash,
        'content-encoding': 'gzip',
        'x-object-meta-locallastmodified': (await stat(from)).mtime.toISOString().replace(/\.\d+Z$/, '+00:00'),
      };
      await this.request(this.storage(token, rules.clientId, path), { method: 'PUT', headers, body: new Uint8Array(body), signal });
    }
    // Only after everything new has arrived.
    for (const { name } of before) {
      if (!files.some(({ path }) => path === name)) await this.request(this.storage(token, rules.clientId, name), { method: 'DELETE', headers: bearer(token), signal }, [404]);
    }
  }

  private storage({ user_id }: GogToken, clientId: string, name?: string): string {
    const base = `${this.urls.storage}/v1/${encodeURIComponent(user_id)}/${encodeURIComponent(clientId)}`;
    return name === undefined ? base : `${base}/${name.split('/').map(encodeURIComponent).join('/')}`;
  }

  private async json<T>(schema: z.ZodType<T>, url: string, token?: string): Promise<T> {
    return parse(schema, await (await this.request(url, token ? { headers: { authorization: `Bearer ${token}` } } : {})).text());
  }

  private async request(url: string, init: RequestInit = {}, accept: readonly number[] = []): Promise<Response> {
    const signals = [AbortSignal.timeout(TIMEOUT), ...(init.signal ? [init.signal] : [])];
    let response: Response;
    try {
      // GOG redirects to its sign-in page instead of refusing.
      response = await this.get(url, { ...init, redirect: 'manual', signal: AbortSignal.any(signals) });
    } catch {
      throw new AppError('unavailable', 'GOG could not be reached.', true);
    }
    if (response.ok || accept.includes(response.status)) return response;
    if (response.status === 401 || response.status === 302) throw new AppError('unavailable', 'Your GOG sign-in has expired. Sign in again.');
    throw new AppError('unavailable', 'GOG could not be reached.', true);
  }
}

const bearer = ({ access_token }: GogToken) => ({ authorization: `Bearer ${access_token}` });

function parse<T>(schema: z.ZodType<T>, text: string): T {
  try {
    return schema.parse(JSON.parse(text));
  } catch {
    throw new AppError('unavailable', 'GOG sent an answer that could not be read.', true);
  }
}
