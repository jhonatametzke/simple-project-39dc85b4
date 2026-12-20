// Fase 3 · pedidos, confirmação pela loja, cancelamento e as invariantes (sem pagamento online: ver pagamento-na-entrega.test.mjs)
// Testes do Documento Mestre: 3, 4, 5, 6, 7, 8, 9, 10, 11, 17, 18 e 20, mais as invariantes I1, I6 a I10, I12 e I14.
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { newDb } from './helpers.mjs';
import { world, shop } from './fixtures.mjs';

let db, w, x;
let seq = 0;
const SLUG = 'marmitas-ana';
const code = re => new RegExp(re);

before(async () => {
  db = await newDb();
  w = await world(db, { hours: [0, 1440] });          // aberto 24h: a data de hoje não pode quebrar o teste
  x = await shop(db, w);
});
after(() => db.close());

// ───────────── auxiliares ─────────────
const phone = () => `4199${String(1000000 + (++seq))}`;
const payload = (over = {}) => ({
  modality: 'pickup',
  customer: { name: 'João Silva', phone: phone() },
  items: [{ product_id: x.simple, quantity: 2 }],
  payment_method: 'pix',
  ...over,
});
const place = async (over, slug = SLUG) =>
  (await db.anon(`select public.create_order($1, $2::jsonb) as r`, [slug, JSON.stringify(payload(over))])).rows[0].r;
// aprovar = a loja confirma o pedido e registra o recebimento (antes: o provedor aprovava o pagamento)
const approve = async o => { if (await db.scalar(null, `select status = 'pending_confirmation' from public.orders where id = $1`, [o.order_id])) await db.as(w.ana, `select public.transition_order($1,$2,'confirmed')`, [w.tA, o.order_id]); return db.as(w.ana, `select public.register_payment($1,$2)`, [w.tA, o.order_id]); };
const statusOf = id => db.scalar(null, `select status from public.orders where id = $1`, [id]);
const payStatus = id => db.scalar(null, `select status from public.payments where order_id = $1`, [id]);
const settings = (set) => db.as(w.ana, `update public.tenant_settings set ${set} where tenant_id = $1`, [w.tA]);
const move = (uid, o, to, reason) => db.as(uid, `select public.transition_order($1,$2,$3,$4)`, [w.tA, o.order_id, to, reason ?? null]);
async function paid(over) { const o = await place(over); await approve(o); return o; }       // confirmado e com o recebimento registrado
async function failsWith(promise, re, detailRe) {
  await assert.rejects(promise, e => {
    assert.match(e.message, new RegExp(re));
    if (detailRe) assert.match(e.detail ?? '', new RegExp(detailRe));
    return true;
  });
}

// ───────────── T1: criação do pedido ─────────────
test('T1 retirada: pedido nasce aguardando a loja confirmar, com valores calculados e copiados pelo servidor', async () => {
  const o = await place();
  assert.equal(o.status, 'pending_confirmation');
  assert.equal(o.total_cents, 5000);                       // 2 × R$ 25,00; o cliente não manda preço
  assert.equal(o.delivery_fee_cents, 0);
  assert.equal(o.public_token.length, 64);
  assert.equal(o.payment.status, 'pending');
  assert.equal(o.payment.amount_cents, 5000);
  assert.equal(o.payment.method, 'pix');
  assert.equal(o.payment.change_for_cents, null);
  const row = (await db.sql(`select * from public.orders where id = $1`, [o.order_id])).rows[0];
  assert.equal(row.channel, 'storefront');
  assert.match(row.customer_snapshot.phone, /^554199/);   // telefone normalizado
  assert.equal(row.address_snapshot, null);
  const items = (await db.sql(`select * from public.order_items where order_id = $1`, [o.order_id])).rows;
  assert.equal(items.length, 1);
  assert.equal(items[0].name_snapshot, 'Marmita Tradicional');
  assert.equal(Number(items[0].unit_price_cents), 2500);
  assert.equal(Number(items[0].line_total_cents), 5000);
  assert.equal((await db.sql(`select count(*)::int n from public.order_status_history where order_id = $1`, [o.order_id])).rows[0].n, 1);
  assert.equal(await db.scalar(null, `select count(*)::int from public.customer_consents where purpose = 'order_processing' and customer_id = $1`, [row.customer_id]), 1);
  // preço do produto muda depois: o pedido guardou o preço da compra
  await db.as(w.ana, `select public.set_product_price($1,$2,null,9900)`, [w.tA, x.other]);
  assert.equal(Number((await db.sql(`select unit_price_cents from public.order_items where order_id = $1`, [o.order_id])).rows[0].unit_price_cents), 2500);
});

test('T1 delivery: taxa vem da região, endereço é copiado, bairro fora da área é recusado', async () => {
  const addr = { street: 'Rua das Palmeiras', number: '120', district: 'São Francisco', city: 'Curitiba', state: 'pr', postal_code: '80000-000' };
  const o = await place({ modality: 'delivery', address: addr });
  assert.equal(o.delivery_fee_cents, 600);
  assert.equal(o.total_cents, 5600);
  const snap = (await db.sql(`select address_snapshot from public.orders where id = $1`, [o.order_id])).rows[0].address_snapshot;
  assert.equal(snap.zone, 'Centro');
  assert.equal(snap.state, 'PR');
  assert.equal(snap.postal_code, '80000000');
  await failsWith(place({ modality: 'delivery', address: { ...addr, district: 'Batel' } }), 'delivery_unavailable', 'district_not_served');
  await failsWith(place({ modality: 'delivery' }), 'invalid_address');
  await failsWith(place({ modality: 'delivery', address: { ...addr, state: 'Parana' } }), 'invalid_address');
});

test('T1 opções (teste 18): mínimo e máximo por grupo e disponibilidade são validados no servidor', async () => {
  const [frango, bife] = x.prot.options; const [arroz, feijao, farofa] = x.sides.options;
  const mk = (options) => ({ items: [{ product_id: x.build, quantity: 1, options }] });
  const ok = await place(mk([bife, arroz, farofa]));
  assert.equal(ok.total_cents, 2200 + 500 + 150);                                    // base + adicionais
  const lines = (await db.sql(`select o.option_name_snapshot n from public.order_item_options o join public.order_items i on i.id = o.order_item_id where i.order_id = $1 order by 1`, [ok.order_id])).rows.map(r => r.n);
  assert.deepEqual(lines, ['Arroz', 'Bife', 'Farofa']);
  await failsWith(place(mk([])), 'option_group_min', 'Proteína');                    // proteína é obrigatória
  await failsWith(place(mk([frango, bife])), 'option_group_max', 'Proteína');         // só uma
  await failsWith(place(mk([frango, arroz, feijao, farofa])), 'option_group_max', 'Acompanhamentos');
  await failsWith(place(mk([frango, frango])), 'option_duplicate');
  await failsWith(place(mk([frango, x.foreignOption])), 'option_invalid');            // opção de outro produto
  await failsWith(place(mk([frango, 'nao-e-uuid'])), 'option_invalid');
  await db.as(w.ana, `update public.product_options set is_available = false where id = $1`, [arroz]);
  await failsWith(place(mk([frango, arroz])), 'option_unavailable', 'Arroz');
  await db.as(w.ana, `update public.product_options set is_available = true where id = $1`, [arroz]);
});

test('T1 produto indisponível (teste 3): pausado, arquivado, sem preço, inexistente, de outro restaurante', async () => {
  const bad = async (pid, reason) => failsWith(place({ items: [{ product_id: pid, quantity: 1 }] }), 'product_unavailable', reason);
  await db.as(w.ana, `update public.products set status = 'paused' where id = $1`, [x.other]);
  await bad(x.other, 'product_paused');
  await db.as(w.ana, `update public.products set status = 'archived' where id = $1`, [x.other]);
  await bad(x.other, 'product_archived');
  await db.as(w.ana, `update public.products set status = 'active' where id = $1`, [x.other]);
  await db.as(w.ana, `insert into public.product_availability (tenant_id, product_id, paused_until) values ($1,$2, now() + interval '1 hour')`, [w.tA, x.other]);
  await bad(x.other, 'paused');
  await db.sql(`delete from public.product_availability where product_id = $1`, [x.other]);
  await bad('00000000-0000-0000-0000-000000000000', 'product_not_found');
  await bad('lixo', 'product_not_found');
  const cB = await db.scalar(w.bob, `insert into public.categories (tenant_id, name) values ($1,'Do Bob') returning id`, [w.tB]);
  const pB = await db.scalar(w.bob, `insert into public.products (tenant_id, category_id, name) values ($1,$2,'Prato do Bob') returning id`, [w.tB, cB]);
  await bad(pB, 'product_not_found');                                                // produto de outro restaurante
  const semPreco = await db.scalar(w.ana, `insert into public.products (tenant_id, category_id, name) values ($1,$2,'Sem preço') returning id`, [w.tA, x.cat]);
  await bad(semPreco, 'no_price');
  assert.ok(await place({ items: [{ product_id: x.other, quantity: 1 }] }));         // volta ao normal
});

test('T1 preço alterado com carrinho aberto (teste 4): conflito com o novo total; o cliente confirma antes de pagar', async () => {
  const before = await place({ items: [{ product_id: x.simple, quantity: 1 }], expected_total_cents: 2500 });
  assert.equal(before.total_cents, 2500);
  await db.as(w.ana, `select public.set_product_price($1,$2,null,2700)`, [w.tA, x.simple]);
  await failsWith(place({ items: [{ product_id: x.simple, quantity: 1 }], expected_total_cents: 2500 }), 'price_changed', '"total_cents": 2700');
  const confirmed = await place({ items: [{ product_id: x.simple, quantity: 1 }], expected_total_cents: 2700 });
  assert.equal(confirmed.total_cents, 2700);
  await db.as(w.ana, `select public.set_product_price($1,$2,null,2500)`, [w.tA, x.simple]);
});

test('T1 loja fechada (teste 17), pedido mínimo, modalidade e forma de pagamento', async () => {
  await settings(`store_paused = true`);
  await failsWith(place(), 'store_closed');
  await settings(`store_paused = false`);
  // feriado: hoje fechado
  const today = await db.scalar(null, `select (now() at time zone 'America/Sao_Paulo')::date::text`);
  await db.as(w.ana, `insert into public.business_hour_exceptions (tenant_id, branch_id, on_date, closed) values ($1,$2,$3,true)`, [w.tA, w.brA, today]);
  await failsWith(place(), 'store_closed');
  await db.sql(`delete from public.business_hour_exceptions where on_date = $1`, [today]);
  assert.ok(await place());
  await settings(`min_order_cents = 3000`);
  await failsWith(place({ items: [{ product_id: x.simple, quantity: 1 }] }), 'below_minimum', '3000');
  await settings(`min_order_cents = 0`);
  await settings(`modalities_enabled = array['delivery']`);
  await failsWith(place({ modality: 'pickup' }), 'modality_not_enabled');
  await settings(`modalities_enabled = array['delivery','pickup']`);
  await failsWith(place({ modality: 'dine_in' }), 'invalid_modality');                // consumo no local só pelo balcão
  await settings(`payment_methods_enabled = array['cash','pix']`);
  await failsWith(place({ payment_method: 'debit_card' }), 'method_not_enabled');
  await settings(`payment_methods_enabled = array['cash','pix','credit_card','debit_card']`);
  await failsWith(place({}, 'nao-existe'), 'store_unavailable');
});

test('T1 dados do cliente e do carrinho inválidos', async () => {
  await failsWith(place({ customer: { name: 'A', phone: phone() } }), 'invalid_customer');
  await failsWith(place({ customer: { name: 'Maria', phone: '123' } }), 'invalid_phone');
  await failsWith(place({ customer: { name: 'Maria', phone: phone(), email: 'sem-arroba' } }), 'invalid_email');
  await failsWith(place({ customer: null }), 'invalid_customer');
  await failsWith(place({ items: [] }), 'empty_cart');
  await failsWith(place({ items: undefined }), 'empty_cart');
  await failsWith(place({ items: [{ product_id: x.simple, quantity: 0 }] }), 'invalid_quantity');
  await failsWith(place({ items: [{ product_id: x.simple, quantity: 51 }] }), 'invalid_quantity');
  await failsWith(place({ items: [{ product_id: x.simple, quantity: 'dois' }] }), 'invalid_quantity');
  await failsWith(place({ items: [{ product_id: x.simple, quantity: 1, notes: 'x'.repeat(201) }] }), 'invalid_notes');
  await failsWith(place({ branch_id: w.brB }), 'branch_not_found');                   // unidade de outro restaurante
  await failsWith(place({ modality: 'viagem' }), 'invalid_modality');
  await failsWith(db.anon(`select public.create_order($1, '[]'::jsonb)`, [SLUG]), 'invalid_payload');
  await failsWith(place({ coupon_code: 'PROMO10' }), 'coupon_invalid');               // cupons só na Fase 8
});

test('T1 idempotente por checkout_token (teste 20): repetir o envio não duplica nem queima número', async () => {
  const tok = `tok-${Date.now()}-${++seq}`;
  const ph = phone();
  const first = await place({ checkout_token: tok, customer: { name: 'Repete Envio', phone: ph } });
  const again = await place({ checkout_token: tok, customer: { name: 'Repete Envio', phone: ph } });
  assert.equal(again.order_id, first.order_id);
  assert.equal(again.idempotent_replay, true);
  assert.equal(first.idempotent_replay, false);
  assert.equal(await db.scalar(null, `select count(*)::int from public.orders where checkout_token = $1`, [tok]), 1);
  assert.equal(await db.scalar(null, `select count(*)::int from public.payments where order_id = $1`, [first.order_id]), 1);
  const next = await place();
  assert.equal(next.display_number, first.display_number + 1, 'o reenvio não consome número');
  // mesmo token com outro restaurante não colide: é por restaurante
  assert.equal(await db.scalar(null, `select count(*)::int from public.orders where tenant_id = $1 and checkout_token = $2`, [w.tB, tok]), 0);
});

test('T1 limite de pedidos aguardando pagamento por cliente', async () => {
  const ph = phone();
  for (let i = 0; i < 3; i++) await place({ customer: { name: 'Muitos Pedidos', phone: ph } });
  await failsWith(place({ customer: { name: 'Muitos Pedidos', phone: ph } }), 'too_many_pending_orders');
});

test('numeração: sequencial por unidade e dia, sem repetir nem pular', async () => {
  const nums = (await db.sql(`select display_number from public.orders where tenant_id = $1 order by display_number`, [w.tA])).rows.map(r => r.display_number);
  assert.deepEqual(nums, nums.map((_, i) => i + 1));
  assert.ok(nums.length > 10);
});

test('confirmação manual (padrão): o pedido espera o atendente; cozinha não confirma; alerta quando passa do prazo', async () => {
  await settings(`accept_mode = 'manual', accept_timeout_minutes = 5`);
  const o = await place();
  assert.equal(await statusOf(o.order_id), 'pending_confirmation');
  await failsWith(move(w.kai, o, 'confirmed'), 'forbidden');
  assert.equal((await db.as(w.dave, `select public.order_alerts($1,null) as a`, [w.tA])).rows[0].a.length, 0);
  await db.sql(`alter table public.orders disable trigger orders_guard`);
  await db.sql(`update public.orders set created_at = now() - interval '10 minutes' where id = $1`, [o.order_id]);
  await db.sql(`alter table public.orders enable trigger orders_guard`);
  const alerts = (await db.as(w.dave, `select public.order_alerts($1,null) as a`, [w.tA])).rows[0].a;
  assert.ok(alerts.some(a => a.type === 'accept_overdue' && a.order_id === o.order_id));
  await move(w.dave, o, 'confirmed');
  assert.equal(await statusOf(o.order_id), 'confirmed');
  await settings(`accept_timeout_minutes = 15`);
});

// ───────────── cancelamento e reembolso ─────────────
const cancel = (uid, o, policy = 'full', partial = null, reason = 'cliente desistiu') =>
  db.as(uid, `select public.cancel_order($1,$2,'motivo',$3,$4,$5) as r`, [w.tA, o.order_id, reason, policy, partial]).then(r => r.rows[0].r);

test('cancelar em preparo ou pronto (T10d, T10e): só gerente, com motivo; total, parcial ou nenhum', async () => {
  const toPreparing = async () => { const o = await paid(); await move(w.kai, o, 'preparing'); return o; };
  const a = await toPreparing();
  await failsWith(cancel(w.dave, a), 'forbidden');                                      // atendente não cancela em preparo
  await failsWith(cancel(w.erin, a, 'full', null, ''), 'reason_required');
  await failsWith(cancel(w.erin, a, 'partial', null), 'invalid_partial_amount');
  await failsWith(cancel(w.erin, a, 'partial', a.total_cents), 'invalid_partial_amount');
  const r = await cancel(w.erin, a, 'partial', 1500, 'cliente não atendeu o telefone');
  assert.equal(r.policy, 'partial'); assert.equal(r.refund_cents, 1500);
  assert.equal(await db.scalar(null, `select kind from public.order_cancellations where order_id = $1`, [a.order_id]), 'operational');
  const b = await toPreparing(); await move(w.kai, b, 'ready');                          // pronto
  const rb = await cancel(w.erin, b, 'none', null, 'cliente não apareceu');
  assert.equal(rb.policy, 'none'); assert.equal(rb.refund_id, null); assert.equal(rb.refund_cents, 0);
  assert.equal(await statusOf(b.order_id), 'cancelled');
  assert.equal(await db.scalar(null, `select count(*)::int from public.refunds where order_id = $1`, [b.order_id]), 0);
  const c = await toPreparing();
  const rc = await cancel(w.erin, c, 'full', null, 'falta de insumo');
  assert.equal(rc.refund_cents, c.total_cents);
  // cliente não cancela depois de começar o preparo
  const d = await toPreparing();
  await failsWith(db.anon(`select public.customer_cancel_order($1)`, [d.public_token]), 'cancel_not_allowed');
  // concluído não cancela
  const e = await paid(); await move(w.kai, e, 'preparing'); await move(w.kai, e, 'ready'); await move(w.dave, e, 'completed');
  await failsWith(cancel(w.erin, e), 'invalid_transition');
});

// ───────────── invariantes ─────────────
test('máquina do pedido: cada par de estados vale se, e somente se, está na tabela de transições', async () => {
  const states = ['pending_confirmation', 'confirmed', 'preparing', 'ready', 'out_for_delivery', 'completed', 'cancelled'];
  const rules = (await db.sql(`select from_status f, to_status t, modality m from app.order_transition_rules`)).rows;
  const allowed = (f, t, mod) => rules.some(r => r.f === f && r.t === t && (r.m === 'any' || r.m === mod));
  assert.equal(rules.length, 13);
  let valid = 0, refused = 0;
  for (const mod of ['delivery', 'pickup']) {
    for (const from of states) for (const to of states) {
      const id = await db.scalar(null, `insert into public.orders (tenant_id, branch_id, display_number, local_date, channel, modality, status, customer_snapshot, address_snapshot,
                                          subtotal_cents, total_cents, payment_reference, public_token)
                                        values ($1,$2,(select coalesce(max(display_number),0)+1 from public.orders where tenant_id = $1), '2030-01-01', 'counter', $3, $4,
                                                '{}'::jsonb, case when $3 = 'delivery' then '{"x":1}'::jsonb end, 1000, 1000, 'T-' || gen_random_uuid(), repeat('a', 40) || gen_random_uuid())
                                        returning id`, [w.tA, w.brA, mod, from]);
      const attempt = db.sql(`select app.order_transition($1,$2,$3,'system',null,'teste da tabela')`, [w.tA, id, to]);
      if (allowed(from, to, mod)) { await attempt; valid++; }
      else { await assert.rejects(attempt, code('invalid_transition'), `${mod}: ${from} → ${to} deveria ser recusada`); refused++; }
    }
  }
  assert.equal(valid, 19, 'delivery: 7 comuns + T6, T7, T9, T10f; retirada: 7 comuns + T8');
  assert.equal(refused, 79);
});

test('I1, I7, I8: status só muda por função; valores e itens ficam congelados', async () => {
  const o = await place();
  await assert.rejects(db.as(w.ana, `update public.orders set status = 'confirmed' where id = $1`, [o.order_id]), code('permission denied'));
  await assert.rejects(db.svc(`update public.orders set status = 'confirmed' where id = $1`, [o.order_id]), code('status_change_via_function_only'));
  await assert.rejects(db.svc(`update public.orders set total_cents = 1, subtotal_cents = 1 where id = $1`, [o.order_id]), code('order_amounts_immutable'));
  await assert.rejects(db.svc(`update public.orders set customer_snapshot = '{}'::jsonb where id = $1`, [o.order_id]), code('order_snapshot_immutable'));
  await assert.rejects(db.svc(`delete from public.orders where id = $1`, [o.order_id]), code('order_delete_forbidden'));
  await assert.rejects(db.sql(`insert into public.orders (tenant_id, branch_id, display_number, local_date, channel, modality, customer_snapshot, subtotal_cents, discount_cents, total_cents, payment_reference, public_token)
                               values ($1,$2,9999,'2030-01-02','counter','pickup','{}'::jsonb,1000,0,999,'X1',repeat('b',40))`, [w.tA, w.brA]), code('check'));          // I7
  await approve(o);
  const item = await db.scalar(null, `select id from public.order_items where order_id = $1`, [o.order_id]);
  await assert.rejects(db.sql(`update public.order_items set quantity = 9, line_total_cents = 22500 where id = $1`, [item]), code('order_lines_immutable'));
  await assert.rejects(db.sql(`delete from public.order_items where id = $1`, [item]), code('order_lines_immutable'));
  await assert.rejects(db.sql(`insert into public.order_items (tenant_id, order_id, name_snapshot, unit_price_cents, quantity, line_total_cents) values ($1,$2,'Fantasma',1,1,1)`, [w.tA, o.order_id]), code('order_lines_frozen'));
  await assert.rejects(db.svc(`update public.payments set status = 'refunded' where order_id = $1`, [o.order_id]), code('payment_change_via_function_only'));
  await assert.rejects(db.svc(`update public.payments set refunded_cents = 100 where order_id = $1`, [o.order_id]), code('payment_change_via_function_only'));
  await assert.rejects(db.svc(`update public.payments set amount_cents = 1 where order_id = $1`, [o.order_id]), code('payment_identity_immutable'));
});

test('I9, I10, I14: históricos só de inclusão, toda mudança deixa rastro, nada se apaga', async () => {
  await assert.rejects(db.sql(`update public.order_status_history set reason = 'x'`), code('append_only'));
  await assert.rejects(db.sql(`delete from public.order_status_history`), code('append_only'));
  await assert.rejects(db.sql(`truncate public.order_notes`), code('append_only'));
  await assert.rejects(db.svc(`delete from public.payments`), code('payment_delete_forbidden'));
  await assert.rejects(db.sql(`delete from public.refunds`), code('append_only'));
  await assert.rejects(db.sql(`delete from public.order_cancellations`), code('append_only'));
  // I10: nº de linhas de histórico = nº de mudanças de status (a máquina acima criou pedidos sem histórico de propósito: só confere os pedidos reais)
  const bad = await db.scalar(null, `select count(*)::int from public.orders o
     where o.local_date = (now() at time zone 'America/Sao_Paulo')::date
       and (select count(*) from public.order_status_history h where h.order_id = o.id)
         <> 1 + (case o.status when 'pending_confirmation' then 0 when 'confirmed' then 1 when 'preparing' then 2 when 'ready' then 3 when 'completed' then 4 else
                  (select count(*) - 1 from public.order_status_history h2 where h2.order_id = o.id) end)`);
  assert.equal(bad, 0);
  // cada pedido cancelado tem exatamente um registro de cancelamento
  assert.equal(await db.scalar(null, `select count(*)::int from public.orders o where o.status = 'cancelled' and o.local_date = (now() at time zone 'America/Sao_Paulo')::date and not exists (select 1 from public.order_cancellations c where c.order_id = o.id)`), 0);
});

test('notas internas: só quem pode, só inclusão, cliente nunca vê', async () => {
  const o = await place();
  await db.as(w.dave, `select public.add_order_note($1,$2,'cliente pediu sem pimenta')`, [w.tA, o.order_id]);
  await failsWith(db.as(w.kai, `select public.add_order_note($1,$2,'x')`, [w.tA, o.order_id]), 'forbidden');
  await failsWith(db.as(w.bob, `select public.add_order_note($1,$2,'x')`, [w.tA, o.order_id]), 'forbidden');
  assert.equal(await db.scalar(w.dave, `select count(*)::int from public.order_notes where order_id = $1`, [o.order_id]), 1);
  const tracked = JSON.stringify((await db.anon(`select public.track_order($1) as t`, [o.public_token])).rows[0].t);
  assert.ok(!tracked.includes('pimenta'));
});

test('acompanhamento pelo link: sem dados pessoais, com linha do tempo e a forma de pagamento escolhida', async () => {
  const addr = { street: 'Rua Secretíssima', number: '77', district: 'Centro', city: 'Curitiba', state: 'PR' };
  const o = await place({ modality: 'delivery', address: addr, customer: { name: 'Fulana Reservada', phone: '41912345678', email: 'fulana@reservada.com' } });
  let t = (await db.anon(`select public.track_order($1) as t`, [o.public_token])).rows[0].t;
  const text = JSON.stringify(t);
  for (const secret of ['Fulana', 'Reservada', '41912345678', '5541912345678', 'Secretíssima', 'fulana@']) assert.ok(!text.includes(secret), `vazou: ${secret}`);
  assert.equal(t.status, 'pending_confirmation');
  assert.equal(t.payment.status, 'pending');
  assert.equal(t.payment.method, 'pix');
  assert.equal(JSON.stringify(t.payment).includes('provider'), false);
  assert.equal(t.cancel_allowed, true);
  assert.equal(t.items[0].name, 'Marmita Tradicional');
  assert.equal(t.store.name, 'Marmitas da Ana');
  await approve(o);
  t = (await db.anon(`select public.track_order($1) as t`, [o.public_token])).rows[0].t;
  assert.equal(t.status, 'confirmed');
  assert.equal(t.payment.status, 'approved');
  assert.deepEqual(t.timeline.map(x => x.status), ['pending_confirmation', 'confirmed']);
  assert.equal((await db.anon(`select public.track_order('nao-existe') as t`)).rows[0].t, null);
  assert.equal((await db.anon(`select public.track_order($1) as t`, [o.public_token.slice(0, 20)])).rows[0].t, null, 'token parcial não serve');
});

test('pedido do atendente: balcão e WhatsApp pelo mesmo caminho, com quem atendeu registrado', async () => {
  const mk = (over) => ({ ...payload(), ...over });
  const run = (uid, channel, p) => db.as(uid, `select public.create_order_staff($1,$2,$3::jsonb) as r`, [w.tA, channel, JSON.stringify(p)]).then(r => r.rows[0].r);
  await settings(`modalities_enabled = array['delivery','pickup','dine_in']`);
  const dine = await run(w.dave, 'counter', mk({ modality: 'dine_in' }));
  assert.equal(dine.status, 'pending_confirmation');
  const row = (await db.sql(`select channel, modality, attended_by from public.orders where id = $1`, [dine.order_id])).rows[0];
  assert.deepEqual(row, { channel: 'counter', modality: 'dine_in', attended_by: w.dave });
  await approve(dine);
  await move(w.kai, dine, 'preparing'); await move(w.kai, dine, 'ready'); await move(w.dave, dine, 'completed');   // T8
  assert.equal(await statusOf(dine.order_id), 'completed');
  const wa = await run(w.dave, 'whatsapp', mk({ modality: 'delivery', address: { street: 'Rua X', district: 'Centro', city: 'Curitiba', state: 'PR' } }));
  assert.equal(wa.delivery_fee_cents, 600);
  await failsWith(run(w.dave, 'whatsapp', mk({ modality: 'dine_in' })), 'invalid_modality');
  await failsWith(run(w.kai, 'counter', mk({ modality: 'dine_in' })), 'forbidden');                     // cozinha não cria pedido
  await failsWith(run(w.bob, 'counter', mk({ modality: 'dine_in' })), 'forbidden');
  await failsWith(run(w.dave, 'storefront', mk()), 'invalid_channel');
  await failsWith(db.anon(`select public.create_order_staff($1,'counter','{}'::jsonb)`, [w.tA]), 'permission denied');
});

test('transições por pessoas: permissão certa para cada etapa; transições do sistema ficam fechadas', async () => {
  const o = await paid();                                                          // confirmed
  await failsWith(move(w.dave, o, 'preparing'), 'forbidden');                      // atendente não mexe na cozinha
  await failsWith(move(w.kai, o, 'ready'), 'invalid_transition');                  // não pula etapa
  await failsWith(move(w.kai, o, 'pending_confirmation'), 'invalid_transition');   // não volta
  await failsWith(move(w.ana, o, 'cancelled'), 'use_cancel_order');
  await move(w.kai, o, 'preparing'); await move(w.kai, o, 'ready');
  await failsWith(move(w.ana, o, 'out_for_delivery'), 'invalid_transition');       // retirada não sai para entrega
  const d = await place({ modality: 'delivery', address: { street: 'Rua Y', district: 'Centro', city: 'Curitiba', state: 'PR' } }); await approve(d);
  await move(w.kai, d, 'preparing'); await move(w.kai, d, 'ready');
  await failsWith(move(w.ana, d, 'out_for_delivery'), 'system_only_transition');   // T6 só pela entrega
  await failsWith(move(w.ana, d, 'completed'), 'invalid_transition');              // delivery não conclui pelo balcão (T8 é só retirada)
  await failsWith(move(w.bob, o, 'completed'), 'forbidden');
  await move(w.dave, o, 'completed');
  assert.equal(await statusOf(o.order_id), 'completed');
  await failsWith(move(w.dave, o, 'completed'), 'invalid_transition');
});

test('ISOLAMENTO Fase 3: cada papel e cada restaurante só vê o que deve nas tabelas de pedidos e pagamentos', async () => {
  const o = await paid();
  const tables = ['orders', 'order_items', 'order_status_history', 'payments', 'refunds', 'order_cancellations'];
  for (const t of tables) {
    assert.equal(await db.scalar(w.bob, `select count(*)::int from public.${t}`), 0, `Bob viu ${t} do restaurante A`);
    assert.equal(await db.scalar(w.kai, `select count(*)::int from public.${t}`), 0, `a cozinha leu ${t} diretamente`);        // I2: só pela fila (Fase 4)
    assert.equal(await db.scalar(w.lia, `select count(*)::int from public.${t}`), 0, `o entregador leu ${t} diretamente`);
    await assert.rejects(db.anon(`select * from public.${t}`), code('permission denied'), t);
  }
  assert.ok(await db.scalar(w.dave, `select count(*)::int from public.orders`) > 0);
  assert.ok(await db.scalar(w.dave, `select count(*)::int from public.payments`) > 0, 'o atendente vê os pagamentos do restaurante: é ele quem registra o recebimento');
  assert.equal(await db.scalar(w.dave, `select count(*)::int from public.refunds`), 0, 'mas devoluções são de quem tem payments.read');
  assert.ok(await db.scalar(w.fin, `select count(*)::int from public.payments`) > 0);
  assert.ok(await db.scalar(w.fin, `select count(*)::int from public.orders`) > 0);
  // ninguém grava recebimento direto na tabela: só pela função, que confere a permissão
  await assert.rejects(db.as(w.ana, `update public.payments set status = 'approved' where order_id = $1`, [o.order_id]), code('permission denied|row-level security|payment_change_via_function_only'));
  await assert.rejects(db.as(w.fin, `insert into public.payments (tenant_id, order_id, method, amount_cents) values ($1,$2,'cash',1)`, [w.tA, o.order_id]), code('permission denied|row-level security'));
  // atendente só enxerga pedidos da própria unidade quando o vínculo é por unidade
  const brX = await db.scalar(w.ana, `insert into public.branches (tenant_id, name) values ($1,'Filial Norte') returning id`, [w.tA]);
  const restrito = await db.user('restrito');
  await db.as(w.ana, `select public.add_member($1,$2,'attendant',$3)`, [w.tA, restrito, brX]);
  assert.equal(await db.scalar(restrito, `select count(*)::int from public.orders`), 0, 'vínculo da Filial Norte não vê pedidos da matriz');
  assert.ok(await db.scalar(w.erin, `select count(*)::int from public.orders`) > 0);
  void o;
});
