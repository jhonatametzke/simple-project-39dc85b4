// Pagamento na entrega ou na retirada (decisão de 20/12/2026: não há pagamento online).
// O pedido nasce «aguardando a loja confirmar», a loja confirma, o recebimento e a devolução são registrados à mão.
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { newDb } from './helpers.mjs';
import { world, shop } from './fixtures.mjs';

let db, w, x;
let seq = 0;
const SLUG = 'marmitas-ana';
const phone = () => `4199${String(2000000 + (++seq))}`;
const payload = (over = {}) => ({ modality: 'pickup', customer: { name: 'Cliente Teste', phone: phone() }, items: [{ product_id: x.simple, quantity: 2 }], payment_method: 'cash', ...over });
const place = async over => (await db.anon(`select public.create_order($1, $2::jsonb) as r`, [SLUG, JSON.stringify(payload(over))])).rows[0].r;
const statusOf = id => db.scalar(null, `select status from public.orders where id = $1`, [id]);
const payOf = id => db.sql(`select * from public.payments where order_id = $1`, [id]).then(r => r.rows[0]);
const confirm = (o, uid = w.dave) => db.as(uid, `select public.transition_order($1,$2,'confirmed')`, [w.tA, o.order_id]);
const receive = (o, uid = w.dave, method = null, note = null) => db.as(uid, `select public.register_payment($1,$2,$3,$4) as r`, [w.tA, o.order_id, method, note]);
const ledger = id => db.sql(`select kind, amount_cents::int as amount, method from public.financial_transactions where order_id = $1 order by occurred_at`, [id]).then(r => r.rows);
const fails = (p, re) => assert.rejects(p, e => { assert.match(e.message, new RegExp(re)); return true; });

before(async () => {
  db = await newDb();
  w = await world(db, { hours: [0, 1440] });
  x = await shop(db, w);
});
after(() => db.close());

test('o pedido nasce aguardando a loja confirmar, com o pagamento a receber e a forma escolhida', async () => {
  const o = await place({ payment_method: 'pix' });
  assert.equal(o.status, 'pending_confirmation');
  assert.equal(o.payment.status, 'pending');
  assert.equal(o.payment.method, 'pix');
  assert.equal(o.payment.amount_cents, o.total_cents);
  assert.equal(o.payment.change_for_cents, null);
  assert.equal(await db.scalar(null, `select paid_at is null from public.orders where id = $1`, [o.order_id]), true);
  const none = await place({ payment_method: undefined });                                  // sem escolha: dinheiro
  assert.equal(none.payment.method, 'cash');
  await fails(place({ payment_method: 'boleto' }), 'method_not_enabled');
  await db.as(w.ana, `update public.tenant_settings set payment_methods_enabled = array['pix'] where tenant_id = $1`, [w.tA]);
  await fails(place({ payment_method: 'cash' }), 'method_not_enabled');
  await db.as(w.ana, `update public.tenant_settings set payment_methods_enabled = array['cash','pix','credit_card','debit_card'] where tenant_id = $1`, [w.tA]);
  assert.equal((await db.sql(`select count(*)::int n from public.orders where status in ('pending_payment','paid')`)).rows[0].n, 0);
});

test('troco: só para dinheiro e para um valor igual ou maior que o total', async () => {
  const o = await place({ payment_method: 'cash', change_for_cents: 10000 });                // total 5000
  assert.equal(o.payment.change_for_cents, 10000);
  await fails(place({ payment_method: 'cash', change_for_cents: 4000 }), 'invalid_change');
  await fails(place({ payment_method: 'pix', change_for_cents: 10000 }), 'invalid_change');
  await fails(place({ payment_method: 'cash', change_for_cents: 'abc' }), 'invalid_change');
  const exato = await place({ payment_method: 'cash', change_for_cents: 5000 });
  assert.equal(exato.payment.change_for_cents, 5000);
});

test('só a equipe confirma: visitante, cozinha e entregador não; o atendente sim, e a cozinha só vê depois', async () => {
  const o = await place();
  await assert.rejects(db.anon(`select public.transition_order($1,$2,'confirmed')`, [w.tA, o.order_id]));
  await fails(confirm(o, w.kai), 'forbidden');
  await fails(confirm(o, w.lia), 'forbidden');
  await fails(db.as(w.dave, `select public.transition_order($1,$2,'preparing')`, [w.tA, o.order_id]), 'invalid_transition');   // não pula a confirmação
  const queue = async () => (await db.as(w.kai, `select public.kitchen_queue($1,null) as q`, [w.tA])).rows[0].q;
  assert.equal(JSON.stringify(await queue()).includes(o.order_id), false);                 // a cozinha não vê pedido sem confirmação
  await confirm(o);
  assert.equal(JSON.stringify(await queue()).includes(o.order_id), true);
  assert.equal(await statusOf(o.order_id), 'confirmed');
  assert.equal(await db.scalar(null, `select promised_at is not null from public.orders where id = $1`, [o.order_id]), true);
  await db.as(w.kai, `select public.transition_order($1,$2,'preparing')`, [w.tA, o.order_id]);
  assert.equal(await statusOf(o.order_id), 'preparing');
});

test('aceite automático (opção da loja): o pedido vai direto para a cozinha; o padrão é a loja confirmar', async () => {
  assert.equal(await db.scalar(null, `select accept_mode from public.tenant_settings where tenant_id = $1`, [w.tA]), 'manual');
  await db.as(w.ana, `update public.tenant_settings set accept_mode = 'auto' where tenant_id = $1`, [w.tA]);
  const o = await place();
  assert.equal(await statusOf(o.order_id), 'confirmed');
  assert.equal(o.status, 'confirmed');                                                     // a resposta do pedido já mostra o estado final
  await db.as(w.ana, `update public.tenant_settings set accept_mode = 'manual' where tenant_id = $1`, [w.tA]);
});

test('registrar o recebimento: só depois de confirmar, só quem tem permissão, uma vez só, e lança a venda no financeiro', async () => {
  const o = await place({ payment_method: 'cash', change_for_cents: 10000 });
  await fails(receive(o), 'payment_not_registrable');                                       // ainda não confirmado
  await confirm(o);
  assert.equal(await db.scalar(w.dave, `select count(*)::int from public.payments where order_id = $1`, [o.order_id]), 1, 'quem registra precisa ver o pagamento do pedido');
  assert.equal(await db.scalar(w.kai, `select count(*)::int from public.payments where order_id = $1`, [o.order_id]), 0);
  assert.equal(await db.scalar(w.bob, `select count(*)::int from public.payments where order_id = $1`, [o.order_id]), 0);
  await fails(receive(o, w.kai), 'forbidden');
  await fails(receive(o, w.lia), 'forbidden');
  await assert.rejects(db.anon(`select public.register_payment($1,$2,null,null)`, [w.tA, o.order_id]));
  assert.deepEqual(await ledger(o.order_id), []);                                           // antes do recebimento nada é lançado
  const r = (await receive(o, w.dave, null, 'pagou com nota de 100')).rows[0].r;
  assert.equal(r.method, 'cash');
  const pay = await payOf(o.order_id);
  assert.equal(pay.status, 'approved');
  assert.ok(pay.approved_at);
  assert.equal(Number(pay.net_cents), Number(pay.amount_cents));                             // sem tarifa de provedor
  assert.equal(Number(pay.provider_fee_cents), 0);
  assert.ok(await db.scalar(null, `select paid_at from public.orders where id = $1`, [o.order_id]));
  assert.deepEqual(await ledger(o.order_id), [{ kind: 'sale', amount: 5000, method: 'cash' }]);
  assert.equal(await db.scalar(null, `select count(*)::int from public.audit_logs where action = 'payment_registered' and entity_id = $1`, [pay.id]), 1);
  await fails(receive(o), 'payment_already_registered');
  assert.equal((await ledger(o.order_id)).length, 1);
});

test('a loja pode registrar uma forma diferente da escolhida; o troco some se deixou de ser dinheiro', async () => {
  const o = await place({ payment_method: 'cash', change_for_cents: 10000 });
  await confirm(o);
  await receive(o, w.dave, 'pix');
  const pay = await payOf(o.order_id);
  assert.equal(pay.method, 'pix');
  assert.equal(pay.change_for_cents, null);
  assert.deepEqual(await ledger(o.order_id), [{ kind: 'sale', amount: 5000, method: 'pix' }]);
  const o2 = await place();
  await confirm(o2);
  await fails(receive(o2, w.dave, 'cheque'), 'method_not_enabled');
  await assert.rejects(db.as(w.dave, `update public.payments set status = 'approved', approved_at = now() where order_id = $1`, [o2.order_id]));   // só pela função
  await assert.rejects(db.as(w.dave, `update public.payments set method = 'pix' where order_id = $1`, [o2.order_id]));
});

test('devolução manual: só de pagamento recebido, limitada ao valor, sai do caixa e não passa por provedor', async () => {
  const o = await place();                                                                  // total 5000
  await confirm(o);
  const pay0 = await payOf(o.order_id);
  await fails(db.as(w.erin, `select public.register_refund($1,$2,1000,'pedido errado',null)`, [w.tA, pay0.id]), 'payment_not_refundable');   // nada recebido ainda
  await receive(o);
  await fails(db.as(w.dave, `select public.register_refund($1,$2,1000,'pedido errado',null)`, [w.tA, pay0.id]), 'forbidden');          // atendente não devolve
  await fails(db.as(w.erin, `select public.register_refund($1,$2,1000,'x',null)`, [w.tA, pay0.id]), 'reason_required');
  await fails(db.as(w.erin, `select public.register_refund($1,$2,6000,'pedido errado',null)`, [w.tA, pay0.id]), 'refund_exceeds_paid');
  const rid = (await db.as(w.erin, `select public.register_refund($1,$2,1000,'pedido errado','k-1') as r`, [w.tA, pay0.id])).rows[0].r;
  const again = (await db.as(w.erin, `select public.register_refund($1,$2,1000,'pedido errado','k-1') as r`, [w.tA, pay0.id])).rows[0].r;
  assert.equal(again, rid);                                                                 // mesma chave: não duplica
  assert.equal((await payOf(o.order_id)).status, 'partially_refunded');
  assert.equal(Number((await payOf(o.order_id)).refunded_cents), 1000);
  assert.equal((await db.sql(`select status from public.refunds where id = $1`, [rid])).rows[0].status, 'completed');
  await db.as(w.fin, `select public.register_refund($1,$2,4000,'devolução do resto',null)`, [w.tA, pay0.id]);
  assert.equal((await payOf(o.order_id)).status, 'refunded');
  assert.deepEqual((await ledger(o.order_id)).map(l => [l.kind, l.amount]), [['sale', 5000], ['refund', -1000], ['refund', -4000]]);
  await fails(db.as(w.erin, `select public.register_refund($1,$2,1,'sobrou um centavo',null)`, [w.tA, pay0.id]), 'payment_not_refundable|refund_exceeds_paid');
});

test('cancelar: antes de confirmar não há nada a devolver; depois de receber, a devolução inteira é registrada', async () => {
  const a = await place();
  await db.as(w.dave, `select public.cancel_order($1,$2,'customer_request','cliente desistiu')`, [w.tA, a.order_id]);
  assert.equal(await statusOf(a.order_id), 'cancelled');
  assert.equal((await payOf(a.order_id)).status, 'cancelled');
  assert.deepEqual(await ledger(a.order_id), []);
  const b = await place(); await confirm(b); await receive(b);
  await fails(db.as(w.dave, `select public.cancel_order($1,$2,'customer_request','x','partial',1000)`, [w.tA, b.order_id]), 'full_refund_required');
  const r = (await db.as(w.dave, `select public.cancel_order($1,$2,'customer_request','cliente desistiu','full') as r`, [w.tA, b.order_id])).rows[0].r;
  assert.equal(r.refund_cents, 5000);
  assert.equal((await payOf(b.order_id)).status, 'refunded');
  assert.deepEqual((await ledger(b.order_id)).map(l => l.amount), [5000, -5000]);
  const c = await place(); await confirm(c);
  await db.as(w.dave, `select public.cancel_order($1,$2,'out_of_stock','faltou ingrediente') as r`, [w.tA, c.order_id]);   // confirmado e sem recebimento: só fecha
  assert.deepEqual(await ledger(c.order_id), []);
});

test('o cliente cancela pelo link até a loja preparar, enquanto nada foi recebido', async () => {
  const a = await place();
  const t = (await db.anon(`select public.track_order($1) as r`, [a.public_token])).rows[0].r;
  assert.equal(t.cancel_allowed, true);
  assert.equal(t.status, 'pending_confirmation');
  assert.equal(t.payment.status, 'pending');
  assert.equal(t.payment.provider_data, undefined);
  const r = (await db.anon(`select public.customer_cancel_order($1,'mudei de ideia') as r`, [a.public_token])).rows[0].r;
  assert.equal(r.refund_cents, 0);
  assert.equal(await statusOf(a.order_id), 'cancelled');
  const b = await place(); await confirm(b); await receive(b);
  assert.equal((await db.anon(`select public.track_order($1) as r`, [b.public_token])).rows[0].r.cancel_allowed, false);
  await fails(db.anon(`select public.customer_cancel_order($1,null)`, [b.public_token]), 'cancel_not_allowed');
  const c = await place(); await confirm(c); await db.as(w.kai, `select public.transition_order($1,$2,'preparing')`, [w.tA, c.order_id]);
  await fails(db.anon(`select public.customer_cancel_order($1,null)`, [c.public_token]), 'cancel_not_allowed');
});

test('pedido que a loja não confirma é cancelado pela rotina depois do prazo, e só o service_role roda a rotina', async () => {
  const old = await place(); const fresh = await place(); const conf = await place(); await confirm(conf);
  await db.sql(`set session_replication_role = replica`);
  await db.sql(`update public.orders set created_at = now() - interval '3 hours' where id in ($1, $2)`, [old.order_id, conf.order_id]);
  await db.sql(`set session_replication_role = origin`);
  await assert.rejects(db.as(w.ana, `select public.expire_unconfirmed_orders(200)`), /permission denied/);
  await assert.rejects(db.anon(`select public.expire_unconfirmed_orders(200)`), /permission denied/);
  const r = (await db.svc(`select public.expire_unconfirmed_orders(200) as r`)).rows[0].r;
  assert.ok(r.expired >= 1);
  assert.equal(await statusOf(old.order_id), 'cancelled');
  assert.equal(await statusOf(fresh.order_id), 'pending_confirmation');                     // dentro do prazo
  assert.equal(await statusOf(conf.order_id), 'confirmed');                                 // já confirmado nunca expira
  const again = (await db.svc(`select public.expire_unconfirmed_orders(200) as r`)).rows[0].r;
  assert.equal(again.expired, 0);                                                           // repetir não faz nada
  assert.equal((await payOf(old.order_id)).status, 'cancelled');
});

test('cupom: reservado ao criar o pedido e consumido quando a loja confirma', async () => {
  await db.as(w.erin, `insert into public.coupons (tenant_id, code, kind, value, min_order_cents, max_uses, description) values ($1,'TESTE5','fixed',500,0,10,'teste')`, [w.tA]);
  const o = await place({ coupon_code: 'TESTE5' });
  const st = () => db.scalar(null, `select status from public.coupon_redemptions where order_id = $1`, [o.order_id]);
  assert.equal(await st(), 'reserved');
  await confirm(o);
  assert.equal(await st(), 'redeemed');
  const c = await place({ coupon_code: 'TESTE5' });
  await db.as(w.dave, `select public.cancel_order($1,$2,'customer_request','desistiu')`, [w.tA, c.order_id]);
  assert.equal(await db.scalar(null, `select status from public.coupon_redemptions where order_id = $1`, [c.order_id]), 'released');   // cancelou sem confirmar: o uso volta
});

test('abuso da vitrine: o limite por telefone conta pedidos sem confirmação; cliente já confirmado passa do teto da loja', async () => {
  const ph = phone();
  for (let i = 0; i < 3; i++) await place({ customer: { name: 'Mesmo Telefone', phone: ph } });
  await fails(place({ customer: { name: 'Mesmo Telefone', phone: ph } }), 'too_many_pending_orders');
  await db.as(w.dave, `select public.cancel_order($1,$2,'other','limpando')`, [w.tA, (await db.sql(`select id from public.orders where customer_snapshot ->> 'phone' like '%' || $1 limit 1`, [ph.slice(-8)])).rows[0].id]);
  await place({ customer: { name: 'Mesmo Telefone', phone: ph } });                          // liberou uma vaga
  // teto por loja na última hora: só barra quem nunca teve pedido confirmado
  const known = phone(); const k = await place({ customer: { name: 'Cliente Antigo', phone: known } }); await confirm(k);
  await db.as(w.ana, `update public.tenant_settings set storefront_unconfirmed_per_hour = 1 where tenant_id = $1`, [w.tA]);
  await fails(place({ customer: { name: 'Desconhecido', phone: phone() } }), 'storefront_busy');
  await place({ customer: { name: 'Cliente Antigo', phone: known } });                       // já teve pedido confirmado: passa
  await db.as(w.ana, `update public.tenant_settings set storefront_unconfirmed_per_hour = 60 where tenant_id = $1`, [w.tA]);
  const staff = (await db.as(w.dave, `select public.create_order_staff($1,'counter',$2::jsonb) as r`, [w.tA, JSON.stringify(payload({ customer: { name: 'Balcão', phone: phone() } }))])).rows[0].r;
  assert.equal(staff.status, 'pending_confirmation');                                        // balcão e WhatsApp seguem o mesmo caminho
});

test('não sobrou nada do pagamento online no banco', async () => {
  for (const t of ['payment_provider_accounts', 'payment_attempts', 'payment_events']) {
    assert.equal(await db.scalar(null, `select to_regclass('public.' || $1) is null`, [t]), true, t);
  }
  const fns = (await db.sql(`select proname from pg_proc where proname in ('apply_provider_event','attach_provider_charge','pending_provider_work','expire_pending_payments','request_refund','retry_refund','reject_provider_event','mark_refund_failed','mark_refund_processing','ack_provider_cancel','report_charge_creation_failed')`)).rows;
  assert.deepEqual(fns, []);
  const cols = (await db.sql(`select column_name from information_schema.columns where table_schema = 'public' and table_name = 'payments' and column_name in ('provider_account_id','provider_payment_id','provider_data','expires_at','needs_provider_cancel')`)).rows;
  assert.deepEqual(cols, []);
  assert.equal((await db.sql(`select count(*)::int n from app.hooks where event in ('order.paid','payment.late_approved')`)).rows[0].n, 0);
});
