// Painel do restaurante: dados de demonstração, o que cada papel enxerga (my_access), a camada de dados (api.mjs) e o servidor local.
// O painel roda no navegador com este mesmo banco; aqui o teste usa o mesmo código (seed.mjs, driver.mjs, api.mjs) no Node.
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { spawn, execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { bootDemo } from '../panel/dev/node-boot.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const panel = join(root, 'panel');
let d, api, demo, U, A, B, ana, erin, dave, kai, lia, tiago, fin, bob, rootAdmin;

const day = ms => new Date(ms).toISOString().slice(0, 10);
const period = { from: day(Date.now() - 7 * 864e5), to: day(Date.now() + 864e5) };
const code = async p => { try { await p; return null; } catch (e) { return e.code ?? e.message; } };
/** "Bloqueado" = o banco recusou (forbidden) ou a segurança por linha devolveu zero linhas. Nunca dados. */
const blocked = async p => { try { const r = await p; return Array.isArray(r) ? r.length === 0 : r == null; } catch (e) { return e.code === 'forbidden' || /not_allowed|forbidden|permission/i.test(e.message); } };
const walk = dir => readdirSync(dir).flatMap(f => { const p = join(dir, f); return statSync(p).isDirectory() ? walk(p) : [p]; });

before(async () => {
  d = await bootDemo();
  ({ api, demo } = d); U = demo.users; A = demo.tenantA; B = demo.tenantB;
  [ana, erin, dave, kai, lia, tiago, fin, bob, rootAdmin] = ['ana', 'erin', 'dave', 'kai', 'lia', 'tiago', 'fin', 'bob', 'root'].map(k => api.as(U[k]));
});
after(async () => { await d?.close(); });

// ───────────── demonstração ─────────────
test('demo: pedidos reais em todas as etapas (13 de hoje + 23 de histórico) e dois restaurantes vendendo', async () => {
  const orders = await ana.select('orders', { columns: 'display_number,status', order: [['display_number']] });
  assert.equal(orders.length, 13 + 23, '13 pedidos de hoje + 21 concluídos e 2 cancelados recuados no calendário (histórico do dashboard)');
  const st = new Set(orders.map(o => o.status));
  for (const s of ['pending_confirmation', 'confirmed', 'preparing', 'ready', 'out_for_delivery', 'completed', 'cancelled']) assert.ok(st.has(s), `falta pedido em ${s}`);
  assert.equal((await ana.select('products', { where: { status: 'active' } })).length >= 8, true);
  assert.equal((await ana.select('delivery_drivers')).length, 3);
  const bobs = await bob.select('orders', { columns: 'status' });
  assert.equal(bobs.length, 8, 'o outro restaurante tem 8 vendas concluídas e mais nada');
  assert.ok(bobs.every(o => o.status === 'completed'));
});

// ───────────── o que cada papel enxerga ─────────────
test('my_access: cada papel recebe só as permissões do seu trabalho', async () => {
  const get = async c => (await c.rpc('my_access'));
  const perms = a => new Set(a.tenants[0].permissions);

  const a = await get(ana);
  assert.equal(a.tenants.length, 1); assert.equal(a.tenants[0].slug, 'marmitaria-da-ana'); assert.equal(a.platform_admin, null);
  for (const p of ['orders.confirm', 'kitchen.update', 'finance.read', 'audit.read', 'billing.read', 'menu.write', 'inventory.write']) assert.ok(perms(a).has(p), `dono sem ${p}`);

  const k = await get(kai);
  assert.deepEqual([...perms(k)].sort(), ['kitchen.read', 'kitchen.update'], 'cozinha só mexe na cozinha');
  assert.equal(k.tenants[0].settings.accept_mode, 'manual', 'ajustes públicos vêm no my_access (a cozinha não lê tenant_settings)');
  assert.ok(Array.isArray(k.tenants[0].settings.modalities_enabled));

  assert.deepEqual([...perms(await get(lia))], ['deliveries.operate'], 'entregador só opera entregas');

  const dv = perms(await get(dave));
  for (const p of ['orders.create', 'orders.confirm', 'orders.cancel', 'customers.write']) assert.ok(dv.has(p));
  for (const p of ['finance.read', 'orders.cancel_late', 'menu.write', 'inventory.write', 'audit.read']) assert.ok(!dv.has(p), `atendente não deveria ter ${p}`);

  const f = perms(await get(fin));
  assert.ok(f.has('finance.manage') && f.has('payments.refund'));
  assert.ok(!f.has('orders.update') && !f.has('menu.write'));

  const r = await get(rootAdmin);
  assert.equal(r.platform_admin, 'admin'); assert.deepEqual(r.tenants, [], 'a administração da plataforma não é membro de nenhum restaurante');

  const b = await get(bob);
  assert.deepEqual(b.tenants.map(t => t.name), ['Sabor do Bob'], 'o outro dono só vê o próprio restaurante');
  assert.equal(a.tenants[0].branches.length, 1);
});

test('my_access exige login', async () => {
  assert.equal(await code(api.anon().rpc('my_access')), 'forbidden', 'sem login nem a função executa');
});

test('o banco recusa o que o menu esconde (o painel não é a trava)', async () => {
  // qualquer membro LÊ os ajustes operacionais (modalidades, pausa...), mas só quem tem settings.write muda
  assert.equal((await kai.select('tenant_settings')).length, 1);
  assert.equal(await code(kai.update('tenant_settings', { store_paused: true }, {})), 'forbidden', 'cozinha não pausa a loja');
  assert.equal(await code(dave.update('tenant_settings', { accept_mode: 'auto' }, {})), 'forbidden', 'atendente não troca o modo de aceite');
  assert.equal((await ana.select('tenant_settings'))[0].store_paused, false);
  assert.ok(await blocked(kai.select('financial_transactions')), 'cozinha não vê o financeiro');
  assert.equal(await code(dave.rpc('finance_summary', { tenant: A, branch: demo.branchA, ...period })), 'forbidden', 'atendente não abre o financeiro');
  assert.ok(await blocked(lia.select('orders')), 'entregador não lê a lista de pedidos');
  assert.ok(await blocked(lia.select('customers')), 'entregador não lê a lista de clientes');
  const o = demo.orders;
  assert.equal(await code(kai.rpc('transition_order', { tenant: A, order: o.pronto1.order_id, to: 'completed' })), 'forbidden', 'cozinha não conclui pedido');
  assert.equal(await code(dave.rpc('cancel_order', { tenant: A, order: o.preparo1.order_id, reason_code: 'other', reason_text: 'x', refund_policy: 'none' })), 'forbidden', 'atendente não cancela pedido em preparo');
  assert.equal((await ana.select('orders', { where: { id: o.preparo1.order_id } }))[0].status, 'preparing', 'e o pedido continua em preparo');
});

test('entregador enxerga só as próprias entregas', async () => {
  const l = JSON.stringify(await lia.rpc('my_deliveries', { tenant: A }));
  const t = JSON.stringify(await tiago.rpc('my_deliveries', { tenant: A }));
  assert.notEqual(l, t);
  assert.ok(l.includes('Juliana Reis') && !l.includes('André Barros'), 'Lia vê o pedido dela e não o do Tiago');
});

test('isolamento entre restaurantes e plataforma sem dados de clientes', async () => {
  assert.equal((await bob.select('orders', { where: { tenant_id: A } })).length, 0);
  assert.equal((await bob.select('customers', { where: { tenant_id: A } })).length, 0);
  assert.equal(await code(bob.rpc('kitchen_queue', { tenant: A, branch: demo.branchA })), 'forbidden');
  assert.equal(await code(bob.rpc('tenant_plan_usage', { tenant: A })), 'forbidden');
  assert.equal((await rootAdmin.select('orders')).length, 0, 'administração da plataforma não lê pedidos');
  assert.equal((await rootAdmin.select('customers')).length, 0, 'nem clientes');
  assert.ok(Object.keys(await rootAdmin.rpc('platform_health')).includes('queues'));
  assert.equal(await code(ana.rpc('platform_health')), 'forbidden', 'dono de restaurante não vê a plataforma');
});

// ───────────── leituras que as telas fazem ─────────────
test('todas as leituras das telas respondem para o dono', async () => {
  const t = { tenant: A }, tb = { tenant: A, branch: demo.branchA };
  const calls = [
    ['kitchen_queue', tb], ['kitchen_prep_stats', { ...tb, from: period.from, to: period.to }], ['order_alerts', tb],
    ['finance_summary', { ...tb, ...period }], ['sales_report', { ...tb, ...period }], ['finance_reconciliation', t],
    ['tenant_plan_usage', t], ['pending_messages', tb], ['list_message_templates', t], ['stock_overview', tb],
    ['my_notifications', t], ['my_deliveries', t],
  ];
  for (const [fn, args] of calls) assert.equal(await code(ana.rpc(fn, args)), null, `${fn} falhou`);
  for (const table of ['orders', 'order_items', 'customers', 'categories', 'products', 'coupons', 'inventory_items', 'delivery_zones', 'delivery_fees', 'business_hours', 'business_hour_exceptions',
                       'tenant_settings', 'whatsapp_connections', 'tenant_memberships', 'roles', 'audit_logs', 'cash_closings', 'message_logs'])
    assert.equal(await code(ana.select(table, { limit: 5 })), null, `select ${table} falhou`);
  const u = await ana.rpc('tenant_plan_usage', t);
  assert.equal(u.plan.key, 'pro'); assert.ok(u.limits.max_users.used >= 7);
});

test('inicio: alertas e a mensagem de cancelamento chegam à fila de envio manual', async () => {
  const msgs = await ana.rpc('pending_messages', { tenant: A, branch: demo.branchA });
  assert.ok(msgs.length >= 1);
  assert.ok(msgs.every(m => m.url.startsWith('https://wa.me/')), 'envio é por link do WhatsApp, o sistema não manda sozinho');
});

// ───────────── camada de dados (api.mjs) ─────────────
test('api: filtros, colunas liberadas e proteção contra nome de coluna malicioso', async () => {
  const mid = await ana.select('orders', { columns: 'display_number,status', where: { status: ['in', ['preparing', 'ready']] } });
  assert.equal(mid.length, 4);
  const drivers = await ana.select('delivery_drivers');
  assert.ok(drivers.length === 3 && Object.keys(drivers[0]).includes('name'));
  const wa = await ana.select('whatsapp_connections');
  assert.ok(wa.every(c => !('credentials_ref' in c) && !('secret' in c)), 'segredo do WhatsApp nunca sai do banco');
  await assert.rejects(ana.select('orders; drop table public.orders'), /identificador inválido/);
  await assert.rejects(ana.select('orders', { where: { 'status = 1 or 1': 'x' } }), /identificador inválido/);
  assert.equal((await ana.select('orders')).length, 13 + 23, 'nada foi apagado');
});

test('api: atualização que o banco não permite vira erro, e o dado alheio não muda', async () => {
  const [cat] = await ana.select('categories', { limit: 1 });
  assert.equal(await code(bob.update('categories', { name: 'invadida' }, { id: cat.id })), 'forbidden');
  assert.notEqual((await ana.select('categories', { where: { id: cat.id } }))[0].name, 'invadida');
  assert.equal(await code(ana.update('categories', { name: 'x' }, { id: '00000000-0000-0000-0000-000000000000' })), 'forbidden');
  const row = await ana.update('categories', { name: cat.name }, { id: cat.id });
  assert.equal(row.length, 1);
  assert.equal(await code(ana.update('orders', { status: 'completed' }, { id: demo.orders.aguardando.order_id })), 'forbidden', 'pedido só muda pelas funções de transição');
});

// ───────────── fluxos que o painel dispara ─────────────
test('fluxo: pedido da loja → confirmação → cozinha → entrega ao cliente → recebimento, cada papel no seu passo', async () => {
  const anon = api.anon();
  const menu = await anon.rpc('store_menu', { slug: 'marmitaria-da-ana', branch: demo.branchA });
  const prods = menu.categories.flatMap(c => c.products).filter(p => p.available && p.kind === 'simple');
  const r = await anon.rpc('create_order', { slug: 'marmitaria-da-ana', in: { modality: 'pickup', payment_method: 'pix', branch_id: demo.branchA, customer: { name: 'Cliente do Teste', phone: '41987650000' }, items: [{ product_id: prods[0].id, quantity: 2 }] } });
  const status = async () => (await ana.select('orders', { where: { id: r.order_id ?? r.id } }))[0].status;
  const id = r.order_id ?? r.id;
  assert.equal(await status(), 'pending_confirmation');
  assert.equal(await code(kai.rpc('transition_order', { tenant: A, order: id, to: 'confirmed' })), 'forbidden', 'a cozinha não confirma pedido');
  await dave.rpc('transition_order', { tenant: A, order: id, to: 'confirmed' });          // a atendente confirma (telefone ou WhatsApp)
  assert.equal(await status(), 'confirmed');
  await kai.rpc('transition_order', { tenant: A, order: id, to: 'preparing' });
  await kai.rpc('transition_order', { tenant: A, order: id, to: 'ready' });
  assert.equal(await status(), 'ready');
  assert.equal(await code(kai.rpc('transition_order', { tenant: A, order: id, to: 'completed' })), 'forbidden');
  await dave.rpc('transition_order', { tenant: A, order: id, to: 'completed' });
  assert.equal(await status(), 'completed');
  await dave.rpc('register_payment', { tenant: A, order: id });                          // a loja registra o que recebeu na retirada
  assert.equal((await ana.select('payments', { where: { order_id: id } }))[0].status, 'approved');
  const hist = await ana.select('order_status_history', { where: { order_id: id }, order: [['created_at']] });
  assert.deepEqual(hist.map(h => h.to_status).slice(-4), ['confirmed', 'preparing', 'ready', 'completed']);
});

test('fluxo: pedido de balcão aguarda confirmação; cancelar com recebimento registrado devolve o dinheiro', async () => {
  const [prod] = (await ana.select('products', { where: { status: 'active', kind: 'simple' }, limit: 1 }));
  const payload = { modality: 'pickup', payment_method: 'pix', branch_id: demo.branchA, customer: { name: 'Balcão', phone: '41988880000' }, items: [{ product_id: prod.id, quantity: 1 }] };
  const o1 = await dave.rpc('create_order_staff', { tenant: A, channel: 'counter', in: payload });
  const id1 = o1.order_id ?? o1.id;
  assert.equal((await ana.select('orders', { where: { id: id1 } }))[0].status, 'pending_confirmation', 'o balcão também passa pela confirmação da loja');
  assert.equal(await code(dave.rpc('cancel_order', { tenant: A, order: id1, reason_code: 'customer_request', refund_policy: 'none' })), null);
  assert.equal((await ana.select('orders', { where: { id: id1 } }))[0].status, 'cancelled');

  const o2 = await dave.rpc('create_order_staff', { tenant: A, channel: 'counter', in: payload });
  const id2 = o2.order_id ?? o2.id;
  await dave.rpc('transition_order', { tenant: A, order: id2, to: 'confirmed' });
  await dave.rpc('register_payment', { tenant: A, order: id2 });
  assert.equal((await ana.select('orders', { where: { id: id2 } }))[0].status, 'confirmed');
  await erin.rpc('cancel_order', { tenant: A, order: id2, reason_code: 'out_of_stock', reason_text: 'Acabou o insumo', refund_policy: 'full' });
  assert.equal((await ana.select('orders', { where: { id: id2 } }))[0].status, 'cancelled');
  const refunds = await ana.select('refunds');
  assert.ok(refunds.some(x => Number(x.amount_cents) === Number(o2.total_cents)), 'a devolução total foi registrada');
});

test('fluxo de entrega: atribuir, sair, problema, resolver e concluir', async () => {
  const dl = await ana.select('deliveries', { where: { status: 'awaiting_driver' } });
  assert.equal(dl.length, 1);
  const driver = (await ana.select('delivery_drivers', { where: { name: 'Lia Prado' } }))[0];
  assert.equal(await code(dave.rpc('assign_driver', { tenant: A, delivery: dl[0].id, driver: driver.id })), 'forbidden', 'atendente não escolhe entregador');
  await erin.rpc('assign_driver', { tenant: A, delivery: dl[0].id, driver: driver.id });
  await lia.rpc('delivery_depart', { tenant: A, delivery: dl[0].id });
  await lia.rpc('report_delivery_problem', { tenant: A, delivery: dl[0].id, type: 'customer_absent', description: 'Ninguém atendeu' });
  assert.equal((await ana.select('deliveries', { where: { id: dl[0].id } }))[0].status, 'problem');
  assert.equal(await code(lia.rpc('resolve_delivery_problem', { tenant: A, delivery: dl[0].id, resolution: 'retry', note: 'tentar de novo' })), 'forbidden', 'entregador não resolve o próprio problema');
  await erin.rpc('resolve_delivery_problem', { tenant: A, delivery: dl[0].id, resolution: 'retry', note: 'Cliente avisou' });
  await lia.rpc('delivery_complete', { tenant: A, delivery: dl[0].id });
  assert.equal((await ana.select('deliveries', { where: { id: dl[0].id } }))[0].status, 'delivered');
});

// ───────────── arquivos do painel ─────────────
test('painel: todo arquivo JS tem sintaxe válida e toda tela do menu existe', () => {
  const files = walk(join(panel, 'js')).concat(walk(join(panel, 'dev'))).filter(f => f.endsWith('.mjs'));
  assert.ok(files.length >= 20);
  for (const f of files) execFileSync(process.execPath, ['--check', f], { stdio: 'pipe' });
  const main = readFileSync(join(panel, 'js', 'main.mjs'), 'utf8');
  const ids = /VIEW_IDS\s*=\s*\[([^\]]+)\]/.exec(main)[1].match(/'([a-z]+)'/g).map(s => s.slice(1, -1));
  assert.ok(ids.length >= 14);
  for (const id of ids) {
    const src = readFileSync(join(panel, 'js', 'views', `${id}.mjs`), 'utf8');
    assert.match(src, new RegExp(`id:\\s*'${id}'`), `tela ${id} sem id correto`);
    assert.match(src, /async mount\(/);
    assert.match(src, /when\s*[:(]/);
  }
});

test('painel: ids que o JS procura existem no HTML', () => {
  const html = readFileSync(join(panel, 'index.html'), 'utf8');
  const main = readFileSync(join(panel, 'js', 'main.mjs'), 'utf8');
  const used = new Set([...main.matchAll(/\$\('([a-z-]+)'\)/g)].map(m => m[1]));
  assert.ok(used.size >= 10);
  for (const id of used) assert.ok(html.includes(`id="${id}"`) || main.includes(`id="${id}"`), `#${id} não existe nem no HTML nem criado pelo main.mjs`);
});

test('painel: nada sai do computador (sem chamada nem recurso externo)', () => {
  const html = readFileSync(join(panel, 'index.html'), 'utf8');
  assert.ok(!/(src|href)=["']https?:/i.test(html), 'index.html carrega algo de fora');
  const css = walk(join(panel, 'css')).map(f => readFileSync(f, 'utf8')).join('\n');
  assert.ok(!/url\(\s*["']?https?:/i.test(css) && !/@import\s+(url\()?["']?https?:/i.test(css), 'CSS carrega algo de fora');
  for (const f of walk(join(panel, 'js')).filter(f => !f.includes('dev'))) {
    const src = readFileSync(f, 'utf8');
    for (const m of src.matchAll(/\bfetch\(\s*([`'"])([^`'"]+)\1/g)) assert.ok(m[2].startsWith('/'), `${f}: fetch para ${m[2]}`);
    assert.ok(!/XMLHttpRequest|WebSocket|sendBeacon|EventSource/.test(src), `${f}: canal de rede inesperado`);
    // segredo no navegador: nenhum, com uma única exceção desenhada: o token da sessão (SESSION_KEY), que só vale 12 h, é revogável e o banco guarda só o hash dele
    assert.ok(!/localStorage\.setItem\((?!SESSION_KEY,)[^)]*(senha|password|token|secret)/i.test(src), `${f}: guarda segredo no navegador`);
  }
});

test('servidor local: só 127.0.0.1, serve o painel e o banco, e não sai da pasta', async () => {
  const port = 5197;
  const srv = spawn(process.execPath, [join(panel, 'server.mjs')], { env: { ...process.env, PORT: String(port) }, stdio: ['ignore', 'pipe', 'pipe'] });
  try {
    await new Promise((res, rej) => { const t = setTimeout(() => rej(new Error('servidor não subiu')), 15000); srv.stdout.on('data', b => { if (String(b).includes('painel em')) { clearTimeout(t); res(); } }); srv.on('exit', c => rej(new Error('servidor saiu ' + c))); });
    const base = `http://127.0.0.1:${port}`;
    const home = await fetch(base + '/'); assert.equal(home.status, 200); assert.match(await home.text(), /<title>MarmitaFlow/);
    const boot = await (await fetch(base + '/boot.json')).json();
    assert.equal(boot.migrations.length, readdirSync(join(root, 'db', 'migrations')).filter(f => f.endsWith('.sql')).length);
    assert.match(boot.version, /^[0-9a-f]{12}$/);
    assert.equal((await fetch(base + '/js/main.mjs')).status, 200);
    assert.equal((await fetch(base + '/vendor/pglite/index.js')).status, 200);
    for (const bad of ['/..%2f..%2fpackage.json', '/%2e%2e/package.json', '/vendor/pglite/..%2f..%2f..%2fpackage.json', '/js/nao-existe.mjs'])
      assert.ok([403, 404].includes((await fetch(base + bad)).status), `${bad} deveria ser recusado`);
    assert.ok(!(await (await fetch(base + '/..%2fpackage.json')).text()).includes('marmitaflow-db'));
  } finally { srv.kill(); }
});
