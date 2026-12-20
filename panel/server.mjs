// Servidor local do painel. Só serve arquivos deste computador em 127.0.0.1: não abre porta para a rede e não chama nenhum serviço externo.
//   node panel/server.mjs          →  http://127.0.0.1:5174
import { createServer } from 'node:http';
import { readFile, readdir } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { dirname, join, normalize, extname, sep } from 'node:path';
import { SUPABASE_STUB } from '../test/helpers.mjs';
import { SECURITY_HEADERS } from './security-headers.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..');
const pglite = join(root, 'node_modules', '@electric-sql', 'pglite', 'dist');
const PORT = Number(process.env.PORT ?? 5174);
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8', '.wasm': 'application/wasm', '.svg': 'image/svg+xml', '.map': 'application/json', '.gz': 'application/gzip', '.data': 'application/octet-stream' };

async function boot() {
  const dir = join(root, 'db', 'migrations');
  const names = (await readdir(dir)).filter(f => f.endsWith('.sql')).sort();
  const migrations = await Promise.all(names.map(async name => ({ name, sql: await readFile(join(dir, name), 'utf8') })));
  const version = createHash('sha1').update(SUPABASE_STUB).update(migrations.map(m => m.name + m.sql).join('\0')).digest('hex').slice(0, 12);
  return { version, stub: SUPABASE_STUB, migrations };
}

function inside(base, rel) {                                  // evita sair da pasta com ../
  const p = normalize(join(base, rel));
  return p === base || p.startsWith(base + sep) ? p : null;
}

createServer(async (req, res) => {
  try {
    const url = new URL(req.url, 'http://localhost');
    const path = decodeURIComponent(url.pathname);
    if (path === '/boot.json') {
      res.writeHead(200, { ...SECURITY_HEADERS, 'content-type': TYPES['.json'], 'cache-control': 'no-store' });
      return res.end(JSON.stringify(await boot()));
    }
    let file = null;
    if (path.startsWith('/vendor/pglite/')) file = inside(pglite, path.slice('/vendor/pglite/'.length));
    else file = inside(join(root, 'panel'), path === '/' ? 'index.html' : path.slice(1));
    if (!file) { res.writeHead(403, SECURITY_HEADERS); return res.end('forbidden'); }
    const body = await readFile(file);
    res.writeHead(200, { ...SECURITY_HEADERS, 'content-type': TYPES[extname(file)] ?? 'application/octet-stream', 'cache-control': 'no-store' });
    res.end(body);
  } catch (e) {
    res.writeHead(e.code === 'ENOENT' ? 404 : 500, SECURITY_HEADERS); res.end(e.code === 'ENOENT' ? 'not found' : 'erro');
  }
}).listen(PORT, '127.0.0.1', () => console.log(`MarmitaFlow painel em http://127.0.0.1:${PORT}`));
