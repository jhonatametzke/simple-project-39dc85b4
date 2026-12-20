// Fase 7 · financeiro: livro-razão de só inclusão, fechamento de caixa, resumo, conferência e relatório de vendas
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { newDb } from './helpers.mjs';
import { world, shop } from './fixtures.mjs';

let db, w, x, seq = 0, brSul, today;
const code = re => new RegExp(re);

before(async () => {
  db = await newDb();
  w = await world(db, { hours: [0, 1440] });
  x = await shop(db, w);
  brSul = await db.scalar(w.ana, `insert into public.branches (tenant_id, name) values ($1,'Filial Sul') returning id`, [w.tA]);
  today = await db.scalar(null, `select (now() at time zone 'America/Sao_Paulo')::date::text`);
});
after(() => db.close());

const fails = (p, re) => assert.rejects(p, e => { assert.match(e.message, new RegExp(re)); return true; });
const phone = () => `4195${String(5000000 + (++seq))}`;
const place = async (over = {}) => (await db.anon(`select public.create_order('marmitas-ana', $1::jsonb) as r`, [JSON.stringify({
  modality: 'pickup', customer: { name: 'Cliente Caixa', phone: phone() }, items: [{ product_id: x.simple, quantity: 2 }], payment_method: 'pix', ...over })])).rows[0].r;
// aprovar = a loja confirma o pedido e registra o recebimento (antes: o provedor aprovava o pagamento e cobrava tarifa)
const approve = async o => { if (await db.scalar(null, `select status = 'pending_confirmation' from public.orders where id = $1`, [o.order_id])) await db.as(w.ana, `select public.transition_order($1,$2,'confirmed')`, [w.tA, o.order_id]); return db.as(w.ana, `select public.register_payment($1,$2)`, [w.tA, o.order_id]); };
const move = (uid, o, to) => db.as(uid, `select public.transition_order($1,$2,$3)`, [w.tA, o.order_id, to]);
const rpc = (uid, fn, ...args) => db.as(uid, `select public.${fn}(${args.map((_, i) => `$${i + 1}`).join(',')}) as r`, args).then(r => r.rows[0].r);
const ledger = async (o) => (await db.sql(`select kind, amount_cents, method, branch_id, local_date::text d, order_id, payment_id, refund_id from public.financial_transactions where order_id = $1 order by occurred_at, case kind when 'sale' then 0 when 'provider_fee' then 1 when 'refund' then 2 else 3 end, id`, [o.order_id])).rows
  .map(r => ({ ...r, amount_cents: Number(r.amount_cents) }));  // lançamentos da mesma transação têm o mesmo occurred_at: sem desempate por tipo a ordem dependia do id (aleatório)
const refundOf = order => db.scalar(null, `select id from public.refunds where order_id = $1 order by created_at desc limit 1`, [order]);
const sum = async (sql, params) => Number(await db.scalar(null, sql, params));

test('recebimento registrado vira venda (+) na forma recebida; antes disso nada é lançado e nunca há tarifa de provedor', async () => {
  const o = await place();
  assert.deepEqual(await ledger(o), []);
  await approve(o);
  const l = await ledger(o);
  assert.deepEqual(l.map(e => [e.kind, e.amount_cents, e.method]), [['sale', 5000, 'pix']]);
  assert.ok(l.every(e => e.branch_id === w.brA && e.d === today));
  assert.ok(l.every(e => e.payment_id === o.payment.id));
  const dinheiro = await place({ payment_method: 'cash', change_for_cents: 10000 }); await approve(dinheiro);
  assert.deepEqual((await ledger(dinheiro)).map(e => [e.kind, e.amount_cents, e.method]), [['sale', 5000, 'cash']], 'o troco não entra: vale o valor do pedido');
  const confirmadoSemReceber = await place(); await db.as(w.ana, `select public.transition_order($1,$2,'confirmed')`, [w.tA, confirmadoSemReceber.order_id]);
  assert.deepEqual(await ledger(confirmadoSemReceber), [], 'confirmado mas não recebido não entra no caixa');
  const naoConfirmado = await place();
  await db.sql(`alter table public.orders disable trigger orders_guard`);
  await db.sql(`update public.orders set created_at = now() - interval '3 hours' where id = $1`, [naoConfirmado.order_id]);
  await db.sql(`alter table public.orders enable trigger orders_guard`);
  await db.svc(`select public.expire_unconfirmed_orders(200)`);
  assert.deepEqual(await ledger(naoConfirmado), [], 'pedido expirado não entra no caixa');
  assert.equal(await sum(`select count(*) from public.financial_transactions where kind = 'provider_fee' and tenant_id = $1`, [w.tA]), 0, 'sem provedor, sem tarifa');
});

test('o mesmo pagamento ou reembolso nunca lança duas vezes', async () => {
  const o = await place(); await approve(o);
  const before = (await ledger(o)).length;
  await db.sql(`select app.hook_ledger_payment($1,$2)`, [w.tA, o.payment.id]);
  await db.sql(`select app.hook_ledger_payment($1,$2)`, [w.tA, o.payment.id]);
  assert.equal((await ledger(o)).length, before);
  await rpc(w.erin, 'cancel_order', w.tA, o.order_id, 'motivo', 'cliente desistiu', 'full', null);
  await db.sql(`select app.hook_ledger_refund($1,$2)`, [w.tA, await refundOf(o.order_id)]);
  assert.equal((await ledger(o)).filter(e => e.kind === 'refund').length, 1);
  assert.equal(await db.scalar(null, `select app.ledger_add($1,$2,'sale',5000,$3,$4,null,'pix') is null`, [w.tA, w.brA, o.order_id, o.payment.id]), true, 'segunda venda do mesmo pagamento é ignorada');
});

test('devoluções registradas viram saídas; parcial e total somam o que foi devolvido', async () => {
  const o = await place(); await approve(o);
  const ask = (cents) => rpc(w.fin, 'register_refund', w.tA, o.payment.id, cents, 'ajuste combinado com o cliente', null);
  assert.equal((await ledger(o)).filter(e => e.kind === 'refund').length, 0, 'nada devolvido ainda');
  await ask(1000);
  await ask(4000);
  const refunds = (await ledger(o)).filter(e => e.kind === 'refund');
  assert.deepEqual(refunds.map(e => e.amount_cents), [-1000, -4000]);
  assert.ok(refunds.every(e => e.refund_id && e.method === 'pix'));
  const net = (await ledger(o)).reduce((a, e) => a + e.amount_cents, 0);
  assert.equal(net, 0, 'vendeu 50 e devolveu 50: sobra zero');
  await fails(ask(1), 'payment_not_refundable|refund_exceeds_paid');                       // nada além do que foi recebido
});

test('o livro-razão é só de inclusão e tem as formas certas', async () => {
  const o = await place(); await approve(o);
  const id = await db.scalar(null, `select id from public.financial_transactions where order_id = $1 and kind = 'sale'`, [o.order_id]);
  await fails(db.sql(`update public.financial_transactions set amount_cents = 1 where id = $1`, [id]), 'append_only');
  await fails(db.sql(`delete from public.financial_transactions where id = $1`, [id]), 'append_only');
  await fails(db.sql(`truncate public.financial_transactions`), 'append_only');
  await fails(db.svc(`update public.financial_transactions set amount_cents = 1 where id = $1`, [id]), 'append_only');
  await fails(db.as(w.fin, `insert into public.financial_transactions (tenant_id, branch_id, kind, amount_cents, occurred_at, local_date, reason, created_by) values ($1,$2,'adjustment',500,now(),current_date,'lançamento direto',$3)`, [w.tA, w.brA, w.fin]), 'permission denied');
  await fails(db.as(w.ana, `update public.financial_transactions set amount_cents = 1`), 'permission denied');
  const ins = (kind, amount, extra = '') => db.sql(`insert into public.financial_transactions (tenant_id, branch_id, kind, amount_cents, occurred_at, local_date ${extra ? ',' + extra.split('|')[0] : ''}) values ($1,$2,$3,$4,now(),current_date ${extra ? ',' + extra.split('|')[1] : ''})`, [w.tA, w.brA, kind, amount]);
  await fails(ins('sale', -100), 'check');                                    // venda não é negativa
  await fails(ins('provider_fee', 100), 'check');                             // saída não é positiva
  await fails(ins('refund', -100), 'check');                                  // reembolso exige o reembolso e o pagamento
  await fails(ins('adjustment', 0), 'check');
  await fails(ins('adjustment', 500), 'check');                               // ajuste exige motivo e autor
  await fails(ins('sale', 100), 'check');                                     // venda exige o pagamento
  await fails(ins('invento', 100), 'check');
});

test('ajuste manual: só quem fecha caixa, com motivo, sem mexer no que já foi lançado', async () => {
  const adj = (uid, cents, reason = 'estorno de lançamento duplicado') => rpc(uid, 'add_ledger_adjustment', w.tA, w.brA, cents, reason);
  await fails(adj(w.dave, 500), 'forbidden');
  await fails(adj(w.kai, 500), 'forbidden');
  await fails(adj(w.bob, 500), 'forbidden');
  await fails(rpc(w.fin, 'add_ledger_adjustment', w.tA, null, 500, 'sem unidade informada'), 'forbidden');
  await fails(adj(w.fin, 0), 'invalid_amount');
  await fails(adj(w.fin, 2000000000), 'invalid_amount');
  await fails(adj(w.fin, 500, 'ok'), 'reason_required');
  const id = await adj(w.fin, -750);
  const row = (await db.sql(`select kind, amount_cents, reason, created_by, order_id, payment_id from public.financial_transactions where id = $1`, [id])).rows[0];
  assert.equal(row.kind, 'adjustment'); assert.equal(Number(row.amount_cents), -750); assert.equal(row.created_by, w.fin);
  assert.equal(row.order_id, null); assert.match(row.reason, /duplicado/);
  assert.equal(await db.scalar(null, `select count(*)::int from public.audit_logs where action = 'ledger_adjustment' and entity_id = $1`, [id]), 1);
  await adj(w.erin, 200, 'acerto autorizado pela gerência');
});

test('fechamento de caixa: fecha a janela até agora, não repete, o que entra depois vai para o próximo', async () => {
  // Filial Sul com valores exatos
  await rpc(w.fin, 'add_ledger_adjustment', w.tA, brSul, 1000, 'saldo inicial da filial');
  await rpc(w.fin, 'add_ledger_adjustment', w.tA, brSul, -300, 'tarifa bancária do mês');
  const pre = await rpc(w.fin, 'open_cash', w.tA, brSul);
  assert.deepEqual([pre.net_cents, pre.entries, pre.since], [700, 2, null]);
  await fails(rpc(w.dave, 'close_cash', w.tA, brSul, null), 'forbidden');
  await fails(rpc(w.kai, 'close_cash', w.tA, brSul, null), 'forbidden');
  await fails(rpc(w.bob, 'close_cash', w.tA, brSul, null), 'forbidden');
  await fails(rpc(w.fin, 'close_cash', w.tA, null, null), 'forbidden');
  const c1 = await rpc(w.fin, 'close_cash', w.tA, brSul, 'fechamento do primeiro dia');
  assert.deepEqual([c1.gross_cents, c1.fees_cents, c1.refunds_cents, c1.adjustments_cents, c1.net_cents, c1.orders_count, c1.period_start], [0, 0, 0, 700, 700, 0, null]);
  await fails(rpc(w.fin, 'close_cash', w.tA, brSul, null), 'nothing_to_close');
  const open0 = await rpc(w.fin, 'open_cash', w.tA, brSul);
  assert.deepEqual([open0.net_cents, open0.entries], [0, 0]);
  assert.equal(new Date(open0.since).getTime(), new Date(c1.closed_at).getTime());
  await rpc(w.fin, 'add_ledger_adjustment', w.tA, brSul, 50, 'lançamento depois do fechamento');
  const late = (await db.sql(`select occurred_at from public.financial_transactions where branch_id = $1 order by occurred_at desc limit 1`, [brSul])).rows[0].occurred_at;
  assert.ok(new Date(late) > new Date(c1.closed_at), 'lançamento novo nunca cai antes do fechamento que já terminou');
  const c2 = await rpc(w.fin, 'close_cash', w.tA, brSul, null);
  assert.equal(c2.net_cents, 50);
  assert.equal(new Date(c2.period_start).getTime(), new Date(c1.closed_at).getTime(), 'a janela começa onde a anterior terminou');
  assert.equal(await db.scalar(w.fin, `select count(*)::int from public.cash_closings where branch_id = $1`, [brSul]), 2);
  // fechamentos são imutáveis
  await fails(db.sql(`update public.cash_closings set net_cents = 1`), 'append_only');
  await fails(db.sql(`delete from public.cash_closings`), 'append_only');
  await fails(db.as(w.fin, `insert into public.cash_closings (tenant_id, branch_id, closed_at, gross_cents, fees_cents, refunds_cents, adjustments_cents, net_cents, orders_count, entries_count, closed_by) values ($1,$2,now(),0,0,0,0,0,0,1,$3)`, [w.tA, brSul, w.fin]), 'permission denied');
  await fails(db.sql(`insert into public.cash_closings (tenant_id, branch_id, closed_at, gross_cents, fees_cents, refunds_cents, adjustments_cents, net_cents, orders_count, entries_count, closed_by) values ($1,$2,now(),100,0,0,0,999,0,1,$3)`, [w.tA, brSul, w.fin]), 'check');   // net ≠ bruto − tarifas − reembolsos + ajustes
  assert.equal(await db.scalar(w.erin, `select count(*)::int from public.cash_closings`) >= 2, true);
  assert.equal(await db.scalar(w.dave, `select count(*)::int from public.cash_closings`), 0);
  assert.equal(await db.scalar(w.bob, `select count(*)::int from public.cash_closings`), 0);
});

test('fechamento da unidade principal confere com o livro-razão, por forma de pagamento', async () => {
  const a = await place({ payment_method: 'credit_card' }); await approve(a);
  const b = await place(); await approve(b);
  await rpc(w.erin, 'cancel_order', w.tA, b.order_id, 'motivo', 'cliente ligou', 'full', null);
  const c = await rpc(w.fin, 'close_cash', w.tA, w.brA, 'fechamento da matriz');
  const win = `branch_id = $1 and occurred_at <= $2 and ($3::timestamptz is null or occurred_at > $3)`;
  const p = [w.brA, c.closed_at, c.period_start];
  assert.equal(c.gross_cents, await sum(`select sum(amount_cents) from public.financial_transactions where kind = 'sale' and ${win}`, p));
  assert.equal(c.fees_cents, 0 - await sum(`select sum(amount_cents) from public.financial_transactions where kind = 'provider_fee' and ${win}`, p));
  assert.equal(c.refunds_cents, 0 - await sum(`select sum(amount_cents) from public.financial_transactions where kind = 'refund' and ${win}`, p));
  assert.equal(c.net_cents, await sum(`select sum(amount_cents) from public.financial_transactions where ${win}`, p));
  assert.equal(c.net_cents, c.gross_cents - c.fees_cents - c.refunds_cents + c.adjustments_cents);
  assert.equal(c.orders_count, await sum(`select count(distinct order_id) from public.financial_transactions where kind = 'sale' and ${win}`, p));
  assert.ok(c.by_method.credit_card.gross_cents >= 5000 && c.by_method.pix.refunds_cents >= 5000);
  assert.equal(Object.values(c.by_method).reduce((s, m) => s + m.gross_cents, 0), c.gross_cents, 'as formas de pagamento somam o bruto');
  await fails(rpc(w.fin, 'close_cash', w.tA, w.brA, null), 'nothing_to_close');
  await approve(await place()); assert.equal((await rpc(w.fin, 'open_cash', w.tA, w.brA)).gross_cents, 5000, 'o que entra depois só aparece no caixa aberto');
});

test('resumo financeiro: por dia e por forma de pagamento, com ticket médio e permissão por unidade', async () => {
  const s = await rpc(w.fin, 'finance_summary', w.tA, today, today, null);
  const direct = (kind) => sum(`select coalesce(sum(amount_cents),0) from public.financial_transactions where tenant_id = $1 and kind = $2 and local_date = $3::date`, [w.tA, kind, today]);
  assert.equal(s.gross_cents, await direct('sale'));
  assert.equal(s.fees_cents, 0 - await direct('provider_fee'));
  assert.equal(s.refunds_cents, 0 - await direct('refund'));
  assert.equal(s.adjustments_cents, await direct('adjustment'));
  assert.equal(s.net_cents, s.gross_cents - s.fees_cents - s.refunds_cents + s.adjustments_cents);
  assert.equal(s.by_day.length, 1); assert.equal(s.by_day[0].date, today); assert.equal(s.by_day[0].net_cents, s.net_cents);
  assert.equal(s.average_ticket_cents, Math.round(s.gross_cents / s.orders));
  assert.ok(s.by_method.pix && s.by_method.credit_card);
  const sul = await rpc(w.fin, 'finance_summary', w.tA, today, today, brSul);
  assert.deepEqual([sul.gross_cents, sul.adjustments_cents, sul.orders, sul.average_ticket_cents], [0, 750, 0, null]);
  assert.equal((await rpc(w.fin, 'finance_summary', w.tA, '2020-01-01', '2020-01-31', null)).net_cents, 0);
  await fails(rpc(w.fin, 'finance_summary', w.tA, today, '2020-01-01', null), 'invalid_period');
  await fails(rpc(w.fin, 'finance_summary', w.tA, '2020-01-01', today, null), 'invalid_period');
  await fails(rpc(w.dave, 'finance_summary', w.tA, today, today, null), 'forbidden');
  await fails(rpc(w.kai, 'finance_summary', w.tA, today, today, null), 'forbidden');
  await fails(rpc(w.bob, 'finance_summary', w.tA, today, today, null), 'forbidden');
  // financeiro vinculado só à Filial Sul não enxerga a matriz
  const finSul = await db.user('financeiro-sul');
  await db.as(w.ana, `select public.add_member($1,$2,'finance',$3)`, [w.tA, finSul, brSul]);
  assert.equal((await rpc(finSul, 'finance_summary', w.tA, today, today, brSul)).adjustments_cents, 750);
  await fails(rpc(finSul, 'finance_summary', w.tA, today, today, w.brA), 'forbidden');
  assert.equal(await db.scalar(finSul, `select count(*)::int from public.financial_transactions where branch_id = $1`, [w.brA]), 0);
  assert.ok(await db.scalar(finSul, `select count(*)::int from public.financial_transactions where branch_id = $1`, [brSul]) >= 3);
});

test('conferência: o livro-razão bate com pagamentos e reembolsos; falha de gancho aparece e o conserto não duplica', async () => {
  const ok = await rpc(w.fin, 'finance_reconciliation', w.tA);
  assert.equal(ok.ok, true, JSON.stringify(ok));
  assert.equal(ok.payments_total_cents, ok.ledger_sales_cents); assert.equal(ok.refunds_total_cents, ok.ledger_refunds_cents); assert.equal(ok.fees_total_cents, ok.ledger_fees_cents);
  // simula a rotina de lançamento fora do ar: o pagamento entra sem lançamento
  const saved = (await db.sql(`select event, seq, fn::text f from app.hooks where fn::text like '%hook_ledger%'`)).rows;
  assert.equal(saved.length, 2);
  await db.sql(`delete from app.hooks where fn::text like '%hook_ledger%'`);
  const o = await place(); await approve(o);
  await rpc(w.erin, 'cancel_order', w.tA, o.order_id, 'motivo', 'sem estoque', 'full', null);
  for (const h of saved) await db.sql(`insert into app.hooks (event, seq, fn) values ($1,$2,$3::regproc)`, [h.event, h.seq, h.f]);
  const bad = await rpc(w.fin, 'finance_reconciliation', w.tA);
  assert.equal(bad.ok, false); assert.equal(bad.payments_without_sale, 1); assert.equal(bad.refunds_without_entry, 1);
  await fails(db.as(w.fin, `select public.finance_backfill($1)`, [w.tA]), 'permission denied');
  await fails(db.anon(`select public.finance_backfill($1)`, [w.tA]), 'permission denied');
  const added = (await db.svc(`select public.finance_backfill($1) as r`, [w.tA])).rows[0].r;
  assert.equal(added, 2, 'venda e devolução');
  assert.equal((await db.svc(`select public.finance_backfill($1) as r`, [w.tA])).rows[0].r, 0, 'segunda passada não duplica');
  assert.equal((await rpc(w.fin, 'finance_reconciliation', w.tA)).ok, true);
  assert.equal(await db.scalar(null, `select count(*)::int from public.system_events where event_type = 'ledger_backfill'`), 1);
  await fails(rpc(w.dave, 'finance_reconciliation', w.tA), 'forbidden');
  await fails(rpc(w.bob, 'finance_reconciliation', w.tA), 'forbidden');
});

test('relatório de vendas: concluídos, cancelados, mais vendidos, canal e modalidade; só para quem vê relatórios', async () => {
  const done = async (over) => { const o = await place(over); await approve(o); await move(w.kai, o, 'preparing'); await move(w.kai, o, 'ready'); await move(w.dave, o, 'completed'); return o; };
  await done({ items: [{ product_id: x.simple, quantity: 3 }] });
  await done({ items: [{ product_id: x.other, quantity: 1 }] });
  const cancelled = await place(); await approve(cancelled); await rpc(w.erin, 'cancel_order', w.tA, cancelled.order_id, 'motivo', 'sem estoque', 'full', null);
  const rep = await rpc(w.erin, 'sales_report', w.tA, today, today, null);
  const direct = await sum(`select count(*) from public.orders where tenant_id = $1 and status = 'completed' and local_date = $2::date`, [w.tA, today]);
  assert.equal(rep.completed_orders, direct); assert.ok(rep.completed_orders >= 2);
  assert.equal(rep.cancelled_orders, await sum(`select count(*) from public.orders where tenant_id = $1 and status = 'cancelled' and local_date = $2::date`, [w.tA, today]));
  assert.equal(rep.revenue_cents, await sum(`select sum(total_cents) from public.orders where tenant_id = $1 and status = 'completed' and local_date = $2::date`, [w.tA, today]));
  assert.equal(rep.average_ticket_cents, Math.round(rep.revenue_cents / rep.completed_orders));
  assert.equal(rep.top_products[0].name, 'Marmita Tradicional'); assert.ok(rep.top_products[0].quantity >= 3);
  assert.equal(rep.by_modality.pickup, rep.completed_orders); assert.equal(rep.by_channel.storefront, rep.completed_orders);
  assert.equal(rep.orders_by_hour.reduce((s, h) => s + h.orders, 0), rep.completed_orders);
  assert.ok((await rpc(w.fin, 'sales_report', w.tA, today, today, null)).completed_orders >= 2);                    // financeiro também vê relatórios
  await fails(rpc(w.dave, 'sales_report', w.tA, today, today, null), 'forbidden');
  await fails(rpc(w.kai, 'sales_report', w.tA, today, today, null), 'forbidden');
  await fails(rpc(w.bob, 'sales_report', w.tA, today, today, null), 'forbidden');
  await fails(rpc(w.erin, 'sales_report', w.tA, today, '2019-01-01', null), 'invalid_period');
  assert.equal((await rpc(w.erin, 'sales_report', w.tA, today, today, brSul)).completed_orders, 0);
});

test('ISOLAMENTO Fase 7: outro restaurante, atendente, cozinha, entregador e visitante não leem o financeiro', async () => {
  for (const t of ['financial_transactions', 'cash_closings']) {
    assert.equal(await db.scalar(w.bob, `select count(*)::int from public.${t}`), 0, `Bob leu ${t} do restaurante A`);
    assert.equal(await db.scalar(w.dave, `select count(*)::int from public.${t}`), 0, `o atendente leu ${t}`);
    assert.equal(await db.scalar(w.kai, `select count(*)::int from public.${t}`), 0, `a cozinha leu ${t}`);
    assert.equal(await db.scalar(w.lia, `select count(*)::int from public.${t}`), 0, `o entregador leu ${t}`);
    await fails(db.anon(`select * from public.${t}`), 'permission denied');
  }
  assert.ok(await db.scalar(w.fin, `select count(*)::int from public.financial_transactions`) > 0);
  assert.equal(await db.scalar(w.bob, `select count(*)::int from public.financial_transactions where tenant_id = $1`, [w.tA]), 0);
  await fails(db.as(w.ana, `select * from public.finance_cursors`), 'permission denied');
  await fails(db.anon(`select public.close_cash($1,$2,null)`, [w.tA, w.brA]), 'permission denied');
  await fails(db.anon(`select public.finance_summary($1,current_date,current_date,null)`, [w.tA]), 'permission denied');
  // o restaurante B tem o próprio livro-razão, vazio, e não pode lançar no do A
  await fails(rpc(w.bob, 'add_ledger_adjustment', w.tA, w.brA, 100, 'tentativa de invasão'), 'forbidden');
  await fails(rpc(w.bob, 'add_ledger_adjustment', w.tB, w.brA, 100, 'unidade de outro restaurante'), 'forbidden');
  assert.equal((await rpc(w.bob, 'finance_summary', w.tB, today, today, null)).gross_cents, 0);
});
