// Dashboard: os números do restaurante (dashboard_overview) e da plataforma (platform_overview).
// Regra do teste: nenhum número vale por si; cada um é conferido contra outra fonte (livro-razão, pedidos, o outro período) ou contra uma identidade.
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { bootDemo } from '../panel/dev/node-boot.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
let d, api, demo, U, A, B, ana, erin, dave, kai, fin, bob, boss, anon, today, d6, d13;

const code = async p => { try { await p; return null; } catch (e) { return e.code ?? e.message; } };
const sum = (rows, k) => rows.reduce((s, r) => s + Number(r[k]), 0);
const SALE = `('paid','confirmed','preparing','ready','out_for_delivery','completed')`;

before(async () => {
  d = await bootDemo();
  ({ api, demo } = d); U = demo.users; A = demo.tenantA; B = demo.tenantB;
  [ana, erin, dave, kai, fin, bob, boss] = ['ana', 'erin', 'dave', 'kai', 'fin', 'bob', 'root'].map(k => api.as(U[k]));
  anon = api.anon();
  const sql = q => d.driver.scalar(null, q);
  today = await sql(`select (now() at time zone 'America/Sao_Paulo')::date::text`);
  d6 = await sql(`select ((now() at time zone 'America/Sao_Paulo')::date - 6)::text`);
  d13 = await sql(`select ((now() at time zone 'America/Sao_Paulo')::date - 13)::text`);
});
after(async () => { await d?.close(); });

const over = (c, tenant, from, to = today, extra = {}) => c.rpc('dashboard_overview', { tenant, from, to, ...extra });

// ───────────── restaurante ─────────────
test('os números do restaurante batem com o livro-razão e com os pedidos', async () => {
  const ov = await over(ana, A, d13);
  const fs = await fin.rpc('finance_summary', { tenant: A, from: d13, to: today });
  assert.equal(Number(ov.totals.revenue_cents), Number(fs.gross_cents) - Number(fs.refunds_cents), 'faturamento = vendas − reembolsos do livro-razão');
  assert.equal(ov.totals.paid, fs.orders, 'pedidos pagos = pedidos com venda no livro-razão');
  const direct = Number(await d.driver.scalar(null, `select coalesce(sum(total_cents),0) from public.orders where tenant_id = $1 and local_date between $2 and $3 and status in ${SALE}`, [A, d13, today]));
  assert.equal(Number(ov.totals.revenue_cents), direct, 'faturamento = soma direta dos pedidos vendidos');
  assert.ok(ov.totals.revenue_cents > 0 && ov.totals.sales > 20, 'a demonstração tem histórico para o gráfico');
});

test('as partes somam o todo: dias, horas, funil e períodos', async () => {
  const ov = await over(ana, A, d13), t = ov.totals;
  assert.equal(ov.by_day.length, 14, 'um ponto por dia, também nos dias sem venda');
  assert.equal(ov.by_day[0].date, d13); assert.equal(ov.by_day[13].date, today);
  assert.equal(sum(ov.by_day, 'revenue_cents'), Number(t.revenue_cents));
  assert.equal(sum(ov.by_day, 'orders'), t.sales);
  assert.equal(ov.by_hour.length, 24);
  assert.equal(sum(ov.by_hour, 'orders'), t.sales);
  assert.equal(t.placed, t.paid + t.abandoned + t.unpaid_open, 'todo pedido feito foi pago, abandonado ou ainda espera pagamento');
  assert.equal(t.sales, t.paid - t.cancelled_after_payment, 'venda = pago e não cancelado');
  assert.equal(t.cancelled_after_payment, 3, 'um cancelamento de hoje e dois do histórico, todos reembolsados');
  assert.equal(t.unpaid_open, 1);
  assert.equal(sum(Object.entries(ov.by_modality).map(([, n]) => ({ n })), 'n'), t.sales);
  assert.equal(sum(Object.entries(ov.by_method).map(([, v]) => ({ n: v.orders })), 'n'), t.sales);
  assert.equal(sum(ov.coupons, 'discount_cents'), Number(t.discounts_cents), 'o desconto total é o dos cupons usados');
  assert.ok(ov.coupons.some(c => c.code === 'BEMVINDO10' && c.uses >= 3));
  // o período anterior tem o mesmo tamanho e termina na véspera: 14 dias = 7 dias + os 7 anteriores
  const w = await over(ana, A, d6);
  assert.equal(Number(t.revenue_cents), Number(w.totals.revenue_cents) + Number(w.previous.revenue_cents));
  assert.equal(t.sales, w.totals.sales + w.previous.sales);
  assert.ok(w.previous.sales > 0, 'a semana anterior tem vendas para comparar');
  assert.ok(w.customers.new > 0 && w.customers.new < w.customers.unique, 'na semana há clientes novos e clientes que já tinham comprado antes');
  assert.equal(ov.customers.new, ov.customers.unique, 'em 14 dias ninguém tem compra anterior ao período');
  // o dia de hoje sozinho: o anterior é ontem
  const hoje = await over(ana, A, today, today);
  assert.equal(hoje.by_day.length, 1);
  assert.equal(hoje.totals.sales, ov.by_day[13].orders);
});

test('operação: tempo de preparo, prazo e o que está aberto agora', async () => {
  const ov = await over(ana, A, d13);
  assert.ok(ov.operations.avg_prep_minutes >= 10 && ov.operations.avg_prep_minutes <= 30, `tempo de preparo ${ov.operations.avg_prep_minutes}`);
  assert.ok(ov.operations.with_promise > 0 && ov.operations.on_time <= ov.operations.with_promise);
  assert.deepEqual(ov.now.by_status, { pending_confirmation: 1, confirmed: 1, preparing: 2, ready: 2, out_for_delivery: 2 }, 'o quadro de agora é o dos pedidos abertos, não depende do período');
  const hoje = await over(ana, A, d13, d13);
  assert.deepEqual(hoje.now.by_status, ov.now.by_status);
});

test('período inválido é recusado', async () => {
  const bad = { from: today, to: d13 };
  assert.equal(await code(ana.rpc('dashboard_overview', { tenant: A, ...bad })), 'invalid_period');
  assert.equal(await code(over(ana, A, '2026-01-01', today)), 'invalid_period', 'mais de 92 dias');
  assert.equal(await code(ana.rpc('dashboard_overview', { tenant: A, from: null, to: today })), 'invalid_period');
  assert.equal(await code(boss.rpc('platform_overview', bad)), 'invalid_period');
  assert.equal(await code(boss.rpc('platform_overview', { from: '2026-01-01', to: today })), 'invalid_period');
});

// ───────────── quem pode ver ─────────────
test('só quem tem relatórios vê o dashboard do restaurante; os outros recebem «forbidden»', async () => {
  for (const [who, c] of [['dono', ana], ['gerente', erin], ['financeiro', fin]]) assert.equal(await code(over(c, A, d6)), null, `${who} deveria ver`);
  for (const [who, c] of [['atendente', dave], ['cozinha', kai], ['dono de outro restaurante', bob]]) assert.equal(await code(over(c, A, d6)), 'forbidden', `${who} não deveria ver`);
  assert.equal(await code(over(boss, A, d6)), 'forbidden', 'a administração não abre os números de um restaurante sem acesso de suporte');
  assert.ok(await code(over(anon, A, d6)), 'sem entrar, nem chega na função');
  assert.equal(await code(bob.rpc('dashboard_overview', { tenant: B, from: d6, to: today })), null, 'cada dono vê o seu');
});

test('só a administração vê a plataforma', async () => {
  assert.equal(await code(boss.rpc('platform_overview', { from: d6, to: today })), null);
  for (const [who, c] of [['dono', ana], ['dono de outro restaurante', bob], ['financeiro', fin], ['atendente', dave]]) assert.equal(await code(c.rpc('platform_overview', { from: d6, to: today })), 'forbidden', who);
  assert.ok(await code(anon.rpc('platform_overview', { from: d6, to: today })));
  const priv = async f => (await d.driver.sql(`select has_function_privilege('anon', '${f}', 'execute') as anon, has_function_privilege('authenticated', '${f}', 'execute') as auth, has_function_privilege('public', '${f}', 'execute') as pub`)).rows[0];
  for (const f of ['public.dashboard_overview(uuid,date,date,uuid)', 'public.platform_overview(date,date)']) assert.deepEqual(await priv(f), { anon: false, auth: true, pub: false }, f);
});

// ───────────── isolamento e privacidade ─────────────
test('o restaurante vê só o que é dele, e a plataforma é a soma dos dois', async () => {
  const a = await over(ana, A, d13), b = await over(bob, B, d13);
  const directB = Number(await d.driver.scalar(null, `select coalesce(sum(total_cents),0) from public.orders where tenant_id = $1 and status in ${SALE}`, [B]));
  assert.equal(Number(b.totals.revenue_cents), directB);
  assert.equal(b.totals.sales, 8);
  assert.ok(b.top_products.length && b.top_products.every(p => /Filé|Bife|Suco/.test(p.name)), 'nenhum produto da Ana aparece no Bob');
  assert.ok(a.top_products.every(p => !/Filé|Bife com/.test(p.name)));
  assert.deepEqual(b.coupons, []);
  const p = await boss.rpc('platform_overview', { from: d13, to: today });
  assert.equal(Number(p.totals.revenue_cents), Number(a.totals.revenue_cents) + Number(b.totals.revenue_cents));
  assert.equal(p.totals.sales, a.totals.sales + b.totals.sales);
  assert.equal(p.totals.paid, a.totals.paid + b.totals.paid);
  assert.equal(p.tenants.by_status.active, 2); assert.equal(p.tenants.with_sales, 2);
  assert.deepEqual(p.top_tenants.map(t => t.slug), ['marmitaria-da-ana', 'sabor-do-bob'], 'ordenado por valor vendido');
  assert.equal(Number(p.top_tenants[0].revenue_cents), Number(a.totals.revenue_cents));
  assert.equal(p.by_day.length, 14);
  assert.equal(sum(p.by_day, 'revenue_cents'), Number(p.totals.revenue_cents));
  assert.equal(p.payments.approved, p.totals.paid, 'cada pedido pago tem um pagamento aprovado');
  assert.ok(p.payments.created >= p.payments.approved);
  assert.equal(p.tenants.new, 2, 'os dois restaurantes foram cadastrados hoje, no horário deles');
  assert.deepEqual(p.plans.map(x => [x.key, x.tenants]), [['pro', 2]]);
});

test('nenhum dado pessoal de cliente aparece nos dois dashboards', async () => {
  const people = (await d.driver.sql(`select name, phone, email from public.customers`)).rows;
  assert.ok(people.length > 15);
  const out = JSON.stringify([await over(ana, A, d13), await over(bob, B, d13), await boss.rpc('platform_overview', { from: d13, to: today })]);
  for (const c of people) for (const v of [c.name, c.phone, c.email]) if (v && v.length > 5) assert.ok(!out.includes(v), `apareceu «${v}»`);
  assert.ok(!/customer_snapshot|address|street|notes/i.test(out));
});

test('o histórico da demonstração não quebrou a conciliação do financeiro', async () => {
  for (const [c, t] of [[fin, A], [bob, B]]) assert.equal((await c.rpc('finance_reconciliation', { tenant: t })).ok, true);
});

// ───────────── a tela ─────────────
test('a tela: está no menu, pede a permissão certa e não depende de nada de fora', () => {
  const view = readFileSync(join(root, 'panel', 'js', 'views', 'dashboard.mjs'), 'utf8');
  const main = readFileSync(join(root, 'panel', 'js', 'main.mjs'), 'utf8');
  const css = readFileSync(join(root, 'panel', 'css', 'panel.css'), 'utf8');
  assert.match(main, /VIEW_IDS\s*=\s*\[[^\]]*'dashboard'/);
  assert.match(view, /when:\s*c\s*=>[^\n]*reports\.read[^\n]*isPlatform\(\)/, 'aparece para quem tem relatórios ou para a administração');
  assert.match(view, /rpcBranch\('dashboard_overview'/); assert.match(view, /rpc\('platform_overview'/);
  assert.ok(!/\bfetch\(|https?:\/\/|<script|innerHTML\s*=/.test(view), 'sem rede, sem recurso externo, sem HTML solto');
  for (const cls of ['.vchart', '.vc-col', '.vc-tip', '.dash-table', '.delta']) assert.ok(css.includes(cls), `falta o estilo ${cls}`);
  assert.match(view, /<details class="dash-table"/, 'cada gráfico principal tem a versão em tabela');
  assert.match(view, /aria-label="\$\{label\}"/, 'o gráfico tem descrição para leitor de tela');
  assert.match(view, /▲[\s\S]*▼/, 'variação com seta e sinal, não só com cor');
});

// ───────────── a página única (sem servidor) ─────────────
test('página única: um arquivo só, sem rede, com a foto dos números e sem dado pessoal', async () => {
  const { collectSnapshots, buildStandaloneHtml } = await import('../scripts/build-standalone.mjs');
  const { default: vm } = await import('node:vm');
  const snap = await collectSnapshots(d);
  assert.deepEqual(Object.keys(snap.rest).sort(), ['1', '30', '7']);
  assert.deepEqual(Object.keys(snap.plat).sort(), ['1', '30', '7']);
  const html = buildStandaloneHtml(snap, '01/01/2026, 10:00');
  const script = /<script>\n([\s\S]*)<\/script>/.exec(html)[1];
  assert.doesNotThrow(() => new vm.Script(script), 'o código embutido compila (nenhum nome repetido entre ui.mjs e a tela)');
  assert.ok(!/(src|href)=["']https?:|url\(\s*["']?https?:|@import|\bfetch\(|XMLHttpRequest|WebSocket|<script src|<link /i.test(html), 'nada de fora');
  assert.ok(html.startsWith('<!DOCTYPE html>') && html.includes('<meta name="claude:search"'));
  assert.ok(html.includes('dashboardView.mount(') && html.includes('const SNAP = '));
  assert.ok(html.includes(String(snap.rest[7].totals.revenue_cents)), 'a foto tem o faturamento da semana');
  const people = (await d.driver.sql(`select name, phone, email from public.customers`)).rows;
  for (const c of people) for (const v of [c.name, c.phone, c.email]) if (v && v.length > 5) assert.ok(!html.includes(v), `a página vazou «${v}»`);
});

// ───────────── financeiro, dia da semana, pedidos recentes, entregas, estoque ─────────────
test('financeiro, dia da semana e pedidos recentes batem com os pedidos e o livro-razão', async () => {
  const ov = await over(ana, A, d13, today, { branch: demo.branchA }), t = ov.totals;
  const refunded = Number(await d.driver.scalar(null, `select coalesce(sum(total_cents),0) from public.orders where tenant_id = $1 and local_date between $2 and $3 and status = 'cancelled' and paid_at is not null`, [A, d13, today]));
  assert.ok(refunded > 0, 'a demonstração tem pedidos pagos e cancelados');
  assert.equal(Number(t.refunded_cents), refunded);
  const fs = await fin.rpc('finance_summary', { tenant: A, from: d13, to: today });
  assert.equal(Number(t.refunded_cents), Number(fs.refunds_cents), 'reembolsado = reembolsos do livro-razão');
  assert.ok(Number(t.delivery_fees_cents) > 0 && Number(t.delivery_fees_cents) < Number(t.revenue_cents), 'a taxa de entrega está dentro do faturamento');
  assert.deepEqual(ov.by_weekday.map(x => x.dow), [0, 1, 2, 3, 4, 5, 6]);
  assert.equal(sum(ov.by_weekday, 'orders'), t.sales);
  assert.equal(sum(ov.by_weekday, 'revenue_cents'), Number(t.revenue_cents));
  assert.equal(sum(ov.by_weekday, 'days'), 14, 'cada dia do período cai em exatamente um dia da semana');
  assert.equal(ov.recent.length, 10);
  assert.ok(ov.recent.every((o, i, a) => !i || `${a[i - 1].date} ${a[i - 1].time}` >= `${o.date} ${o.time}`), 'do mais novo para o mais antigo');
  assert.deepEqual(Object.keys(ov.recent[0]).sort(), ['channel', 'date', 'modality', 'number', 'status', 'time', 'total_cents'], 'só o número do pedido, nunca o cliente');
  const newest = await d.driver.scalar(null, `select display_number from public.orders where tenant_id = $1 order by created_at desc, id limit 1`, [A]);
  assert.equal(ov.recent[0].number, Number(newest));
});

test('entregas: total, situação, problemas e entregadores batem com as tabelas', async () => {
  const dv = (await over(ana, A, d13, today, { branch: demo.branchA })).deliveries;
  const rows = (await d.driver.sql(`select dv.status, count(*)::int n from public.deliveries dv join public.orders o on o.id = dv.order_id where dv.tenant_id = $1 and o.local_date between $2 and $3 group by 1`, [A, d13, today])).rows;
  assert.ok(dv.total >= 5);
  assert.equal(dv.total, sum(rows, 'n'));
  assert.deepEqual(dv.by_status, Object.fromEntries(rows.map(r => [r.status, r.n])));
  assert.equal(dv.delivered, dv.by_status.delivered);
  assert.ok(dv.on_time <= dv.with_promise && dv.with_promise <= dv.delivered);
  assert.ok(dv.avg_route_minutes >= 14 && dv.avg_route_minutes <= 28, `tempo em rota ${dv.avg_route_minutes}`);
  const open = Number(await d.driver.scalar(null, `select count(*) from public.delivery_incidents where tenant_id = $1 and resolved_at is null`, [A]));
  assert.ok(open >= 1);
  assert.equal(dv.incidents.open, open);
  assert.equal(sum(Object.entries(dv.incidents.by_type).map(([, n]) => ({ n })), 'n'), dv.incidents.total);
  assert.equal(sum(dv.by_driver, 'deliveries'), dv.total - dv.by_status.awaiting_driver, 'só a entrega que ainda espera entregador não aparece por entregador');
  assert.equal(sum(dv.by_driver, 'delivered'), dv.delivered);
  const fees = Number(await d.driver.scalar(null, `select coalesce(sum(dv.fee_cents),0) from public.deliveries dv join public.orders o on o.id = dv.order_id where dv.tenant_id = $1 and o.local_date between $2 and $3 and dv.status <> 'cancelled'`, [A, d13, today]));
  assert.equal(Number(dv.fees_cents), fees);
  const none = (await over(bob, B, d13, today, { branch: demo.branchB })).deliveries;
  assert.equal(none.total, 0, 'o outro restaurante só retira no balcão: nenhuma entrega, e nada do primeiro aparece');
});

test('estoque: só com a filial e a permissão; abaixo do mínimo e consumo conferem com o saldo', async () => {
  const ov = await over(ana, A, d13, today, { branch: demo.branchA }), st = ov.stock;
  assert.ok(st, 'o dono vê o estoque da filial');
  const items = (await d.driver.sql(`select i.name, coalesce(b.quantity, 0)::float8 q, i.min_quantity::float8 m from public.inventory_items i
                                      left join public.inventory_balances b on b.item_id = i.id and b.branch_id = $2 where i.tenant_id = $1 and i.archived_at is null and i.is_active`, [A, demo.branchA])).rows;
  const low = items.filter(r => r.q <= r.m);
  assert.equal(st.items, items.length);
  assert.equal(st.low, low.length);
  assert.deepEqual(st.list.map(x => x.name).sort(), low.map(r => r.name).sort());
  assert.ok(low.some(r => r.name === 'Carne bovina'), 'a demonstração tem um item abaixo do mínimo');
  const cons = (await d.driver.sql(`select i.name, sum(-m.quantity)::float8 q from public.inventory_movements m join public.inventory_items i on i.id = m.item_id
                                     where m.tenant_id = $1 and m.branch_id = $2 and m.kind = 'consumption' and (m.created_at at time zone 'America/Sao_Paulo')::date between $3 and $4
                                     group by i.id, i.name order by q desc, i.name limit 6`, [A, demo.branchA, d13, today])).rows;
  assert.ok(cons.length > 0);
  assert.deepEqual(st.consumed.map(x => [x.name, Number(x.quantity)]), cons.map(r => [r.name, r.q]), 'os mais consumidos, na mesma ordem');
  assert.equal((await over(ana, A, d13)).stock, null, 'sem a filial não há estoque para mostrar');
});

test('plataforma: lista de restaurantes, entregas, reembolsos e dia da semana somam com o resto', async () => {
  const p = await boss.rpc('platform_overview', { from: d13, to: today });
  const a = await over(ana, A, d13, today, { branch: demo.branchA }), b = await over(bob, B, d13, today, { branch: demo.branchB });
  assert.equal(p.tenants_list.length, Number(await d.driver.scalar(null, `select count(*) from public.tenants`)));
  assert.equal(sum(p.tenants_list, 'orders'), p.totals.sales);
  assert.equal(sum(p.tenants_list, 'revenue_cents'), Number(p.totals.revenue_cents));
  assert.deepEqual(Object.keys(p.tenants_list[0]).sort(), ['name', 'orders', 'plan', 'revenue_cents', 'since', 'slug', 'status', 'subscription'], 'só dados do restaurante, nenhum de cliente');
  assert.ok(p.tenants_list.some(x => x.slug === 'marmitaria-da-ana' && x.plan && x.subscription));
  assert.equal(Number(p.totals.refunded_cents), Number(a.totals.refunded_cents) + Number(b.totals.refunded_cents));
  assert.equal(p.totals.unpaid_open, a.totals.unpaid_open + b.totals.unpaid_open);
  assert.equal(p.deliveries.total, a.deliveries.total + b.deliveries.total);
  assert.equal(p.deliveries.delivered, a.deliveries.delivered + b.deliveries.delivered);
  assert.equal(sum(p.by_weekday, 'orders'), p.totals.sales);
  assert.equal(sum(p.by_weekday, 'days'), 14);
});
