// Fase 5 · entregas próprias (máquina D1 a D9, invariantes I3, I4, I5, I13 e o acesso restrito do entregador)
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { newDb } from './helpers.mjs';
import { world, shop } from './fixtures.mjs';

let db, w, x, drv, zeNoUser, inativo, seq = 0;
const code = re => new RegExp(re);
const ADDR = { street: 'Rua das Flores', number: '45', district: 'Centro', city: 'Curitiba', state: 'PR', complement: 'ap 3' };

before(async () => {
  db = await newDb();
  w = await world(db, { hours: [0, 1440] });
  x = await shop(db, w);
  drv = await db.scalar(w.erin, `insert into public.delivery_drivers (tenant_id, name, phone, user_id) values ($1,'Lia Motoboy','(41) 99888-7766',$2) returning id`, [w.tA, w.lia]);
  zeNoUser = await db.scalar(w.erin, `insert into public.delivery_drivers (tenant_id, name) values ($1,'Zé Sem Acesso') returning id`, [w.tA]);
  inativo = await db.scalar(w.erin, `insert into public.delivery_drivers (tenant_id, name, is_active) values ($1,'Antigo Entregador', false) returning id`, [w.tA]);
});
after(() => db.close());

const fails = (p, re, detail) => assert.rejects(p, e => { assert.match(e.message, new RegExp(re)); if (detail) assert.match(e.detail ?? '', new RegExp(detail)); return true; });
const phone = () => `4197${String(3000000 + (++seq))}`;
const place = async (over = {}) => (await db.anon(`select public.create_order('marmitas-ana', $1::jsonb) as r`, [JSON.stringify({
  modality: 'delivery', address: ADDR, customer: { name: 'Cliente Entrega', phone: phone() }, items: [{ product_id: x.simple, quantity: 2 }], payment_method: 'pix', ...over })])).rows[0].r;
// aprovar = a loja confirma o pedido e registra o recebimento (antes: o provedor aprovava o pagamento)
const approve = async o => { if (await db.scalar(null, `select status = 'pending_confirmation' from public.orders where id = $1`, [o.order_id])) await db.as(w.ana, `select public.transition_order($1,$2,'confirmed')`, [w.tA, o.order_id]); return db.as(w.ana, `select public.register_payment($1,$2)`, [w.tA, o.order_id]); };
const move = (uid, o, to) => db.as(uid, `select public.transition_order($1,$2,$3)`, [w.tA, o.order_id, to]);
const statusOf = o => db.scalar(null, `select status from public.orders where id = $1`, [o.order_id]);
const dOf = async o => (await db.scalar(null, `select id from public.deliveries where order_id = $1`, [o.order_id])) ?? null;
const dRow = async id => (await db.sql(`select * from public.deliveries where id = $1`, [id])).rows[0];
async function ready(over) {                          // pedido de delivery até «Pronto» → entrega nasce (D1)
  const o = await place(over); await approve(o); await move(w.kai, o, 'preparing'); await move(w.kai, o, 'ready');
  return { ...o, did: await dOf(o) };
}
const rpc = (uid, fn, ...args) => db.as(uid, `select public.${fn}(${args.map((_, i) => `$${i + 1}`).join(',')}) as r`, args).then(r => r.rows[0].r);
const assign = (uid, d, driver = drv) => rpc(uid, 'assign_driver', w.tA, d.did, driver);
const depart = (uid, d) => rpc(uid, 'delivery_depart', w.tA, d.did);
const finish = (uid, d) => rpc(uid, 'delivery_complete', w.tA, d.did);
const problem = (uid, d, type = 'customer_absent', desc = 'ninguém atendeu a campainha') => rpc(uid, 'report_delivery_problem', w.tA, d.did, type, desc);
const resolve = (uid, d, res, note = 'resolvido pela gerência', policy = 'none', partial = null) => rpc(uid, 'resolve_delivery_problem', w.tA, d.did, res, note, policy, partial);
const hist = async d => (await db.sql(`select from_status f, to_status t from public.delivery_status_history where delivery_id = $1 order by created_at, id`, [d])).rows.map(h => `${h.f}>${h.t}`);

test('D1: a entrega só nasce quando o pedido de delivery fica Pronto; retirada nunca tem entrega', async () => {
  const o = await place(); await approve(o);                                      // confirmado
  assert.equal(await dOf(o), null);
  await move(w.kai, o, 'preparing');
  assert.equal(await dOf(o), null);
  await move(w.kai, o, 'ready');
  const id = await dOf(o);
  assert.ok(id);
  const d = await dRow(id);
  assert.equal(d.status, 'awaiting_driver'); assert.equal(d.driver_id, null);
  assert.equal(Number(d.fee_cents), 600);
  assert.equal(d.address_snapshot.street, 'Rua das Flores'); assert.equal(d.address_snapshot.zone, 'Centro');
  assert.deepEqual(await hist(id), ['null>awaiting_driver']);
  const p = await place({ modality: 'pickup', address: undefined }); await approve(p); await move(w.kai, p, 'preparing'); await move(w.kai, p, 'ready');
  assert.equal(await dOf(p), null, 'retirada não gera entrega');
});

test('fluxo completo (D2, D4, D5): atribuir, sair, entregar; o pedido acompanha (T6, T7)', async () => {
  const d = await ready();
  await fails(assign(w.dave, d), 'forbidden');                                   // atendente não atribui (nota 4)
  await fails(assign(w.kai, d), 'forbidden');
  await fails(assign(w.bob, d), 'forbidden');
  await fails(assign(w.erin, d, '00000000-0000-0000-0000-000000000000'), 'driver_not_found');
  await fails(depart(w.lia, d), 'forbidden');                                    // ainda não é dela
  const a = await assign(w.erin, d);
  assert.equal(a.status, 'driver_assigned'); assert.equal(a.driver_id, drv);
  assert.equal(await statusOf(d), 'ready', 'atribuir não muda o pedido');
  await fails(finish(w.lia, d), 'invalid_delivery_transition');                  // não entrega sem sair
  await depart(w.lia, d);
  assert.equal(await statusOf(d), 'out_for_delivery');
  assert.ok((await dRow(d.did)).left_at);
  await fails(assign(w.erin, d, zeNoUser), 'invalid_delivery_transition');       // não troca de entregador em rota
  await finish(w.lia, d);
  assert.equal(await statusOf(d), 'completed');
  const row = await dRow(d.did);
  assert.equal(row.status, 'delivered'); assert.ok(row.delivered_at && row.assigned_at && row.left_at);
  assert.deepEqual(await hist(d.did), ['null>awaiting_driver', 'awaiting_driver>driver_assigned', 'driver_assigned>out_for_delivery', 'out_for_delivery>delivered']);
  const orderHist = (await db.sql(`select to_status from public.order_status_history where order_id = $1 order by created_at, id`, [d.order_id])).rows.map(r => r.to_status);
  assert.deepEqual(orderHist, ['pending_confirmation', 'confirmed', 'preparing', 'ready', 'out_for_delivery', 'completed']);
  await fails(finish(w.lia, d), 'invalid_delivery_transition');                  // não entrega duas vezes
  assert.equal((await db.sql(`select driver_id from public.delivery_status_history where delivery_id = $1 and to_status = 'delivered'`, [d.did])).rows[0].driver_id, drv);
});

test('atendente e gerente também operam saída e entrega (D4 e D5 dizem «entregador ou atendente»)', async () => {
  const d = await ready(); await assign(w.erin, d, zeNoUser);                    // entregador sem acesso próprio
  await depart(w.dave, d);
  await finish(w.erin, d);
  assert.equal(await statusOf(d), 'completed');
  const e = await ready(); await assign(w.erin, e);
  await fails(depart(w.kai, e), 'forbidden');                                     // cozinha não
  await fails(depart(w.fin, e), 'forbidden');                                     // financeiro não
});

test('entregador só enxerga e opera as próprias entregas, sem valores (nota 6)', async () => {
  const minha = await ready(); await assign(w.erin, minha, drv);
  const dele = await ready(); await assign(w.erin, dele, zeNoUser);
  const livre = await ready();
  const lista = await rpc(w.lia, 'my_deliveries', w.tA);
  const ids = lista.map(i => i.delivery_id);
  assert.ok(ids.includes(minha.did)); assert.ok(!ids.includes(dele.did)); assert.ok(!ids.includes(livre.did));
  const m = lista.find(i => i.delivery_id === minha.did);
  assert.equal(m.address.street, 'Rua das Flores'); assert.match(m.customer_phone, /^55419/); assert.equal(m.customer_name, 'Cliente Entrega');
  assert.equal(m.items[0].name, 'Marmita Tradicional');
  const text = JSON.stringify(lista).replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g, '');   // sem os ids: um uuid pode conter «fee» por acaso
  for (const k of ['total', 'subtotal', 'price', 'fee', 'payment', 'email', 'discount']) assert.ok(!text.toLowerCase().includes(k), `a tela do entregador mostra ${k}`);
  await fails(depart(w.lia, dele), 'forbidden');
  await fails(problem(w.lia, dele), 'forbidden');
  await fails(assign(w.lia, livre), 'forbidden');
  await fails(resolve(w.lia, minha, 'retry'), 'forbidden');
  await fails(rpc(w.lia, 'unassign_driver', w.tA, minha.did), 'forbidden');
  for (const t of ['orders', 'order_items', 'payments', 'customers', 'deliveries', 'delivery_status_history', 'delivery_incidents', 'delivery_drivers']) {
    assert.equal(await db.scalar(w.lia, `select count(*)::int from public.${t}`), 0, `o entregador leu ${t} direto`);
  }
  await fails(rpc(w.kai, 'my_deliveries', w.tA), 'forbidden');
  await fails(rpc(w.bob, 'my_deliveries', w.tA), 'forbidden');
  assert.deepEqual(await rpc(w.erin, 'my_deliveries', w.tA), [], 'quem não é entregador recebe lista vazia');
});

test('D3: remover entregador antes de sair devolve a entrega para a fila', async () => {
  const d = await ready(); await assign(w.erin, d);
  await fails(rpc(w.dave, 'unassign_driver', w.tA, d.did), 'forbidden');
  const r = await rpc(w.erin, 'unassign_driver', w.tA, d.did);
  assert.equal(r.status, 'awaiting_driver');
  const row = await dRow(d.did);
  assert.equal(row.driver_id, null); assert.equal(row.assigned_at, null);
  await assign(w.erin, d, zeNoUser);
  assert.equal((await dRow(d.did)).driver_id, zeNoUser);
  await depart(w.erin, d);
  await fails(rpc(w.erin, 'unassign_driver', w.tA, d.did), 'invalid_delivery_transition');   // já saiu
});

test('I5: entregador inativo ou arquivado não recebe entrega, nem por atalho', async () => {
  const d = await ready();
  await fails(assign(w.erin, d, inativo), 'driver_inactive');
  await fails(db.sql(`update public.deliveries set driver_id = $2 where id = $1`, [d.did, inativo]), 'driver_inactive');
  await db.as(w.erin, `update public.delivery_drivers set archived_at = now() where id = $1`, [zeNoUser]);
  assert.equal(await db.scalar(null, `select is_active from public.delivery_drivers where id = $1`, [zeNoUser]), false, 'arquivar desativa');
  await fails(assign(w.erin, d, zeNoUser), 'driver_inactive');
  await db.as(w.erin, `update public.delivery_drivers set archived_at = null, is_active = true where id = $1`, [zeNoUser]);
  await assign(w.erin, d, zeNoUser);
});

test('I13, I3, I4 no banco: sem entregador não está em andamento; só delivery tem entrega; um pedido, uma entrega', async () => {
  const d = await ready();
  for (const st of ['driver_assigned', 'out_for_delivery', 'delivered']) {
    await fails(db.sql(`update public.deliveries set status = $2 where id = $1`, [d.did, st]), 'check');
  }
  const p = await place({ modality: 'pickup', address: undefined }); await approve(p);
  await fails(db.sql(`insert into public.deliveries (tenant_id, order_id, branch_id, address_snapshot, fee_cents) values ($1,$2,$3,'{}'::jsonb,0)`, [w.tA, p.order_id, w.brA]), 'foreign key');
  await fails(db.sql(`insert into public.deliveries (tenant_id, order_id, branch_id, address_snapshot, fee_cents) values ($1,$2,$3,'{}'::jsonb,0)`, [w.tA, d.order_id, w.brA]), 'unique|duplicate');
  await fails(db.sql(`update public.deliveries set modality = 'pickup' where id = $1`, [d.did]), 'check');
});

test('entrega é protegida: status só por função, identidade imutável, sem exclusão, histórico só de inclusão', async () => {
  const d = await ready(); await assign(w.erin, d); await problem(w.lia, d);                  // gera histórico e ocorrência para os testes de exclusão
  await fails(db.as(w.erin, `update public.deliveries set status = 'delivered' where id = $1`, [d.did]), 'permission denied');
  await fails(db.svc(`update public.deliveries set status = 'cancelled' where id = $1`, [d.did]), 'delivery_change_via_function_only');
  await fails(db.svc(`update public.deliveries set driver_id = $2 where id = $1`, [d.did, zeNoUser]), 'delivery_change_via_function_only');   // troca de entregador só pela função
  await fails(db.svc(`update public.deliveries set order_id = gen_random_uuid() where id = $1`, [d.did]), 'delivery_identity_immutable');
  await fails(db.svc(`delete from public.deliveries where id = $1`, [d.did]), 'delivery_delete_forbidden');
  await fails(db.sql(`update public.delivery_status_history set note = 'x'`), 'append_only');
  await fails(db.sql(`delete from public.delivery_status_history`), 'append_only');
  await fails(db.sql(`delete from public.delivery_incidents`), 'block|delete|immutable|forbidden|append');
});

test('problema na entrega (D6, D7): registro obrigatório, gerente decide, entregador tenta de novo', async () => {
  const d = await ready(); await assign(w.erin, d); await depart(w.lia, d);
  await fails(problem(w.lia, d, 'tipo-invalido', 'descrição ok'), 'check');
  await fails(problem(w.lia, d, 'customer_absent', 'ab'), 'check');
  const pr = await problem(w.lia, d);
  assert.equal(pr.status, 'problem');
  const row = await dRow(d.did);
  assert.equal(row.problem_from, 'out_for_delivery'); assert.ok(row.problem_at);
  assert.equal(await statusOf(d), 'out_for_delivery', 'o pedido continua em rota enquanto há problema');
  const mine = (await rpc(w.lia, 'my_deliveries', w.tA)).find(i => i.delivery_id === d.did);
  assert.equal(mine.problem.type, 'customer_absent');
  await fails(problem(w.lia, d), 'invalid_delivery_transition');               // já está em problema
  await fails(resolve(w.dave, d, 'retry'), 'forbidden');                         // atendente não resolve
  await fails(resolve(w.erin, d, 'nada'), 'invalid_resolution');
  const ok = await resolve(w.erin, d, 'retry', 'cliente voltou para casa');
  assert.equal(ok.status, 'out_for_delivery');
  const after = await dRow(d.did);
  assert.equal(after.problem_from, null); assert.equal(after.problem_at, null);
  assert.equal((await db.sql(`select resolution, resolved_by from public.delivery_incidents where delivery_id = $1`, [d.did])).rows[0].resolution, 'retry');
  await fails(resolve(w.erin, d, 'retry'), 'no_open_problem');
  await finish(w.lia, d);
  assert.equal(await statusOf(d), 'completed');
  assert.deepEqual(await hist(d.did), ['null>awaiting_driver', 'awaiting_driver>driver_assigned', 'driver_assigned>out_for_delivery', 'out_for_delivery>problem', 'problem>out_for_delivery', 'out_for_delivery>delivered']);
});

test('D8: reatribuir depois do problema devolve o pedido para «Pronto» (T9) e a entrega para a fila, sem duplicar', async () => {
  const d = await ready(); await assign(w.erin, d); await depart(w.lia, d); await problem(w.lia, d, 'vehicle', 'moto quebrou no caminho');
  const r = await resolve(w.erin, d, 'reassign', 'outro entregador assume');
  assert.equal(r.status, 'awaiting_driver');
  assert.equal(await statusOf(d), 'ready');
  const row = await dRow(d.did);
  assert.equal(row.driver_id, null); assert.equal(row.left_at, null);
  assert.equal(await db.scalar(null, `select count(*)::int from public.deliveries where order_id = $1`, [d.order_id]), 1, 'T9 não cria segunda entrega');
  assert.equal(await db.scalar(null, `select count(*)::int from public.kitchen_events where order_id = $1 and type = 'ready'`, [d.order_id]), 1, 'nem segundo marco de pronto');
  await assign(w.erin, d, zeNoUser); await depart(w.erin, d); await finish(w.erin, d);
  assert.equal(await statusOf(d), 'completed');
  // problema antes de sair: o pedido continua «Pronto»; reatribuir não mexe nele; tentar de novo (D7) leva a «Saiu» (T6)
  const e = await ready(); await assign(w.erin, e); await problem(w.lia, e, 'other', 'não achou o pedido na bancada');
  assert.equal(await statusOf(e), 'ready');
  await resolve(w.erin, e, 'retry', 'pedido entregue ao motoboy');
  assert.equal(await statusOf(e), 'out_for_delivery');
  assert.equal((await dRow(e.did)).status, 'out_for_delivery');
  const f = await ready(); await assign(w.erin, f); await problem(w.lia, f, 'other', 'cliente pediu para esperar');
  await resolve(w.erin, f, 'reassign', 'volta para a fila');
  assert.equal(await statusOf(f), 'ready');
});

test('D9 e T10f: cancelar após problema exige motivo, aplica a política de reembolso e cancela a entrega', async () => {
  const d = await ready(); await assign(w.erin, d); await depart(w.lia, d);
  await fails(rpc(w.erin, 'cancel_order', w.tA, d.order_id, 'motivo', 'cliente sumiu', 'full', null), 'cancel_via_delivery');   // saiu: só pela entrega
  await problem(w.lia, d, 'refused', 'cliente recusou o pedido');
  await fails(resolve(w.erin, d, 'cancelled', ''), 'reason_required');
  const r = await resolve(w.erin, d, 'cancelled', 'cliente recusou receber', 'partial', 2000);
  assert.equal(r.status, 'cancelled'); assert.equal(r.order.policy, 'partial'); assert.equal(r.order.refund_cents, 2000);
  assert.equal(await statusOf(d), 'cancelled');
  assert.equal((await dRow(d.did)).status, 'cancelled');
  assert.equal((await db.sql(`select resolution from public.delivery_incidents where delivery_id = $1`, [d.did])).rows[0].resolution, 'cancelled');
  assert.equal(await db.scalar(null, `select kind from public.order_cancellations where order_id = $1`, [d.order_id]), 'operational');
  assert.equal(Number(await db.scalar(null, `select sum(amount_cents) from public.refunds where order_id = $1`, [d.order_id])), 2000);
  // sem reembolso nenhum
  const e = await ready(); await assign(w.erin, e); await problem(w.lia, e, 'wrong_address', 'endereço não existe');
  const rn = await resolve(w.erin, e, 'cancelled', 'endereço inválido', 'none');
  assert.equal(rn.order.refund_id, null);
  assert.equal(await statusOf(e), 'cancelled');
});

test('pedido cancelado cancela a entrega que ainda não saiu (D9), com ou sem entregador', async () => {
  const a = await ready();                                                           // aguardando entregador
  await rpc(w.erin, 'cancel_order', w.tA, a.order_id, 'motivo', 'falta de insumo', 'full', null);
  assert.equal((await dRow(a.did)).status, 'cancelled');
  assert.equal(await statusOf(a), 'cancelled');
  const b = await ready(); await assign(w.erin, b);                                  // com entregador
  await rpc(w.erin, 'cancel_order', w.tA, b.order_id, 'motivo', 'cliente ligou cancelando', 'full', null);
  const row = await dRow(b.did);
  assert.equal(row.status, 'cancelled'); assert.equal(row.driver_id, drv, 'guarda quem estava atribuído');
  assert.deepEqual(await hist(b.did), ['null>awaiting_driver', 'awaiting_driver>driver_assigned', 'driver_assigned>cancelled']);
  assert.equal((await rpc(w.lia, 'my_deliveries', w.tA)).some(i => i.delivery_id === b.did), false, 'some da tela do entregador');
  const c = await ready(); await assign(w.erin, c); await problem(w.lia, c);          // cancelar com problema aberto fecha o registro
  await rpc(w.erin, 'cancel_order', w.tA, c.order_id, 'motivo', 'desistência', 'full', null);
  assert.equal((await dRow(c.did)).status, 'cancelled');
  assert.ok((await db.sql(`select resolved_at from public.delivery_incidents where delivery_id = $1`, [c.did])).rows[0].resolved_at);
});

test('problema exige ocorrência aberta também no banco (nenhum atalho entra em «problema» sem registro)', async () => {
  const d = await ready(); await assign(w.erin, d);
  await fails(db.sql(`update public.deliveries set status = 'problem', problem_from = 'driver_assigned' where id = $1`, [d.did]), 'incident_required');
  await fails(db.sql(`update public.deliveries set status = 'problem' where id = $1`, [d.did]), 'check');
  await problem(w.lia, d);
  await fails(db.sql(`insert into public.delivery_incidents (tenant_id, delivery_id, type, description) values ($1,$2,'other','segunda ocorrência')`, [w.tA, d.did]), 'unique|duplicate');   // uma aberta por entrega
});

test('máquina da entrega: cada par de estados vale se, e somente se, está na tabela de transições', async () => {
  const states = ['awaiting_driver', 'driver_assigned', 'out_for_delivery', 'delivered', 'problem', 'cancelled'];
  const rules = (await db.sql(`select from_status f, to_status t from app.delivery_transition_rules`)).rows;
  assert.equal(rules.length, 11);
  let valid = 0, refused = 0;
  for (const from of states) for (const to of states) {
    const oid = await db.scalar(null, `insert into public.orders (tenant_id, branch_id, display_number, local_date, channel, modality, status, customer_snapshot, address_snapshot,
                                          subtotal_cents, total_cents, payment_reference, public_token)
                                        values ($1,$2,(select coalesce(max(display_number),0)+1 from public.orders where tenant_id = $1), '2031-01-01', 'counter', 'delivery', 'ready',
                                                '{}'::jsonb, '{"x":1}'::jsonb, 1000, 1000, 'M-' || gen_random_uuid(), repeat('c', 40) || gen_random_uuid()) returning id`, [w.tA, w.brA]);
    const id = await db.scalar(null, `insert into public.deliveries (tenant_id, order_id, branch_id, address_snapshot, fee_cents) values ($1,$2,$3,'{"x":1}'::jsonb,0) returning id`, [w.tA, oid, w.brA]);
    if (from !== 'awaiting_driver') await db.sql(`update public.deliveries set status = 'driver_assigned', driver_id = $2 where id = $1`, [id, drv]);
    if (['driver_assigned', 'out_for_delivery', 'problem'].includes(from) || to === 'problem')
      await db.sql(`insert into public.delivery_incidents (tenant_id, delivery_id, type, description) values ($1,$2,'other','ocorrência de teste')`, [w.tA, id]);
    if (from === 'out_for_delivery') await db.sql(`update public.deliveries set status = 'out_for_delivery' where id = $1`, [id]);
    if (from === 'problem') await db.sql(`update public.deliveries set status = 'problem', problem_from = 'driver_assigned' where id = $1`, [id]);
    if (from === 'delivered') await db.sql(`update public.deliveries set status = 'delivered' where id = $1`, [id]);
    if (from === 'cancelled') await db.sql(`update public.deliveries set status = 'cancelled' where id = $1`, [id]);
    const attempt = db.sql(`select app.delivery_transition($1,$2,$3,null,'teste',$4)`, [w.tA, id, to, to === 'driver_assigned' ? drv : null]);
    if (rules.some(r => r.f === from && r.t === to)) { await attempt; valid++; }
    else { await fails(attempt, 'invalid_delivery_transition'); refused++; }
  }
  assert.equal(valid, 11); assert.equal(refused, 25);
});

test('entregadores: cadastro só por quem configura; dados pessoais protegidos; CPF só por função auditada', async () => {
  await fails(db.as(w.dave, `insert into public.delivery_drivers (tenant_id, name) values ($1,'Intruso')`, [w.tA]), 'row-level security');
  await fails(db.as(w.kai, `insert into public.delivery_drivers (tenant_id, name) values ($1,'Intruso')`, [w.tA]), 'row-level security');
  await fails(db.as(w.bob, `insert into public.delivery_drivers (tenant_id, name) values ($1,'Intruso')`, [w.tA]), 'row-level security');
  await fails(db.as(w.erin, `insert into public.delivery_drivers (tenant_id, name, phone) values ($1,'Tel Ruim','123')`, [w.tA]), 'check');
  await fails(db.as(w.erin, `insert into public.delivery_drivers (tenant_id, name, user_id) values ($1,'De Outra Loja',$2)`, [w.tA, w.bob]), 'driver_user_not_member');
  const withDoc = await db.scalar(w.erin, `insert into public.delivery_drivers (tenant_id, name, phone, document) values ($1,'Com Documento','41999990000','12345678901') returning id`, [w.tA]);
  assert.equal(await db.scalar(null, `select phone from public.delivery_drivers where id = $1`, [withDoc]), '5541999990000');
  await fails(db.as(w.erin, `select document from public.delivery_drivers`), 'permission denied');            // o CPF não é lido por consulta
  assert.ok((await db.as(w.dave, `select name from public.delivery_drivers`)).rows.length >= 3, 'atendente enxerga a lista para consultar');
  assert.equal(await db.scalar(w.bob, `select count(*)::int from public.delivery_drivers`), 0);
  assert.equal(await rpc(w.erin, 'driver_document', w.tA, withDoc), '12345678901');
  await fails(rpc(w.dave, 'driver_document', w.tA, withDoc), 'forbidden');
  await fails(rpc(w.lia, 'driver_document', w.tA, withDoc), 'forbidden');
  assert.equal(await db.scalar(null, `select count(*)::int from public.audit_logs where action = 'driver_document_read' and entity_id = $1`, [withDoc]), 1);
  // a auditoria das mudanças do cadastro não guarda o CPF
  const trail = JSON.stringify((await db.sql(`select * from public.audit_logs where entity_type = 'delivery_drivers'`)).rows);
  assert.ok(!trail.includes('12345678901'), 'o CPF vazou para a auditoria');
});

test('ISOLAMENTO Fase 5: outro restaurante, cozinha, financeiro e visitante não leem entregas', async () => {
  const d = await ready(); await assign(w.erin, d); await problem(w.lia, d);
  for (const t of ['deliveries', 'delivery_status_history', 'delivery_incidents', 'delivery_drivers']) {
    assert.equal(await db.scalar(w.bob, `select count(*)::int from public.${t}`), 0, `Bob leu ${t} do restaurante A`);
    assert.equal(await db.scalar(w.kai, `select count(*)::int from public.${t}`), 0, `a cozinha leu ${t}`);
    assert.equal(await db.scalar(w.fin, `select count(*)::int from public.${t}`), 0, `o financeiro leu ${t}`);
    assert.ok(await db.scalar(w.dave, `select count(*)::int from public.${t}`) > 0, `o atendente deveria ver ${t}`);
    await fails(db.anon(`select * from public.${t}`), 'permission denied');
  }
  for (const [fn, args] of [['assign_driver', [w.tA, d.did, drv]], ['delivery_depart', [w.tA, d.did]], ['delivery_complete', [w.tA, d.did]],
                            ['report_delivery_problem', [w.tA, d.did, 'other', 'xxxxxx']], ['resolve_delivery_problem', [w.tA, d.did, 'retry', 'x', 'none', null]]]) {
    await fails(rpc(w.bob, fn, ...args), 'forbidden');
    await fails(db.anon(`select public.${fn}(${args.map((_, i) => `$${i + 1}`).join(',')})`, args), 'permission denied');
  }
  // a entrega do restaurante A não aceita entregador do restaurante B
  const drvB = await db.scalar(w.bob, `insert into public.delivery_drivers (tenant_id, name) values ($1,'Entregador do Bob') returning id`, [w.tB]);
  const e = await ready();
  await fails(assign(w.erin, e, drvB), 'driver_not_found');
  await fails(db.sql(`update public.deliveries set driver_id = $2 where id = $1`, [e.did, drvB]), 'driver_inactive|foreign key');   // a trava de entregador ativo responde antes da chave estrangeira
  // vínculo só da Filial Norte não enxerga a matriz
  const brN = await db.scalar(w.ana, `insert into public.branches (tenant_id, name) values ($1,'Filial Norte') returning id`, [w.tA]);
  const atN = await db.user('atendente-norte');
  await db.as(w.ana, `select public.add_member($1,$2,'attendant',$3)`, [w.tA, atN, brN]);
  assert.equal(await db.scalar(atN, `select count(*)::int from public.deliveries`), 0);
  await fails(assign(atN, e), 'forbidden');
  void d;
});
