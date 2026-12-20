// Gera UM arquivo HTML com a vitrine do cliente (cardápio, sacola, checkout e acompanhamento), sem servidor e sem rede.
// Uso:  node scripts/build-store-standalone.mjs [saida.html]      (padrão: dist/marmitaflow-vitrine.html)
// A tela é a MESMA da vitrine do painel (panel/js/loja/loja.mjs e cart.mjs). Só muda de onde vêm os dados: em vez do banco, um «banco» de
// brinquedo (scripts/demo-store.mjs) com o cardápio da demonstração. O pedido é simulado na própria página: nada é cobrado nem salvo no banco.
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const panel = join(root, 'panel');
const SLUG = 'marmitaria-da-ana';

/** Foto do que a vitrine mostra: dados da loja, cardápio, regiões de entrega e cupons (as regras de desconto, para a simulação). */
export async function collectStoreSnapshot({ api, demo, driver }) {
  const db = api.anon();
  const info = await db.rpc('store_info', { slug: SLUG });
  const menu = await db.rpc('store_menu', { slug: SLUG });
  const zones = await db.rpc('store_zones', { slug: SLUG, branch: menu.branch_id });
  const coupons = (await driver.sql(`select code, description, kind, value, max_discount_cents, min_order_cents, starts_at, ends_at, first_order_only, channels
                                       from public.coupons where tenant_id = $1 and is_active and archived_at is null order by code`, [demo.tenantA])).rows
    .map(c => ({ ...c, value: Number(c.value) }));
  return { slug: SLUG, info, menu, zones, coupons, next_number: 100 };
}

const read = (...p) => readFileSync(join(...p), 'utf8').replace(/\r\n/g, '\n');
const exportsOf = src => [...src.matchAll(/^export (?:async function|function|const|class) (\w+)/gm)].map(m => m[1]);
/** Embrulha um módulo num escopo próprio (a vitrine e o ui.mjs têm nomes iguais, como MOD) e devolve o que ele exporta. */
function asModule(src, name, prelude = '') {
  const names = exportsOf(src);
  const body = src.replace(/^import .*$/gm, '').replace(/^export (async function|function|const|class) /gm, '$1 ');
  return `const ${name} = (() => {\n${prelude}\n${body}\nreturn { ${names.join(', ')} };\n})();`;
}

/** Monta o HTML. `snap` vem de collectStoreSnapshot; `stamp` é o texto da data da foto. */
export function buildStoreHtml(snap, stamp) {
  const css = read(panel, 'css', 'base.css') + '\n' + read(panel, 'css', 'loja.css');
  const sprite = /<svg width="0" height="0"[\s\S]*?<\/svg>/.exec(read(panel, 'index.html'))[0];
  const ui = asModule(read(panel, 'js', 'ui.mjs'), 'UI');
  const cart = asModule(read(panel, 'js', 'loja', 'cart.mjs'), 'CART', 'const { brl } = UI;');
  const backend = read(root, 'scripts', 'demo-store.mjs').replace(/^export (const|function) /gm, '$1 ');
  const loja = asModule(
    read(panel, 'js', 'loja', 'loja.mjs').replace(/\blocation\.hash\b/g, 'NAV.hash'),          // sem #/caminho (a página do artefato só aceita #nome): a navegação é interna
    'LOJA', 'const { h, raw, setHtml, brl, icon, toast, hhmm, phoneFmt } = UI;\nconst C = CART;');
  const data = JSON.stringify(snap).replace(/</g, '\\u003c');
  const coupons = snap.coupons.map(c => `<b>${c.code}</b> (${c.description})`).join(' e ');
  const js = `'use strict';
// crypto.randomUUID só existe em contexto seguro: sem ele, o código do pedido sai de getRandomValues
if (typeof crypto.randomUUID !== 'function') crypto.randomUUID = () => '10000000-1000-4000-8000-100000000000'.replace(/[018]/g, c => (c ^ crypto.getRandomValues(new Uint8Array(1))[0] & 15 >> c / 4).toString(16));
${ui}
${cart}
${backend}
const SNAP = ${data};
const NAV = { h: '#/loja/' + SNAP.slug, get hash() { return this.h; }, set hash(v) { this.h = v; NAV.onchange?.(); } };
${loja}
(async () => {
  const storage = (() => { try { const s = window.localStorage; s.setItem('mf-probe', '1'); s.removeItem('mf-probe'); return s; } catch { return null; } })();
  const back = createDemoStore({ snap: SNAP, C: CART, storage });
  document.body.dataset.mode = 'store';
  const api = { anon: () => ({ rpc: async (name, args) => back.rpc(name, args) }) };
  const driver = {};
  document.addEventListener('click', e => {                           // os links da vitrine são #/loja/...: navega por dentro, sem mexer no endereço da página
    const a = e.target.closest?.('a[href^="#/"]'); if (!a) return;
    e.preventDefault(); NAV.hash = a.getAttribute('href');
  }, true);
  let store = null;
  NAV.onchange = () => store?.navigate();
  store = await LOJA.mountStore(document.getElementById('store'), { api, driver, slug: SNAP.slug });
})().catch(e => { document.getElementById('store').hidden = false; document.getElementById('store').textContent = 'Não foi possível abrir a vitrine: ' + e.message; });`;
  return `<!DOCTYPE html>
<html lang="pt-BR">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>MarmitaFlow · Vitrine do cliente</title>
<meta name="claude:search" content="Vitrine de pedidos online de uma marmitaria, em versão de demonstração: cardápio por categoria, busca, sacola, escolha de opções, entrega ou retirada, cupom, Pix simulado e acompanhamento do pedido passo a passo. Funciona no celular e no computador. Parece o site de pedidos de um restaurante delivery.">
<meta name="robots" content="noindex">
<style>
${css}
.sa-note{padding:10px 16px;background:var(--info-bg,#dbe9f9);color:var(--info,#1f5fae);font:600 13px/1.45 var(--font-body,system-ui);text-align:center}
.sa-note b{font-family:var(--font-mono,monospace)}
</style>
</head>
<body data-mode="store">
${sprite}
<div class="sa-note" role="note">Demonstração da vitrine do cliente: cardápio e preços da Marmitaria da Ana (restaurante fictício), tirados do banco local do MarmitaFlow em ${stamp}.
O pedido é simulado nesta página: nada é cobrado, enviado nem salvo no banco, e o andamento anda mais rápido que o de verdade. Cupons para testar: ${coupons}.</div>
<div id="store" hidden></div>
<div id="toasts" aria-live="polite"></div>
<script>
${js}
</script>
</body>
</html>
`;
}

// ── linha de comando ──
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const { bootDemo } = await import('../panel/dev/node-boot.mjs');
  const out = resolve(process.argv[2] ?? join(root, 'dist', 'marmitaflow-vitrine.html'));
  const d = await bootDemo();
  try {
    const snap = await collectStoreSnapshot(d);
    const stamp = new Date().toLocaleString('pt-BR', { timeZone: 'America/Sao_Paulo', dateStyle: 'short', timeStyle: 'short' });
    mkdirSync(dirname(out), { recursive: true });
    writeFileSync(out, buildStoreHtml(snap, stamp));
    console.log(`ok: ${out}`);
  } finally { await d.close(); }
}
