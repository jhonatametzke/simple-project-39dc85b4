// Auditoria, achados baixos (migração 0022 e panel/server.mjs): B1 preços, B2 telefone dos colegas, B3 btree_gist, B4 índices,
// B6 cabeçalhos de segurança, B7 limites em payments.net_cents. (B5, limite de tentativas de cupom, não é do banco: ver docs/AUDITORIA.md.)
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { readFileSync, readdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { newDb } from './helpers.mjs';
import { world, shop } from './fixtures.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
let db, w, x;

before(async () => {
  db = await newDb();
  w = await world(db, { hours: [0, 1440] });
  x = await shop(db, w);
});
after(() => db.close());

const fails = (p, re) => assert.rejects(p, e => { assert.match(e.message, new RegExp(re)); return true; });
const prices = (product, branch = null) => db.sql(
  `select id, price_cents, valid_from, valid_to, created_by from public.product_prices where product_id = $1 and branch_id is not distinct from $2 order by valid_from`, [product, branch]).then(r => r.rows);

test('B1 preços: período não se altera nem se apaga, o autor é o do servidor e o desvio deixa rastro', async () => {
  const p = x.other;
  await db.as(w.ana, `select public.set_product_price($1,$2,null,3100)`, [w.tA, p]);
  await db.as(w.ana, `select public.set_product_price($1,$2,null,3300)`, [w.tA, p]);
  const rows = await prices(p);
  const fechado = rows.find(r => r.valid_to), aberto = rows.at(-1);
  assert.ok(fechado && aberto.valid_to === null, 'há um período fechado e um vigente');
  assert.equal(aberto.created_by, w.ana, 'o autor é quem trocou o preço');

  for (const sql of [`update public.product_prices set price_cents = 1 where id = $1`, `update public.product_prices set valid_from = valid_from - interval '1 day' where id = $1`,
                     `update public.product_prices set created_by = null where id = $1`, `update public.product_prices set valid_to = null where id = $1`,
                     `update public.product_prices set valid_to = valid_to + interval '1 hour' where id = $1`, `delete from public.product_prices where id = $1`])
    await fails(db.sql(sql, [fechado.id]), 'price_history_locked');                          // período fechado: intocável
  for (const [sql, params] of [[`update public.product_prices set price_cents = 1 where id = $1`, [aberto.id]], [`update public.product_prices set created_by = $2 where id = $1`, [aberto.id, w.bob]],
                               [`update public.product_prices set product_id = $2 where id = $1`, [aberto.id, x.simple]], [`delete from public.product_prices where id = $1`, [aberto.id]]])
    await fails(db.sql(sql, params), 'price_history_locked');                                // o vigente só pode ser fechado

  // inserção direta (serviço/importação): o autor forjado é ignorado e o desvio fica no registro de auditoria
  const novo = (await db.sql(`insert into public.product_prices (tenant_id, product_id, branch_id, price_cents, valid_from, valid_to, created_by)
                              values ($1,$2,$3,777, now() - interval '10 years', now() - interval '9 years', $4) returning id, created_by`, [w.tA, p, w.brA, w.bob])).rows[0];
  assert.equal(novo.created_by, null, 'sem sessão de usuário, o autor fica vazio em vez de aceitar o que veio no comando');
  const trilha = (await db.sql(`select action, actor_type from public.audit_logs where entity_id = $1 and action = 'price_inserted_direct'`, [p])).rows;
  assert.deepEqual(trilha, [{ action: 'price_inserted_direct', actor_type: 'system' }]);
  // o caminho normal segue auditado uma vez só
  assert.equal(Number((await db.sql(`select count(*) from public.audit_logs where entity_id = $1 and action = 'price_changed'`, [p])).rows[0].count), rows.length, 'cada troca de preço tem um registro, e só um');
  // o único UPDATE permitido: fechar o vigente
  const fecha = await db.sql(`update public.product_prices set valid_to = now() + interval '1 hour' where id = $1`, [aberto.id]);
  assert.equal(fecha.affectedRows, 1);
  // a exclusão por sobreposição segue valendo depois da mudança de schema do btree_gist (B3)
  await fails(db.sql(`insert into public.product_prices (tenant_id, product_id, branch_id, price_cents, valid_from) values ($1,$2,null,900, now())`, [w.tA, p]), 'exclusion|conflicting');
});

test('B2 telefone: só a própria pessoa, dono e gerente (team.read) e a plataforma veem o telefone de um colega', async () => {
  await db.sql(`update public.users set phone = '4191000' || right(id::text, 4) where id = any($1)`, [[w.ana, w.erin, w.dave, w.kai, w.lia, w.fin, w.bob]]);
  const fone = id => db.scalar(null, `select phone from public.users where id = $1`, [id]);
  const visto = async uid => Object.fromEntries((await db.as(uid, `select id, name, phone from public.users_visible`)).rows.map(r => [r.id, r.phone]));
  const equipeA = [w.ana, w.erin, w.dave, w.kai, w.lia, w.fin];

  // a tabela em si não entrega a coluna a ninguém logado
  for (const uid of [w.kai, w.ana]) {
    await fails(db.as(uid, `select phone from public.users`), 'permission denied');
    await fails(db.as(uid, `select * from public.users`), 'permission denied');
    assert.ok((await db.as(uid, `select id, name from public.users`)).rows.length >= 6, 'nome continua visível para quem divide o restaurante');
  }
  // cozinha, atendente, financeiro, entregador: só o próprio
  for (const uid of [w.kai, w.dave, w.fin, w.lia]) {
    const v = await visto(uid);
    assert.ok(equipeA.every(id => id in v), 'a equipe aparece (nome)');
    assert.equal(v[uid], await fone(uid), 'o próprio telefone aparece');
    assert.deepEqual(equipeA.filter(id => id !== uid && v[id] !== null), [], `${uid} não pode ver o telefone dos colegas`);
  }
  // dono e gerente veem os da equipe
  for (const uid of [w.ana, w.erin]) {
    const v = await visto(uid);
    for (const id of equipeA) assert.equal(v[id], await fone(id));
  }
  // outro restaurante: nem a linha, nem o telefone
  const vb = await visto(w.bob);
  assert.deepEqual(equipeA.filter(id => id in vb), []);
  assert.equal(vb[w.bob], await fone(w.bob));
  assert.equal((await db.as(w.bob, `select count(*)::int n from public.users where id = any($1)`, [equipeA])).rows[0].n, 0);
  // a administração da plataforma segue vendo (ela já via a linha inteira)
  const vr = await visto(w.root);
  assert.equal(vr[w.kai], await fone(w.kai));
  // cada um ainda edita o próprio telefone, e só o próprio
  await db.as(w.kai, `update public.users set phone = '41912345678' where id = $1`, [w.kai]);
  assert.equal(await fone(w.kai), '41912345678');
  assert.equal((await db.as(w.kai, `update public.users set phone = '41900000000' where id = $1`, [w.dave])).affectedRows, 0);
  // anônimo não lê nada
  await fails(db.anon(`select id from public.users_visible`), 'permission denied');
  await fails(db.anon(`select id from public.users`), 'permission denied');
});

test('B3 btree_gist: a extensão e as funções dela saem do schema público e as restrições de exclusão seguem de pé', async () => {
  const onde = (await db.sql(`select n.nspname from pg_extension e join pg_namespace n on n.oid = e.extnamespace where e.extname = 'btree_gist'`)).rows[0].nspname;
  assert.equal(onde, 'extensions');
  const naPublica = (await db.sql(`select count(*)::int n from pg_proc p join pg_depend d on d.objid = p.oid and d.deptype = 'e' join pg_extension e on e.oid = d.refobjid
                                    where p.pronamespace = 'public'::regnamespace and e.extname = 'btree_gist'`)).rows[0].n;
  assert.equal(naPublica, 0, 'nenhuma função da extensão no schema exposto pela API');
  // as funções do produto seguem todas em public (a mudança mexeu só na extensão)
  assert.ok((await db.sql(`select count(*)::int n from pg_proc where pronamespace = 'public'::regnamespace`)).rows[0].n >= 80);
  // as três restrições de exclusão (preço, horário, taxa de entrega) continuam registradas
  const excl = (await db.sql(`select count(*)::int n from pg_constraint where contype = 'x' and connamespace = 'public'::regnamespace`)).rows[0].n;
  assert.equal(excl, 3);
});

// ───────────── B4 ─────────────
// Chaves estrangeiras que ficaram SEM índice de propósito. Toda chave nova sem índice precisa entrar aqui com um motivo, ou ganhar o índice.
const SEM_INDICE = {
  'quem fez (usuário): o usuário nunca é apagado (restrict) e ninguém lista «tudo que a pessoa fez»': [
    'cash_closings|closed_by', 'coupons|created_by', 'data_subject_requests|handled_by', 'delivery_incidents|reported_by', 'delivery_incidents|resolved_by',
    'financial_transactions|created_by', 'inventory_movements|user_id', 'kitchen_events|user_id', 'message_logs|sent_by', 'order_notes|author_id',
    'orders|attended_by', 'refunds|requested_by', 'support_access_grants|granted_by', 'support_access_grants|admin_user_id', 'tenant_memberships|invited_by',
    'delivery_drivers|user_id'],
  'unidade (branch): poucas por restaurante e arquivadas em vez de apagadas': [
    'business_hour_exceptions|tenant_id,branch_id', 'business_hours|tenant_id,branch_id', 'delivery_zones|tenant_id,branch_id', 'inventory_balances|tenant_id,branch_id',
    'inventory_movements|tenant_id,branch_id', 'message_logs|tenant_id,branch_id', 'notifications|tenant_id,branch_id', 'order_sequences|tenant_id,branch_id',
    'product_availability|tenant_id,branch_id', 'product_prices|tenant_id,branch_id', 'tenant_memberships|tenant_id,branch_id', 'whatsapp_connections|tenant_id,branch_id'],
  'restaurante (tenant_id sozinho): o restaurante não é apagado (restrict) e toda consulta já filtra por ele nos índices compostos': [
    'business_hour_exceptions|tenant_id', 'delivery_fees|tenant_id', 'notification_reads|tenant_id', 'order_sequences|tenant_id',
    'roles|tenant_id', 'system_events|tenant_id'],
  'tabela de referência pequena (planos, permissões, papéis, administradores)': [
    'notifications|required_permission', 'role_permissions|permission_key', 'subscriptions|plan_id', 'tenant_memberships|role_id', 'audit_logs|support_grant_id'],
  'já coberta por outro índice': [
    'notification_reads|tenant_id,notification_id',          // a chave primária começa por notification_id
    'deliveries|tenant_id,order_id,modality'],               // deliveries_tenant_id_order_id_fk começa pelas duas primeiras colunas
  'consulta rara (por zona, opção ou cupom) em tabela pequena ou de leitura esporádica': [
    'customer_addresses|tenant_id,delivery_zone_id', 'delivery_fees|tenant_id,zone_id', 'order_cancellations|tenant_id,refund_id', 'order_item_options|tenant_id,option_id',
    'orders|tenant_id,coupon_id'],
};

test('B4 índices: toda chave estrangeira sem índice é uma decisão registrada (e as de consulta frequente têm índice)', async () => {
  const sem = (await db.sql(`
    select c.conrelid::regclass::text as t, (select string_agg(a.attname, ',' order by k.ord) from unnest(c.conkey) with ordinality k(attnum, ord)
                                              join pg_attribute a on a.attrelid = c.conrelid and a.attnum = k.attnum) as cols
      from pg_constraint c
     where c.contype = 'f' and c.connamespace = 'public'::regnamespace
       and not exists (select 1 from pg_index i where i.indrelid = c.conrelid and i.indpred is null and (i.indkey::int2[])[0:array_length(c.conkey, 1) - 1] = c.conkey)`)).rows
    .map(r => `${r.t.replace('public.', '')}|${r.cols}`).sort();
  const decididas = Object.values(SEM_INDICE).flat().sort();
  assert.deepEqual(sem.filter(k => !decididas.includes(k)), [], 'chave estrangeira nova sem índice: crie o índice ou registre o motivo em SEM_INDICE');
  assert.deepEqual(decididas.filter(k => !sem.includes(k)), [], 'SEM_INDICE lista chave que já tem índice (ou não existe mais): tire da lista');

  // as de consulta frequente, que a auditoria citou, existem e o planejador as usa
  const quentes = ['coupon_redemptions|tenant_id,order_id', 'coupon_redemptions|tenant_id,customer_id', 'financial_transactions|tenant_id,order_id', 'financial_transactions|tenant_id,payment_id',
                   'message_logs|tenant_id,customer_id', 'deliveries|tenant_id,order_id', 'deliveries|tenant_id,driver_id', 'payments|tenant_id,order_id', 'customer_consents|tenant_id,customer_id'];
  for (const k of quentes) assert.ok(!sem.includes(k), `${k} deveria ter índice`);
  await db.sql(`set enable_seqscan = off`);
  try {
    const plano = (await db.sql(`explain select 1 from public.financial_transactions where tenant_id = $1 and order_id = $2`, [w.tA, w.tA])).rows.map(r => r['QUERY PLAN']).join('\n');
    assert.match(plano, /financial_transactions_tenant_id_order_id_fk/);
  } finally { await db.sql(`reset enable_seqscan`); }
});

test('B7 pagamentos: o valor líquido fica entre zero e o valor cobrado (o recebimento é registrado pela loja)', async () => {
  const o = (await db.anon(`select public.create_order('marmitas-ana', $1::jsonb) as r`, [JSON.stringify({
    modality: 'pickup', customer: { name: 'Cliente Baixos', phone: '41970001111' }, items: [{ product_id: x.simple, quantity: 1 }], payment_method: 'pix' })])).rows[0].r;
  await db.as(w.ana, `select public.transition_order($1,$2,'confirmed')`, [w.tA, o.order_id]);
  await db.as(w.ana, `select public.register_payment($1,$2)`, [w.tA, o.order_id]);
  const pay = (await db.sql(`select id, amount_cents, net_cents from public.payments where reference = $1`, [o.payment.reference])).rows[0];
  assert.ok(Number(pay.net_cents) >= 0 && Number(pay.net_cents) <= Number(pay.amount_cents), 'o fluxo normal respeita o limite');
  await fails(db.sql(`update public.payments set net_cents = -1 where id = $1`, [pay.id]), 'payments_net_cents_range');
  await fails(db.sql(`update public.payments set net_cents = amount_cents + 1 where id = $1`, [pay.id]), 'payments_net_cents_range');
  assert.equal((await db.sql(`update public.payments set net_cents = amount_cents where id = $1`, [pay.id])).affectedRows, 1);
});

test('B6 cabeçalhos: o servidor local manda CSP sem script embutido, nosniff e sem referrer, em toda resposta', async () => {
  const port = 5198;
  const srv = spawn(process.execPath, [join(root, 'panel', 'server.mjs')], { env: { ...process.env, PORT: String(port) }, stdio: ['ignore', 'pipe', 'pipe'] });
  try {
    await new Promise((res, rej) => { const t = setTimeout(() => rej(new Error('servidor não subiu')), 15000); srv.stdout.on('data', b => { if (String(b).includes('painel em')) { clearTimeout(t); res(); } }); srv.on('exit', () => rej(new Error('servidor caiu'))); });
    const base = `http://127.0.0.1:${port}`;
    for (const [path, status] of [['/', 200], ['/boot.json', 200], ['/js/main.mjs', 200], ['/vendor/pglite/index.js', 200], ['/js/nao-existe.mjs', 404], ['/..%2f..%2fpackage.json', 403]]) {
      const r = await fetch(base + path);
      assert.equal(r.status, status, path);
      assert.equal(r.headers.get('x-content-type-options'), 'nosniff', `${path}: nosniff`);
      assert.equal(r.headers.get('referrer-policy'), 'no-referrer', `${path}: referrer`);
      assert.ok(r.headers.get('content-security-policy'), `${path}: CSP`);
      await r.arrayBuffer();
    }
    const csp = Object.fromEntries((await fetch(base + '/')).headers.get('content-security-policy').split(';').map(s => s.trim().split(/\s+/)).map(([k, ...v]) => [k, v]));
    assert.deepEqual(csp['script-src'], ["'self'", "'wasm-unsafe-eval'"], 'script: só a própria origem; nada de inline nem eval');
    assert.deepEqual(csp['object-src'], ["'none'"]); assert.deepEqual(csp['frame-ancestors'], ["'none'"]); assert.deepEqual(csp['base-uri'], ["'none'"]);
    assert.deepEqual(csp['connect-src'], ["'self'"], 'a demonstração não chama serviço externo');
    assert.ok(!csp['default-src'].includes("'unsafe-inline'") && !csp['default-src'].includes('*'));
  } finally { srv.kill(); }

  // a política só presta se a página obedece a ela: nada de script embutido, manipulador inline nem eval no código do painel
  const index = readFileSync(join(root, 'panel', 'index.html'), 'utf8');
  assert.ok(!/<script(?![^>]*\ssrc=)[^>]*>/i.test(index), 'index.html sem <script> embutido');
  assert.ok(!/\son[a-z]+\s*=\s*["']/i.test(index), 'index.html sem manipulador inline');
  const dir = join(root, 'panel', 'js');
  const arquivos = readdirSync(dir, { recursive: true }).filter(f => String(f).endsWith('.mjs'));
  assert.ok(arquivos.length > 20);
  for (const f of arquivos) {
    const src = readFileSync(join(dir, String(f)), 'utf8');
    assert.ok(!/\bon(click|change|input|submit|load|error)\s*=\s*["'\\]/.test(src), `${f}: manipulador inline em HTML gerado (a CSP bloquearia)`);
    assert.ok(!/\beval\s*\(|new Function\s*\(/.test(src), `${f}: eval/new Function`);
  }
});
