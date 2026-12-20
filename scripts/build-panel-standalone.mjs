// Gera UM arquivo HTML com o painel do restaurante inteiro (login, pedidos, cozinha, entregas, cardápio, estoque, financeiro…), sem servidor e sem rede.
// Uso:  node scripts/build-panel-standalone.mjs [saida.html]      (padrão: dist/marmitaflow-painel.html)
// É o MESMO painel de panel/ (as mesmas telas, o mesmo banco Postgres): o motor do banco (PGlite, WebAssembly), as migrações e o código das telas vão
// dentro da página; ao abrir, ela cria o banco na memória da aba e o restaurante de demonstração (com datas de hoje). Ao fechar a página, o banco some.
import { readFileSync, writeFileSync, mkdirSync, readdirSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
import { createHash } from 'node:crypto';
import { dirname, join, resolve, posix } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { SUPABASE_STUB } from '../test/helpers.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const panel = join(root, 'panel');
const pglite = join(root, 'node_modules', '@electric-sql', 'pglite', 'dist');
const read = (...p) => readFileSync(join(...p), 'utf8').replace(/\r\n/g, '\n');
const b64 = buf => Buffer.from(buf).toString('base64');
const gz = buf => gzipSync(buf, { level: 9 });

// ───────────── um «ligador» de módulos ES para um arquivo só ─────────────
// Cada módulo vira uma função com escopo próprio (os nomes se repetem entre telas); import/export viram leituras e gravações num registro.
const IMPORT_RE = /(^|;)import\s*([{*\w][\s\S]*?)\s*from\s*(["'])(.+?)\3/gm;   // no código minificado há vários import na mesma linha
const resolveSpec = (spec, from) => (spec.startsWith('.') ? posix.normalize(posix.join(posix.dirname(from), spec)) : spec);

function parseClause(clause) {
  const parts = []; let rest = clause.trim(), ns = null;
  const star = /^(?:([\w$]+)\s*,\s*)?\*\s*as\s+([\w$]+)$/.exec(rest);
  if (star) { if (star[1]) parts.push(`default: ${star[1]}`); ns = star[2]; return { parts, ns }; }
  const m = /^(?:([\w$]+)\s*,?\s*)?(\{[\s\S]*\})?$/.exec(rest);
  if (!m) throw new Error(`import não reconhecido: ${clause}`);
  if (m[1]) parts.push(`default: ${m[1]}`);
  if (m[2]) for (const item of m[2].slice(1, -1).split(',').map(s => s.trim()).filter(Boolean)) {
    const [a, b] = item.split(/\s+as\s+/); parts.push(b ? `${a}: ${b}` : a);
  }
  return { parts, ns };
}

function transform(id, src) {
  const deps = [];
  let body = src.replace(/^\/\/# sourceMappingURL=.*$/gm, '')
    .replace(/(^|;)import\s*(["'])(.+?)\2/gm, (_, pre, _q, spec) => { deps.push(resolveSpec(spec, id)); return pre; })     // import "x.js": só efeitos
    .replace(IMPORT_RE, (_, pre, clause, _q, spec) => {
    const dep = resolveSpec(spec, id); deps.push(dep);
    const { parts, ns } = parseClause(clause);
    if (ns) return pre + `const ${ns} = __m[${JSON.stringify(dep)}];` + (parts.length ? ` const { ${parts.join(', ')} } = __m[${JSON.stringify(dep)}];` : '');
    return pre + (parts.length ? `const { ${parts.join(', ')} } = __m[${JSON.stringify(dep)}];` : '');
  });
  const out = [];                                                      // [nome exportado, nome local]
  body = body.replace(/\bexport\s*\{([^}]*)\}\s*;?/g, (_, list) => {   // export { a as b, c }
    for (const item of list.split(',').map(s => s.trim()).filter(Boolean)) { const [a, b] = item.split(/\s+as\s+/); out.push([b ?? a, a]); }
    return '';
  });
  body = body.replace(/^export default /gm, '__exp.default = ');
  body = body.replace(/^export (async function|function|const|let|class) ([\w$]+)/gm, (_, kind, name) => { out.push([name, name]); return `${kind} ${name}`; });
  const ret = `return Object.assign(__exp, { ${out.map(([n, l]) => (n === l ? n : `${JSON.stringify(n)}: ${l}`)).join(', ')} });`;
  return { id, deps, code: `__m[${JSON.stringify(id)}] = await (async () => {\nconst __exp = {};\n${body}\n${ret}\n})();` };
}

export function link(modules, entry) {
  const parsed = new Map(modules.map(({ id, src }) => [id, transform(id, src)]));
  const order = [], seen = new Set();
  const visit = id => {
    if (seen.has(id)) return; seen.add(id);
    const m = parsed.get(id); if (!m) throw new Error(`módulo que não existe: ${id}`);
    m.deps.forEach(visit); order.push(m);
  };
  visit(entry);
  return order;
}

// ───────────── o que vai dentro da página ─────────────
const VIEW_IDS = ['inicio', 'dashboard', 'pedidos', 'cozinha', 'entregas', 'clientes', 'cardapio', 'estoque', 'cupons', 'financeiro', 'mensagens', 'equipe', 'config', 'plataforma', 'lab'];

function bootInfo() {
  const dir = join(root, 'db', 'migrations');
  const migrations = readdirSync(dir).filter(f => f.endsWith('.sql')).sort().map(name => ({ name, sql: read(dir, name) }));
  const version = createHash('sha1').update(SUPABASE_STUB).update(migrations.map(m => m.name + m.sql).join('\0')).digest('hex').slice(0, 12);
  return { version, stub: SUPABASE_STUB, migrations };
}

const once = (src, from, to) => { if (!src.includes(from)) throw new Error(`trecho não encontrado: ${from.slice(0, 70)}`); return src.replace(from, to); };

/** Troca o que depende de servidor, endereço da página ou módulos carregados na hora; o resto do código fica como está. */
function adapt(id, src) {
  if (id === 'js/main.mjs') {
    src = src.replace(/\blocation\.hash\b/g, 'NAV.hash');
    src = once(src, "history.replaceState(null, '', `#/${view.id}`)", 'NAV.replace(`#/${view.id}`)');
    src = once(src, "window.addEventListener('hashchange', onHash);", 'NAV.onchange = onHash;');
    src = once(src, '(await import(`./views/${id}.mjs`)).default', 'VIEWS[id]');
    src = once(src, "await import('./loja/loja.mjs')", "__m['js/loja/loja.mjs']");
    src = once(src, 'if (!navigator.locks) return Promise.resolve(true);', 'return Promise.resolve(true);');     // um banco só na memória: não há outra aba para brigar
  }
  if (id === 'js/session.mjs') src = once(src, 'rodando só neste computador: nada sai desta máquina e nada foi publicado.', 'rodando só nesta aba do navegador, com pessoas e pedidos fictícios: nada é enviado a lugar nenhum.');
  if (id === 'js/loja/loja.mjs') src = src.replace(/\blocation\.hash\b/g, 'NAV.hash');
  return src;
}

export function buildPanelHtml() {
  const files = [];
  const add = (id, file, over) => files.push({ id, src: adapt(id, over ?? read(panel, ...file.split('/'))) });
  for (const f of ['ui', 'driver', 'api', 'auth', 'seed', 'session', 'main']) add(`js/${f}.mjs`, `js/${f}.mjs`);
  files.push({ id: 'js/boot.mjs', src: read(root, 'scripts', 'standalone-boot.mjs').replace("from 'pglite/index.js'", "from '../pglite/index.js'") });
  add('js/loja/cart.mjs', 'js/loja/cart.mjs'); add('js/loja/loja.mjs', 'js/loja/loja.mjs'); add('js/views/_order.mjs', 'js/views/_order.mjs');
  for (const v of VIEW_IDS) add(`js/views/${v}.mjs`, `js/views/${v}.mjs`);
  // PGlite: o motor do banco, com os pedaços que ele importa
  for (const f of readdirSync(pglite).filter(f => /^(index|chunk-.*)\.js$/.test(f))) files.push({ id: `pglite/${f}`, src: readFileSync(join(pglite, f), 'utf8') });

  // os módulos das telas entram pelo main (via VIEWS), então o ligador parte de um «ponto de entrada» que importa tudo
  const entrySrc = [...VIEW_IDS.map((v, i) => `import * as v${i} from './views/${v}.mjs';`), "import * as loja from './loja/loja.mjs';", "import * as main from './main.mjs';"].join('\n');
  files.push({ id: 'js/_entry.mjs', src: entrySrc });
  const order = link(files, 'js/_entry.mjs').filter(m => m.id !== 'js/_entry.mjs');
  const main = order.find(m => m.id === 'js/main.mjs'), rest = order.filter(m => m !== main);
  const views = `const VIEWS = { ${VIEW_IDS.map(v => `${v}: __m['js/views/${v}.mjs'].default`).join(', ')} };`;

  const wasm = gz(readFileSync(join(pglite, 'pglite.wasm'))), data = gz(readFileSync(join(pglite, 'pglite.data')));
  const BIN = { wasm: b64(wasm), data: b64(data), pgcrypto: b64(readFileSync(join(pglite, 'pgcrypto.tar.gz'))), btree_gist: b64(readFileSync(join(pglite, 'btree_gist.tar.gz'))) };
  const info = JSON.stringify(bootInfo()).replace(/</g, '\\u003c');

  const css = ['base', 'panel', 'loja'].map(n => read(panel, 'css', `${n}.css`)).join('\n');
  let body = /<body>([\s\S]*?)<script type="module"[^>]*><\/script>/.exec(read(panel, 'index.html'))[1];
  body = once(body, 'demonstração local</span>', 'demonstração · some ao fechar a página</span>');

  const js = `// Tudo abaixo roda dentro desta página: nada é buscado na internet nem enviado a lugar nenhum.
// Alguns navegadores bloqueiam o armazenamento local dentro de páginas incorporadas: sem ele, a sessão fica só na memória.
try { window.localStorage.setItem('mf-probe', '1'); window.localStorage.removeItem('mf-probe'); }
catch { const mem = new Map(); Object.defineProperty(window, 'localStorage', { configurable: true, value: {
  getItem: k => (mem.has(k) ? mem.get(k) : null), setItem: (k, v) => { mem.set(k, String(v)); }, removeItem: k => { mem.delete(k); }, clear: () => mem.clear(),
  key: i => [...mem.keys()][i] ?? null, get length() { return mem.size; } } }); }
if (typeof crypto.randomUUID !== 'function') crypto.randomUUID = () => '10000000-1000-4000-8000-100000000000'.replace(/[018]/g, c => (c ^ crypto.getRandomValues(new Uint8Array(1))[0] & 15 >> c / 4).toString(16));
// Só um #nome passa entre o endereço de uma página incorporada e a página: a navegação (#/pedidos, #/loja/...) fica por dentro.
const NAV = { h: '', onchange: null, get hash() { return this.h; }, set hash(v) { const s = String(v); if (s === this.h) return; this.h = s; this.onchange?.(); }, replace(v) { this.h = String(v); } };
document.addEventListener('click', e => {
  const a = e.target.closest?.('a[href^="#/"]'); if (!a) return;
  e.preventDefault(); NAV.hash = a.getAttribute('href');
}, true);
const __m = {};
const BIN = ${JSON.stringify(BIN)};
const BOOT_INFO = ${info};
${rest.map(m => m.code).join('\n')}
${views}
${main.code}`;

  return `<!DOCTYPE html>
<html lang="pt-BR">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>MarmitaFlow · Painel do restaurante (demonstração)</title>
<meta name="claude:search" content="Painel de gestão de uma marmitaria em versão de demonstração, com entrada por e-mail e senha: pedidos, cozinha, entregas, clientes, cardápio, estoque, cupons, financeiro, equipe, dashboard e administração da plataforma. Funciona no computador e no celular. Parece o sistema de gestão de um restaurante delivery.">
<meta name="robots" content="noindex">
<style>
${css}
</style>
</head>
<body>
${body}
<script type="module">
${js}
</script>
</body>
</html>
`;
}

// ── linha de comando ──
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const out = resolve(process.argv[2] ?? join(root, 'dist', 'marmitaflow-painel.html'));
  mkdirSync(dirname(out), { recursive: true });
  const html = buildPanelHtml();
  writeFileSync(out, html);
  console.log(`ok: ${out} (${(Buffer.byteLength(html) / 1048576).toFixed(1)} MB)`);
}
