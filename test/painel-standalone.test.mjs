// Painel em página única (sem servidor): o «ligador» de módulos, e a página montada (compila, sem rede, com o motor do banco, as migrações e as 15 telas).
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync, readdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { buildPanelHtml, link } from '../scripts/build-panel-standalone.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;
const run = async (modules, entry) => {                                    // monta e executa os módulos como a página faz
  const __m = {};
  await new AsyncFunction('__m', link(modules, entry).map(m => m.code).join('\n'))(__m);
  return __m;
};

test('ligador: exports e imports de todos os jeitos que o painel e o PGlite usam', async () => {
  const m = await run([
    { id: 'a/util.mjs', src: `export const dobro = n => n * 2;\nexport async function soma(a, b) { return a + b; }\nexport class Caixa { constructor(v) { this.v = v; } }\nexport let contador = 7;\n` },
    { id: 'a/tela.mjs', src: `import { dobro, soma as somar } from './util.mjs';\nimport * as U from './util.mjs';\nexport default { id: 'tela', rodar: async () => [dobro(4), await somar(1, 2), new U.Caixa(9).v, U.contador] };\n` },
    { id: 'a/multi.mjs', src: `import {\n  dobro,\n  soma,\n} from "./util.mjs";\nexport const r = dobro(3);\n` },
    { id: 'lib/c.js', src: `var Z=5,Y=(n=>n+1);export{Z as a,Y as b};\n//# sourceMappingURL=c.js.map` },
    // minificado: vários import na mesma linha, import só de efeitos e export{...} no fim
    { id: 'lib/c2.js', src: `import"./c.js";import{a as k}from"./c.js";import{b as inc}from"./c.js";var Q=inc(k);export{Q as total,inc as incrementar};` },
    { id: 'a/entry.mjs', src: `import * as t from './tela.mjs';\nimport * as mm from './multi.mjs';\nimport * as c2 from '../lib/c2.js';\nexport const todos = { t, mm, c2 };\n` },
  ], 'a/entry.mjs');
  const { t, mm, c2 } = m['a/entry.mjs'].todos;
  assert.equal(t.default.id, 'tela');
  assert.deepEqual(await t.default.rodar(), [8, 3, 9, 7]);
  assert.equal(mm.r, 6);
  assert.equal(c2.total, 6); assert.equal(c2.incrementar(1), 2);
  assert.throws(() => link([{ id: 'x.mjs', src: `import { a } from './nao-existe.mjs';` }], 'x.mjs'), /não existe/);
});

test('página única do painel: um arquivo só, compila, sem rede, com motor do banco, migrações e as 15 telas', () => {
  const html = buildPanelHtml();
  assert.ok(Buffer.byteLength(html) < 15 * 1048576, 'cabe no limite de uma página (16 MiB)');
  assert.ok(html.startsWith('<!DOCTYPE html>') && /<title>[^<]+<\/title>\s*<meta name="claude:search"/.test(html));
  const script = /<script type="module">\n([\s\S]*)<\/script>\n<\/body>/.exec(html)[1];
  const dir = mkdtempSync(join(tmpdir(), 'mf-painel-'));
  try { writeFileSync(join(dir, 'pagina.mjs'), script); execFileSync(process.execPath, ['--check', join(dir, 'pagina.mjs')]); }
  finally { rmSync(dir, { recursive: true, force: true }); }          // se o código não compila como módulo, o --check falha o teste

  assert.ok(!/(src|href)=["']https?:|url\(\s*["']?https?:|@import|<link |<script src|<iframe/i.test(html), 'nada carregado de fora');
  assert.ok(!/\blocation\.hash\b|history\.(replace|push)State|addEventListener\('hashchange'/.test(script), 'a navegação não depende do endereço da página');
  assert.ok(!/import\(`\.\/views|import\('\.\/loja/.test(script), 'nenhuma tela do painel é carregada na hora, via import()');   // (os import() do PGlite são do Node/OPFS e nunca rodam no navegador)
  assert.ok(!/if \(!navigator\.locks\)/.test(script), 'sem trava entre abas: o banco só vive na memória desta aba');
  for (const id of ['inicio', 'dashboard', 'pedidos', 'cozinha', 'entregas', 'clientes', 'cardapio', 'estoque', 'cupons', 'financeiro', 'mensagens', 'equipe', 'config', 'plataforma', 'lab']) {
    assert.ok(script.includes(`__m["js/views/${id}.mjs"]`), `a tela ${id} está na página`);
  }
  assert.ok(script.includes('__m["js/loja/loja.mjs"]') && script.includes('mountStore'), 'a vitrine do cliente também (mesma página, mesmo banco)');
  assert.ok(script.includes('NAV.onchange = onHash') && script.includes('VIEWS[id]'));
  assert.ok(script.includes('id="sf-delay"') && script.includes('delay_flagged') && script.includes("'delay', case when"), 'o aviso de atraso da cozinha chega ao acompanhamento do cliente (tela e consulta no banco)');
  assert.ok(html.includes('id="store-back"') && html.includes('Voltar ao painel do restaurante') && script.includes("$('store-back').hidden = false") && script.includes("$('store-back').hidden = true"), 'a vitrine tem a faixa «Voltar ao painel» (e ela some ao voltar)');
  assert.ok(html.includes('some ao fechar a página') && !html.includes('nada foi publicado'), 'os avisos de tela dizem a verdade para uma página hospedada');
});

test('página única do painel: o motor do banco, os arquivos dele e as migrações dentro da página são os de verdade', () => {
  const html = buildPanelHtml();
  const grab = k => new RegExp(`"${k}":"([A-Za-z0-9+/=]+)"`).exec(html)[1];
  const dist = join(root, 'node_modules', '@electric-sql', 'pglite', 'dist');
  const same = (k, file, zipped) => { const bytes = Buffer.from(grab(k), 'base64'); assert.ok(Buffer.compare(zipped ? gunzipSync(bytes) : bytes, readFileSync(join(dist, file))) === 0, `${k} confere com ${file}`); };
  same('wasm', 'pglite.wasm', true); same('data', 'pglite.data', true); same('pgcrypto', 'pgcrypto.tar.gz', false); same('btree_gist', 'btree_gist.tar.gz', false);
  const names = readdirSync(join(root, 'db', 'migrations')).filter(f => f.endsWith('.sql')).sort();
  const info = JSON.parse(/const BOOT_INFO = (\{[\s\S]*?\});\n/.exec(html)[1]);
  assert.deepEqual(info.migrations.map(m => m.name), names, 'todas as migrações, na ordem');
  for (const m of info.migrations) assert.equal(m.sql, readFileSync(join(root, 'db', 'migrations', m.name), 'utf8').replace(/\r\n/g, '\n'), `${m.name} confere`);
  assert.ok(info.stub.includes('auth') && /^[0-9a-f]{12}$/.test(info.version));
});
