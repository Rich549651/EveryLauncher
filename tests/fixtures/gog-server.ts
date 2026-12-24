import type { IncomingMessage, ServerResponse } from 'node:http';
import { deflateSync, gunzipSync } from 'node:zlib';

export const GOG_CODE = 'c'.repeat(40);
const picture = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAgAAAAICAIAAABLbSncAAAAEUlEQVR42mMwmHAAK2IYWhIAXvNgASzR+iMAAAAASUVORK5CYII=', 'base64');

/** Stands in for GOG's web services, below `/gog`. */
export class FakeGog {
  latest = '100';
  /** How many more questions about games to refuse. */
  refuseDetails = 0;
  /** Cloud files by name, as GOG stores them: compressed. */
  readonly stored = new Map<string, { hash: string; body: Buffer; modified: string }>();
  rejectUploads = false;
  readonly tokens = new Set<string>();

  text(name: string): string | undefined {
    const file = this.stored.get(name);
    return file && gunzipSync(file.body).toString();
  }

  /** False when the address is not one of GOG's. */
  async handle(request: IncomingMessage, response: ServerResponse): Promise<boolean> {
    const url = new URL(request.url!, 'http://localhost');
    if (!url.pathname.startsWith('/gog/')) return false;
    const base = `http://${request.headers.host}/gog`;
    const path = url.pathname.slice(4);
    const token = request.headers.authorization?.replace('Bearer ', '');
    const json = (data: unknown) => void response.setHeader('content-type', 'application/json').end(JSON.stringify(data));
    const status = (code: number) => void response.writeHead(code).end();
    const body: Buffer[] = [];
    for await (const chunk of request) body.push(chunk as Buffer);

    if (path === '/login') response.setHeader('content-type', 'text/html').end(`<title>Fake GOG</title><a href="/gog/redirect?origin=client&code=${GOG_CODE}">Log in</a>`);
    else if (path === '/redirect') response.setHeader('content-type', 'text/html').end('');
    else if (/^\/cover\w*\.jpg$/.test(path)) response.end(picture);
    else if (path === '/library/account/getFilteredProducts') {
      if (token !== 'main') response.writeHead(302, { location: '/login' }).end();
      else if (url.searchParams.get('page') === '1') json({ totalPages: 2, products: [{ id: 7, title: 'Gog Test ', worksOn: { Windows: true } }, { id: 8, title: 'Mac Only', worksOn: { Windows: false } }] });
      else json({ totalPages: 2, products: [{ id: 9, title: 'Old Test', worksOn: { Windows: true } }, { id: 10, title: 'Hidden', worksOn: { Windows: true }, isHidden: true }] });
    } else if (path.startsWith('/content/products/')) {
      const id = path.split('/')[3];
      const build = (build_id: string, branch: string | null) => ({ build_id, branch, link: `${base}/meta/${id}` });
      json({ items: id === '9' ? [] : [build('999', 'beta'), build(this.latest, null)] });
    } else if (path === '/meta/7') response.end(deflateSync(JSON.stringify({ clientId: 'client7', clientSecret: 'secret7', scriptInterpreter: true, products: [{ productId: '7', temp_executable: '' }] })));
    else if (path === '/config/components/galaxy_client/clients/client7') {
      const locations = [{ name: 'saves', location: '<?DOCUMENTS?>\\Gog Test\\Saves' }, { name: 'config', location: '<?INSTALL?>/config' }, { name: 'odd', location: '<?UNKNOWN?>/x' }];
      json({ content: { Windows: { cloudStorage: { enabled: true, locations } } } });
    } else if (path.startsWith('/artwork/') && this.refuseDetails > 0) {
      this.refuseDetails--;
      status(503);
    } else if (path.startsWith('/artwork/')) {
      const image = { url_format: `${base}/cover{formatter}.{ext}` };
      json({
        summary: { '*': 'A test game about testing.' },
        game: { vertical_cover: image, background: null, developers: [{ name: 'Test Studio' }], genres: [{ name: { '*': 'Puzzle' } }], first_release_date: '2020-02-01T00:00:00+0000', screenshots: Array.from({ length: 6 }, (_, i) => ({ url_format: `${base}/cover{formatter}.{ext}?n=${i}` })) },
      });
    }
    else if (path.startsWith('/storage/v1/user1/client7')) {
      if (token !== 'client7') return status(401), true;
      const name = path.slice('/storage/v1/user1/client7/'.length).split('/').map(decodeURIComponent).join('/');
      const file = this.stored.get(name);
      if (!name) json([...this.stored].map(([n, { hash, modified }]) => ({ name: n, hash, last_modified: modified })));
      else if (request.method === 'PUT') {
        if (this.rejectUploads) return status(507), true;
        this.stored.set(name, { hash: request.headers['etag'] as string, body: Buffer.concat(body), modified: request.headers['x-object-meta-locallastmodified'] as string });
        status(201);
      } else if (request.method === 'DELETE') status(this.stored.delete(name) ? 204 : 404);
      else if (!file) status(404);
      else response.writeHead(200, { 'content-encoding': 'gzip', 'x-object-meta-locallastmodified': file.modified }).end(file.body);
    } else status(404);
    return true;
  }
}
