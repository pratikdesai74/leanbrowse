import { createServer, type Server } from 'node:http';
import { readFile } from 'node:fs/promises';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

/** Serves test/fixtures on a random local port. /p/<n> maps to p.html. */
export async function serveFixtures(): Promise<{ url: string; server: Server }> {
  const dir = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'test', 'fixtures');
  const server = createServer(async (req, res) => {
    let path = (req.url ?? '/').split('?')[0];
    if (path === '/' ) path = '/shop.html';
    if (path.startsWith('/p/')) path = '/p.html';
    try {
      const body = await readFile(join(dir, path.replace(/\.\./g, '')));
      const type = path.endsWith('.pdf') ? 'application/pdf' : 'text/html; charset=utf-8';
      res.writeHead(200, { 'content-type': type }).end(body);
    } catch {
      res.writeHead(404, { 'content-type': 'text/html' }).end('<title>Not found</title><h1>Not found</h1>');
    }
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const port = (server.address() as any).port;
  return { url: `http://127.0.0.1:${port}`, server };
}
