// Gera UM arquivo HTML com o dashboard (as duas abas), sem servidor e sem rede: o CSS, o código da tela e uma foto dos números da demonstração vão dentro.
// Uso:  node scripts/build-standalone.mjs [saida.html]      (padrão: dist/marmitaflow-dashboard.html)
// A tela é a MESMA do painel (panel/js/views/dashboard.mjs); só a origem dos números muda: em vez de consultar o banco, lê a foto embutida.
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const panel = join(root, 'panel');
const PERIODS = [1, 7, 30];

/** Consulta o banco de demonstração (já com seed) e devolve a foto: restaurante (Ana) e plataforma, para cada período. */
export async function collectSnapshots({ api, demo, driver }) {
  const today = await driver.scalar(null, `select (now() at time zone 'America/Sao_Paulo')::date::text`);
  const from = async n => driver.scalar(null, `select ($1::date - $2::int)::text`, [today, n - 1]);
  const ana = api.as(demo.users.ana), root_ = api.as(demo.users.root);
  const snap = { rest: {}, plat: {}, health: null, tenant: 'Marmitaria da Ana', today };
  for (const n of PERIODS) {
    const r = { from: await from(n), to: today };
    snap.rest[n] = await ana.rpc('dashboard_overview', { tenant: demo.tenantA, branch: demo.branchA, ...r });     // com a filial, como o painel (assim o estoque aparece)
    snap.plat[n] = await root_.rpc('platform_overview', r);
  }
  const { generated_at, ...health } = await root_.rpc('platform_health');
  snap.health = health;
  return snap;
}

const read = (...p) => readFileSync(join(...p), 'utf8').replace(/\r\n/g, '\n');

/** Monta o HTML. `snap` vem de collectSnapshots; `stamp` é o texto da data da foto. */
export function buildStandaloneHtml(snap, stamp) {
  const css = read(panel, 'css', 'base.css') + '\n' + read(panel, 'css', 'panel.css');
  const sprite = /<svg width="0" height="0"[\s\S]*?<\/svg>/.exec(read(panel, 'index.html'))[0];
  const ui = read(panel, 'js', 'ui.mjs').replace(/^export (const|function|async function|class) /gm, '$1 ');
  const view = read(panel, 'js', 'views', 'dashboard.mjs')
    .replace(/^import .*$/m, '')
    .replace(/^export default \{/m, 'const dashboardView = {');
  const data = JSON.stringify(snap).replace(/</g, '\\u003c');
  const js = `'use strict';
(() => {
${ui}
${view}
const SNAP = ${data};
const spanDays = a => Math.round((Date.parse(a.to) - Date.parse(a.from)) / 864e5) + 1;     // a foto tem os períodos de 1, 7 e 30 dias
const pick = (table, a) => table[spanDays(a)] ?? table[7];
const ctx = {
  tenant: { name: SNAP.tenant }, can: () => true, isPlatform: () => true,
  rpcBranch: (fn, a) => Promise.resolve(pick(SNAP.rest, a)),
  db: { rpc: (fn, a) => Promise.resolve(fn === 'platform_health' ? SNAP.health : pick(SNAP.plat, a)) },
};
const shell = { setSub: t => { document.getElementById('sub').textContent = t ?? ''; } };
dashboardView.mount(document.getElementById('view'), ctx, shell).catch(e => { document.getElementById('view').textContent = 'Não foi possível desenhar o dashboard: ' + e.message; });
})();`;
  return `<!DOCTYPE html>
<html lang="pt-BR">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>MarmitaFlow · Dashboard</title>
<meta name="claude:search" content="Dashboard de vendas e operação de uma marmitaria e visão da plataforma para a administração, com números de demonstração. Mostra faturamento por dia e por dia da semana, pedidos por hora, mais vendidos, financeiro, entregas e entregadores, estoque abaixo do mínimo, pedidos recentes, cupons, lista de restaurantes, planos e saúde do sistema, com abas, períodos de hoje, 7 e 30 dias, dicas nos gráficos e tabelas. Parece um painel administrativo de delivery.">
<meta name="robots" content="noindex">
<style>
${css}
.sa-head{display:flex;flex-wrap:wrap;align-items:baseline;gap:4px 14px;padding:16px 24px 0}
.sa-head h1{font-size:20px;margin:0}
.sa-head #sub{color:var(--muted);font-size:14px}
.sa-note{margin:10px 24px 0;padding:10px 14px;border-radius:10px;background:var(--info-bg);color:var(--info);font-size:14px;font-weight:600}
a[href^="#/"]{display:none}                     /* atalhos para outras telas do painel: não existem nesta página */
.row:has(> a[href^="#/"]:only-child){display:none}
@media (max-width:860px){.sa-head{padding:14px 16px 0}.sa-note{margin:10px 16px 0}}
</style>
</head>
<body>
${sprite}
<header class="sa-head"><h1>MarmitaFlow · Dashboard</h1><span id="sub"></span></header>
<div class="sa-note">Números de demonstração (restaurante fictício), tirados do banco local do MarmitaFlow em ${stamp}. Esta página é uma foto: não atualiza sozinha.</div>
<main id="view"></main>
<div id="toasts"></div>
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
  const out = resolve(process.argv[2] ?? join(root, 'dist', 'marmitaflow-dashboard.html'));
  const d = await bootDemo();
  try {
    const snap = await collectSnapshots(d);
    const stamp = new Date().toLocaleString('pt-BR', { timeZone: 'America/Sao_Paulo', dateStyle: 'short', timeStyle: 'short' });
    mkdirSync(dirname(out), { recursive: true });
    writeFileSync(out, buildStandaloneHtml(snap, stamp));
    console.log(`ok: ${out}`);
  } finally { await d.close(); }
}
