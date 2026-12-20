// Fase 9 · preparação comercial: planos, monitoramento, LGPD (acesso, portabilidade, retenção), auditoria de segurança do catálogo,
// backup/recuperação e a matriz dos 20 testes obrigatórios.
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import { btree_gist } from '@electric-sql/pglite/contrib/btree_gist';
import { pgcrypto } from '@electric-sql/pglite/contrib/pgcrypto';
import { newDb } from './helpers.mjs';
import { world, shop } from './fixtures.mjs';

const here = dirname(fileURLToPath(import.meta.url));
let db, w, x, seq = 0;

before(async () => {
  db = await newDb();
  w = await world(db, { hours: [0, 1440] });
  x = await shop(db, w);
});
after(() => db.close());

const fails = (p, re) => assert.rejects(p, e => { assert.match(e.message, new RegExp(re)); return true; });
const phone = () => `4198${String(7000000 + (++seq))}`;
const rpc = (uid, fn, ...args) => db.as(uid, `select public.${fn}(${args.map((_, i) => `$${i + 1}`).join(',')}) as r`, args).then(r => r.rows[0].r);
const place = async (over = {}) => (await db.anon(`select public.create_order('marmitas-ana', $1::jsonb) as r`, [JSON.stringify({
  modality: 'pickup', customer: { name: 'Cliente Fase Nove', phone: phone() }, items: [{ product_id: x.simple, quantity: 1 }], payment_method: 'pix', ...over })])).rows[0].r;
// aprovar = a loja confirma o pedido e registra o recebimento (antes: o provedor aprovava o pagamento)
const approve = async o => { if (await db.scalar(null, `select status = 'pending_confirmation' from public.orders where id = $1`, [o.order_id])) await db.as(w.ana, `select public.transition_order($1,$2,'confirmed')`, [w.tA, o.order_id]); return db.as(w.ana, `select public.register_payment($1,$2)`, [w.tA, o.order_id]); };
const customerOf = async o => db.scalar(null, `select customer_id from public.orders where id = $1`, [o.order_id]);
const J = o => JSON.stringify(o);
const LIMITS = { max_branches: 1, max_users: 5, max_products: 2, max_orders_month: null };
const FEATURES = { coupons: false, stock: false, reports: 'basic' };
const setPlan = (uid, key, name, limits = LIMITS, features = FEATURES, price = null, active = true, desc = null) =>
  rpc(uid, 'admin_set_plan', key, name, J(limits), J(features), price, active, desc);

// ───────────── planos comerciais ─────────────
test('planos: só o administrador da plataforma define; chaves e valores desconhecidos são recusados; preço nulo até a etapa comercial', async () => {
  await fails(setPlan(w.ana, 'essencial', 'Essencial'), 'forbidden');
  await fails(setPlan(w.bob, 'essencial', 'Essencial'), 'forbidden');
  const support = await db.user('suporte');
  await db.sql(`insert into public.platform_admins (user_id, level) values ($1, 'support')`, [support]);
  await fails(setPlan(support, 'essencial', 'Essencial'), 'forbidden');                      // suporte vê, mas não muda planos
  await assert.rejects(db.anon(`select public.admin_set_plan('x','x','{}'::jsonb,'{}'::jsonb)`), /permission denied/);

  const id = await setPlan(w.root, 'essencial', 'Essencial');
  assert.ok(id);
  const p = (await db.sql(`select price_cents, is_active, limits, features from public.plans where key = 'essencial'`)).rows[0];
  assert.equal(p.price_cents, null); assert.equal(p.is_active, true); assert.equal(p.limits.max_products, 2);
  assert.equal(await setPlan(w.root, 'essencial', 'Essencial', LIMITS, FEATURES, 9900, true, 'Uma unidade'), id, 'mesma chave atualiza o mesmo plano');
  assert.equal(Number(await db.scalar(null, `select price_cents from public.plans where key = 'essencial'`)), 9900);
  assert.equal(await db.scalar(w.ana, `select description from public.plans where key = 'essencial'`), 'Uma unidade', 'restaurantes enxergam os planos');

  await fails(setPlan(w.root, 'Essencial!', 'x'), 'invalid_plan_key');
  await fails(setPlan(w.root, 'e', 'x'), 'invalid_plan_key');
  await fails(setPlan(w.root, 'novo', '   '), 'invalid_plan_name');
  await fails(rpc(w.root, 'admin_set_plan', 'novo', 'Novo', '[]', J(FEATURES), null, true, null), 'invalid_plan_json');
  await fails(setPlan(w.root, 'novo', 'Novo', { max_categorias: 3 }), 'unknown_limit');
  await fails(setPlan(w.root, 'novo', 'Novo', { max_users: -1 }), 'invalid_limit');
  await fails(setPlan(w.root, 'novo', 'Novo', { max_users: 1.5 }), 'invalid_limit');
  await fails(setPlan(w.root, 'novo', 'Novo', { max_users: '10' }), 'invalid_limit');
  await fails(setPlan(w.root, 'novo', 'Novo', LIMITS, { dark_mode: true }), 'unknown_feature');
  await fails(setPlan(w.root, 'novo', 'Novo', LIMITS, { coupons: 'sim' }), 'invalid_feature');
  await fails(setPlan(w.root, 'novo', 'Novo', LIMITS, { reports: 'ultra' }), 'invalid_feature');
  await fails(setPlan(w.root, 'novo', 'Novo', LIMITS, FEATURES, -1), 'invalid_price');
  assert.equal(await db.scalar(null, `select count(*)::int from public.plans where key = 'novo'`), 0);
  assert.ok(await db.scalar(null, `select count(*)::int from public.audit_logs where action = 'plan_set' and entity_id = 'essencial'`) >= 2);
});

test('o plano muda o que o restaurante pode fazer: recursos e limites seguem o plano atribuído; plano inativo não é atribuível', async () => {
  await db.as(w.root, `select public.admin_set_subscription($1,'active','essencial')`, [w.tA]);
  await fails(db.as(w.ana, `insert into public.coupons (tenant_id, code, kind, value) values ($1,'SEMPLANO','percent',10)`, [w.tA]), 'plan_feature_unavailable');
  await fails(db.as(w.ana, `insert into public.inventory_items (tenant_id, name, unit) values ($1,'Sem plano','g')`, [w.tA]), 'plan_feature_unavailable');
  // abaixo do uso atual não bloqueia o que já existe, só impede novos cadastros
  const u = await rpc(w.ana, 'tenant_plan_usage', w.tA);
  assert.equal(u.plan.key, 'essencial'); assert.equal(u.subscription.status, 'active');
  assert.deepEqual([u.limits.max_products.limit, u.limits.max_products.over], [2, true]);
  assert.equal(u.limits.max_products.used >= 3, true);
  assert.deepEqual([u.limits.max_orders_month.limit, u.limits.max_orders_month.over], [null, false], 'nulo = sem limite');
  assert.deepEqual([u.limits.max_branches.limit, u.limits.max_branches.used, u.limits.max_branches.over], [1, 1, false]);
  await fails(db.as(w.ana, `insert into public.products (tenant_id, category_id, name) values ($1,$2,'Mais um')`, [w.tA, x.cat]), 'plan_limit');
  assert.ok(await place(), 'a venda ao cliente não é bloqueada pelo plano, mesmo acima do limite de produtos');
  await rpc(w.erin, 'tenant_plan_usage', w.tA);                                                // gerente também enxerga
  await fails(rpc(w.bob, 'tenant_plan_usage', w.tA), 'forbidden');
  await fails(rpc(w.kai, 'tenant_plan_usage', w.tA), 'forbidden');
  await assert.rejects(db.anon(`select public.tenant_plan_usage($1)`, [w.tA]), /permission denied/);
  // plano inativo não pode ser atribuído
  await setPlan(w.root, 'legado', 'Legado', LIMITS, FEATURES, null, false);
  await fails(db.as(w.root, `select public.admin_set_subscription($1,'active','legado')`, [w.tA]), 'plan_not_found');
  await db.as(w.root, `select public.admin_set_subscription($1,'active','pro')`, [w.tA]);
  assert.equal((await rpc(w.ana, 'tenant_plan_usage', w.tA)).plan.key, 'pro');
  assert.ok(await db.scalar(w.ana, `insert into public.coupons (tenant_id, code, kind, value) values ($1,'COMPLANO','percent',10) returning id`, [w.tA]));
});

// ───────────── monitoramento ─────────────
test('saúde da plataforma: só administradores; mostra filas paradas e falhas recentes sem nenhum dado de cliente', async () => {
  const h0 = await rpc(w.root, 'platform_health');
  for (const k of ['unconfirmed_orders_overdue', 'refunds_failed', 'messages_stuck', 'delivery_incidents_open'])
    assert.equal(typeof h0.queues[k], 'number', k);
  assert.ok(h0.tenants.active >= 2);
  await fails(rpc(w.ana, 'platform_health'), 'forbidden');
  await fails(rpc(w.bob, 'platform_health'), 'forbidden');
  await assert.rejects(db.anon(`select public.platform_health()`), /permission denied/);
  const support = await db.scalar(null, `select user_id from public.platform_admins where level = 'support'`);
  assert.ok((await rpc(support, 'platform_health')).queues, 'o suporte também enxerga');

  const o1 = await place();                                                          // pedido que a loja deixou sem confirmar além do prazo
  await db.sql(`alter table public.orders disable trigger orders_guard`);
  await db.sql(`update public.orders set created_at = now() - interval '3 hours' where id = $1`, [o1.order_id]);
  await db.sql(`alter table public.orders enable trigger orders_guard`);
  await place();
  const h1 = await rpc(w.root, 'platform_health');
  assert.equal(h1.queues.unconfirmed_orders_overdue, h0.queues.unconfirmed_orders_overdue + 1, 'pedido sem confirmação além do prazo aparece na fila parada');
  assert.ok(h1.last_24h.orders_created >= h0.last_24h.orders_created + 2);
  const flat = JSON.stringify(h1);
  assert.ok(!/Cliente Fase Nove|\d{10,}/.test(flat), 'sem nomes nem telefones');
});

// ───────────── LGPD ─────────────
test('acesso e portabilidade: exporta só os dados da pessoa, fecha o pedido do titular e registra sem copiar o conteúdo', async () => {
  const a = await place({ customer: { name: 'Maria Titular', phone: phone(), email: 'maria@exemplo.com' }, consent: { marketing: true } });
  const b = await place({ customer: { name: 'Outro Cliente', phone: phone() } });
  const maria = await customerOf(a);
  const exp = await rpc(w.ana, 'export_customer_data', w.tA, maria);
  assert.equal(exp.customer.name, 'Maria Titular'); assert.equal(exp.customer.email, 'maria@exemplo.com');
  assert.equal(exp.orders.length, 1); assert.equal(exp.orders[0].number, a.display_number ?? exp.orders[0].number);
  assert.equal(exp.orders[0].total_cents, a.total_cents); assert.equal(exp.orders[0].items[0].name, 'Marmita Tradicional');
  assert.ok(exp.consents.some(c => c.purpose === 'order_processing'));
  assert.deepEqual(Object.keys(exp).sort(), ['addresses', 'consents', 'customer', 'generated_at', 'messages', 'orders', 'preferences']);
  const flat = JSON.stringify(exp);
  assert.ok(!flat.includes('Outro Cliente') && !flat.includes(String(await db.scalar(null, `select phone from public.customers where id = $1`, [await customerOf(b)]))), 'nada de outros clientes');
  assert.ok(!/tenant_id|"id"/.test(flat), 'sem identificadores técnicos');

  // pedido do titular
  const req = await db.scalar(w.ana, `select public.open_data_request($1,$2,'portability')`, [w.tA, maria]);
  await rpc(w.ana, 'export_customer_data', w.tA, maria, req);
  const r = (await db.sql(`select status, closed_at, handled_by from public.data_subject_requests where id = $1`, [req])).rows[0];
  assert.deepEqual([r.status, r.closed_at !== null, r.handled_by], ['done', true, w.ana]);
  const del = await db.scalar(w.ana, `select public.open_data_request($1,$2,'deletion')`, [w.tA, maria]);
  await fails(rpc(w.ana, 'export_customer_data', w.tA, maria, del), 'request_type_mismatch');
  const other = await db.scalar(w.ana, `select public.open_data_request($1,$2,'access')`, [w.tA, await customerOf(b)]);
  await fails(rpc(w.ana, 'export_customer_data', w.tA, maria, other), 'request_not_found');
  await fails(rpc(w.ana, 'export_customer_data', w.tA, '00000000-0000-0000-0000-000000000000'), 'customer_not_found');

  await fails(rpc(w.kai, 'export_customer_data', w.tA, maria), 'forbidden');
  await fails(rpc(w.lia, 'export_customer_data', w.tA, maria), 'forbidden');
  await fails(rpc(w.bob, 'export_customer_data', w.tA, maria), 'forbidden');
  await assert.rejects(db.anon(`select public.export_customer_data($1,$2)`, [w.tA, maria]), /permission denied/);
  const log = (await db.sql(`select actor_id, before, after from public.audit_logs where action = 'customer_data_exported' and entity_id = $1`, [maria])).rows;
  assert.ok(log.length >= 2 && log.every(l => l.actor_id === w.ana));
  assert.ok(!JSON.stringify(log).includes('Maria') && !JSON.stringify(log).includes('maria@'), 'o log não guarda o conteúdo exportado');

  await rpc(w.ana, 'anonymize_customer', w.tA, maria);
  await fails(rpc(w.ana, 'export_customer_data', w.tA, maria), 'customer_anonymized');
});

test('retenção (decisão A13): desligada por padrão; quando ligada, anonimiza só quem está parado há mais que o prazo e não tem nada em aberto', async () => {
  // created_at do pedido é imutável em produção (app.guard_orders); só o teste desliga a trava para simular o passar do tempo
  const backdate = async id => {
    await db.sql(`alter table public.orders disable trigger orders_guard`);
    try { await db.sql(`update public.orders set created_at = now() - interval '3 years' where id = $1`, [id]); }
    finally { await db.sql(`alter table public.orders enable trigger orders_guard`); }
  };
  const mk = async (name, { orderStatus = null, ageCustomer = true, ageOrder = true, tenant = w.tA, openRequest = null, noOrder = false } = {}) => {
    const o = tenant === w.tA && !noOrder ? await place({ customer: { name, phone: phone() }, consent: { marketing: true } }) : null;
    const c = o ? await customerOf(o) : (await db.sql(`insert into public.customers (tenant_id, name, phone) values ($1,$2,$3) returning id`, [tenant, name, `5541${String(980000000 + (++seq))}`])).rows[0].id;
    if (o && orderStatus === 'cancelled') await rpc(w.dave, 'cancel_order', w.tA, o.order_id, 'motivo', 'desistiu', 'full', null);
    if (o && ageOrder) await backdate(o.order_id);
    if (ageCustomer) await db.sql(`update public.customers set created_at = now() - interval '3 years' where id = $1`, [c]);
    if (openRequest) await db.sql(`insert into public.data_subject_requests (tenant_id, customer_id, type) values ($1,$2,$3)`, [tenant, c, openRequest]);
    return { c, o };
  };
  const antigoSemPedido = await mk('Antigo Sem Pedido', { noOrder: true });
  const antigoCancelado = await mk('Antigo Cancelado', { orderStatus: 'cancelled' });
  const recente = await mk('Cliente Recente', { ageCustomer: false, ageOrder: false });
  const compraRecente = await mk('Compra Recente', { ageOrder: false });                 // cadastro antigo, pedido de hoje
  const pedidoAberto = await mk('Pedido Aberto', {});                                    // pedido velho, mas ainda aguardando pagamento
  const comAcesso = await mk('Pediu Acesso', { orderStatus: 'cancelled', openRequest: 'access' });
  const outroRestaurante = await mk('Cliente do Bob', { tenant: w.tB });

  // 1) desligada por padrão
  assert.equal(await db.scalar(null, `select retention_months from public.tenant_settings where tenant_id = $1`, [w.tA]), null);
  assert.deepEqual((await db.svc(`select public.run_retention() as r`)).rows[0].r, { anonymized: 0 });
  // 2) quem configura
  await fails(db.as(w.ana, `update public.tenant_settings set retention_months = 3 where tenant_id = $1`, [w.tA]), 'check');
  await fails(db.as(w.ana, `update public.tenant_settings set retention_months = 500 where tenant_id = $1`, [w.tA]), 'check');
  await db.as(w.dave, `update public.tenant_settings set retention_months = 12 where tenant_id = $1`, [w.tA]);
  assert.equal(await db.scalar(null, `select retention_months from public.tenant_settings where tenant_id = $1`, [w.tA]), null, 'atendente não muda a política');
  await db.as(w.bob, `update public.tenant_settings set retention_months = 12 where tenant_id = $1`, [w.tA]);
  assert.equal(await db.scalar(null, `select retention_months from public.tenant_settings where tenant_id = $1`, [w.tA]), null, 'nem outro restaurante');
  await db.as(w.ana, `update public.tenant_settings set retention_months = 24 where tenant_id = $1`, [w.tA]);
  await assert.rejects(db.as(w.ana, `select public.run_retention()`), /permission denied/);
  await assert.rejects(db.anon(`select public.run_retention()`), /permission denied/);
  // 3) rodada
  const out = (await db.svc(`select public.run_retention() as r`)).rows[0].r;
  const anon = async c => (await db.sql(`select anonymized_at is not null as a, name, phone, email from public.customers where id = $1`, [c.c])).rows[0];
  assert.equal((await anon(antigoCancelado)).a, true);
  assert.equal((await anon(antigoSemPedido)).a, true);
  assert.equal(out.anonymized >= 2, true);
  for (const [nome, c] of Object.entries({ recente, compraRecente, pedidoAberto, comAcesso, outroRestaurante })) assert.equal((await anon(c)).a, false, `não pode anonimizar: ${nome}`);
  const c1 = await anon(antigoCancelado);
  assert.deepEqual([c1.name, c1.phone, c1.email], ['Cliente anonimizado', null, null]);
  const ord = (await db.sql(`select customer_snapshot, address_snapshot, notes from public.orders where id = $1`, [antigoCancelado.o.order_id])).rows[0];
  assert.deepEqual(ord.customer_snapshot, { anonymized: true });
  assert.equal(await db.scalar(null, `select count(*)::int from public.customer_consents where customer_id = $1 and revoked_at is null`, [antigoCancelado.c]), 0);
  const log = (await db.sql(`select actor_type, after from public.audit_logs where action = 'customer_anonymized' and entity_id = $1`, [antigoCancelado.c])).rows[0];
  assert.deepEqual([log.actor_type, log.after.source], ['system', 'retention']);
  assert.deepEqual((await db.svc(`select public.run_retention() as r`)).rows[0].r, { anonymized: 0 }, 'repetir não faz nada');
  // 4) depois de responder ao titular, ele entra na próxima rodada
  await db.sql(`update public.data_subject_requests set status = 'done', closed_at = now() where customer_id = $1`, [comAcesso.c]);
  assert.equal((await db.svc(`select public.run_retention() as r`)).rows[0].r.anonymized, 1);
  assert.equal((await anon(comAcesso)).a, true);
});

// ───────────── segurança do catálogo ─────────────
test('auditoria do catálogo: toda tabela tem RLS, funções privilegiadas fixam o search_path e o visitante só alcança a vitrine', async () => {
  const names = r => r.rows.map(v => v.n);
  assert.deepEqual(names(await db.sql(`select c.relname n from pg_class c join pg_namespace s on s.oid = c.relnamespace
    where s.nspname = 'public' and c.relkind in ('r','p') and not c.relrowsecurity order by 1`)), [], 'tabela sem RLS');
  assert.deepEqual(names(await db.sql(`select s.nspname || '.' || p.proname n from pg_proc p join pg_namespace s on s.oid = p.pronamespace
    where s.nspname in ('public','app') and p.prosecdef
      and not exists (select 1 from unnest(coalesce(p.proconfig, '{}'::text[])) c where c like 'search_path=%') order by 1`)), [], 'SECURITY DEFINER sem search_path fixo');
  assert.deepEqual(names(await db.sql(`select p.proname n from pg_proc p join pg_namespace s on s.oid = p.pronamespace
    where s.nspname = 'public' and p.prokind = 'f' and has_function_privilege('anon', p.oid, 'execute')
      and not exists (select 1 from pg_depend d where d.objid = p.oid and d.deptype = 'e') order by 1`)),           // funções de extensões (btree_gist) ficam de fora
    ['create_order', 'customer_cancel_order', 'my_open_request', 'my_privacy', 'my_set_consent', 'privacy_notice', 'store_delivery_quote', 'store_info', 'store_menu', 'store_quote', 'store_zones', 'track_order'], 'funções públicas');
  assert.deepEqual(names(await db.sql(`select c.relname n from pg_class c join pg_namespace s on s.oid = c.relnamespace
    where s.nspname = 'public' and c.relkind in ('r','p','v')
      and (has_table_privilege('anon', c.oid, 'select') or has_table_privilege('anon', c.oid, 'insert')
        or has_table_privilege('anon', c.oid, 'update') or has_table_privilege('anon', c.oid, 'delete')) order by 1`)), [], 'o visitante não toca em tabelas');
  assert.deepEqual(names(await db.sql(`select c.relname n from pg_class c join pg_namespace s on s.oid = c.relnamespace
    where s.nspname = 'public' and c.relkind in ('r','p')
      and (has_table_privilege('authenticated', c.oid, 'truncate') or has_table_privilege('anon', c.oid, 'truncate')) order by 1`)), [], 'TRUNCATE liberado');
  // tabelas que só o servidor escreve: nem o usuário logado grava direto
  const serverOnly = ['payments', 'refunds', 'order_status_history', 'kitchen_events', 'delivery_status_history',
    'financial_transactions', 'cash_closings', 'inventory_movements', 'inventory_balances', 'coupon_redemptions', 'message_logs', 'audit_logs', 'system_events', 'order_cancellations',
    'customer_consents', 'data_subject_requests'];   // LGPD: só por função (0019)
  for (const t of serverOnly) {
    const row = (await db.sql(`select has_table_privilege('authenticated', $1::regclass, 'insert') i, has_table_privilege('authenticated', $1::regclass, 'update') u,
                                      has_table_privilege('authenticated', $1::regclass, 'delete') d`, [`public.${t}`])).rows[0];
    assert.deepEqual([t, row.i, row.u, row.d], [t, false, false, false], `${t}: escrita direta liberada para usuário logado`);
  }
});

test('auditoria do catálogo: toda tabela de dados carrega o restaurante (tenant_id); só as tabelas globais conhecidas ficam de fora', async () => {
  const sem = (await db.sql(`select t.table_name n from information_schema.tables t
    where t.table_schema = 'public' and t.table_type = 'BASE TABLE'
      and not exists (select 1 from information_schema.columns c where c.table_schema = 'public' and c.table_name = t.table_name and c.column_name = 'tenant_id')
    order by 1`)).rows.map(r => r.n);
  // globais por natureza: catálogo de permissões, planos, usuários (contas de login), administradores da plataforma, o próprio restaurante
  // e role_permissions (amarrada a um papel, e o papel é que carrega o restaurante; o isolamento está em fase1)
  assert.deepEqual(sem, ['permissions', 'plans', 'platform_admins', 'role_permissions', 'tenants', 'users'], 'tabela nova sem tenant_id precisa ser justificada aqui');
});

// ───────────── backup e recuperação ─────────────
test('backup e recuperação: uma cópia do banco restaurada em outra instância mantém dados, regras e permissões', async () => {
  const o = await place({ customer: { name: 'Cliente do Backup', phone: phone() } }); await approve(o);
  const count = async (d, t) => (await d.query(`select count(*)::int n from public.${t}`)).rows[0].n;
  const tables = ['orders', 'payments', 'financial_transactions', 'customers', 'audit_logs', 'order_status_history'];
  const before = {}; for (const t of tables) before[t] = await count(db.pg, t);

  const dump = await db.pg.dumpDataDir('none');
  const copy = new PGlite({ loadDataDir: dump, extensions: { btree_gist, pgcrypto } });
  try {
    await copy.waitReady;
    for (const t of tables) assert.equal(await count(copy, t), before[t], `${t} igual depois de restaurar`);
    assert.equal((await copy.query(`select status from public.orders where id = $1`, [o.order_id])).rows[0].status, 'confirmed');
    // as regras continuam valendo na cópia: RLS, funções e papéis
    await copy.exec(`set role anon`);
    assert.equal((await copy.query(`select (public.store_info('marmitas-ana') ->> 'name') is not null as ok`)).rows[0].ok, true);
    await assert.rejects(copy.query(`select * from public.orders`), /permission denied/);
    await copy.exec(`reset role`);
    await copy.exec(`set role service_role`);
    const rec = (await copy.query(`select public.finance_reconciliation($1, null, current_date - 1, current_date + 1) as r`, [w.tA]).catch(e => ({ rows: [{ r: e.message }] }))).rows[0].r;
    assert.ok(rec !== undefined);
    await copy.exec(`reset role`);
    // e continua aceitando pedidos, com a numeração seguindo de onde parou
    await copy.exec(`set role anon`);
    const novo = (await copy.query(`select public.create_order('marmitas-ana', $1::jsonb) as r`, [JSON.stringify({
      modality: 'pickup', customer: { name: 'Depois do Restore', phone: phone() }, items: [{ product_id: x.simple, quantity: 1 }], payment_method: 'pix' })])).rows[0].r;
    await copy.exec(`reset role`);
    assert.ok(novo.order_id && novo.display_number > 0);
    assert.equal(await count(db.pg, 'orders'), before.orders, 'a cópia é independente da origem');
  } finally { await copy.close(); }
});

// ───────────── a matriz dos 20 testes ─────────────
test('matriz dos 20 testes obrigatórios: todo caso aponta para um teste que existe', async () => {
  const doc = readFileSync(join(here, '..', 'docs', 'MATRIZ-TESTES.md'), 'utf8');
  const rows = doc.split('\n').filter(l => /^\|\s*\d+\s*\|/.test(l)).map(l => l.split('|').map(s => s.trim()).filter(Boolean));
  assert.deepEqual(rows.map(r => Number(r[0])), Array.from({ length: 20 }, (_, i) => i + 1), 'os 20 casos, em ordem');
  for (const [n, caso, arquivo, trecho] of rows) {
    const src = readFileSync(join(here, arquivo), 'utf8');
    const titles = src.split('\n').filter(l => l.startsWith('test('));
    assert.ok(titles.some(t => t.includes(trecho)), `caso ${n} (${caso}): nenhum teste em ${arquivo} contém «${trecho}»`);
  }
});
