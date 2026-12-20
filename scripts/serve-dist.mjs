// Só para conferir as páginas únicas de dist/ no navegador do app (que não abre arquivo grande): serve a pasta dist/ em 127.0.0.1:5175, nada mais.
//   node scripts/serve-dist.mjs
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { dirname, join, normalize, sep } from 'node:path';

const dist = join(dirname(fileURLToPath(import.meta.url)), '..', 'dist');
createServer(async (req, res) => {
  try {
    const url = new URL(req.url, 'http://localhost');
    const name = decodeURIComponent(url.pathname).slice(1) || 'marmitaflow-painel.html';
    const file = normalize(join(dist, name));
    if (!file.startsWith(dist + sep) || !/\.html$/.test(file)) { res.writeHead(404); return res.end('não encontrado'); }
    const headers = { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer' };
    // ?estrito: abre a página com as restrições de um artefato (moldura isolada, sem rede, só código da própria página)
    if (url.searchParams.has('estrito')) headers['content-security-policy'] = "sandbox allow-scripts allow-forms allow-popups allow-modals; default-src 'none'; script-src 'unsafe-inline' 'wasm-unsafe-eval'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:";
    res.writeHead(200, headers);
    res.end(await readFile(file));
  } catch { res.writeHead(404); res.end('não encontrado'); }
}).listen(5175, '127.0.0.1', () => console.log('dist em http://127.0.0.1:5175'));
