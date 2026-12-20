// Fase 8 · estoque, fichas técnicas e cupons (teste 19 do Documento Mestre: cupom inválido) e o isolamento entre restaurantes
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { newDb } from './helpers.mjs';
import { world, shop } from './fixtures.mjs';

let db, w, x, seq = 0, arroz, carne, farinha;
const code = re => new RegExp(re);
const ADDR = { street: 'Rua das Flores', number: '45', district: 'Centro', city: 'Curitiba', state: 'PR' };

before(async () => {
  db = await newDb();
  w = await world(db, { hours: [0, 1440] });
  x = await shop(db, w);
  arroz = await item(w.ana, 'Arroz cru', 'g', 2000, 0.8);
  carne = await item(w.ana, 'Carne moída', 'g', 1000, 4.5);
  farinha = await item(w.erin, 'Farinha de mandioca', 'g', 0);
});
after(() => db.close());

const fails = (p, re) => assert.rejects(p, e => { assert.match(e.message, new RegExp(re)); return true; });
const phone = () => `4194${String(6000000 + (++seq))}`;
const place = async (over = {}, customer) => (await db.anon(`select public.create_order('marmitas-ana', $1::jsonb) as r`, [JSON.stringify({
  modality: 'pickup', customer: customer ?? { name: 'Cliente Cupom', phone: phone() }, items: [{ product_id: x.simple, quantity: 2 }], payment_method: 'pix', ...over })])).rows[0].r;
// aprovar = a loja confirma o pedido e registra o recebimento (antes: o provedor aprovava o pagamento)
const approve = async o => { if (await db.scalar(null, `select status = 'pending_confirmation' from public.orders where id = $1`, [o.order_id])) await db.as(w.ana, `select public.transition_order($1,$2,'confirmed')`, [w.tA, o.order_id]); return db.as(w.ana, `select public.register_payment($1,$2)`, [w.tA, o.order_id]); };
const move = (uid, o, to) => db.as(uid, `select public.transition_order($1,$2,$3)`, [w.tA, o.order_id, to]);
const rpc = (uid, fn, ...args) => db.as(uid, `select public.${fn}(${args.map((_, i) => `$${i + 1}`).join(',')}) as r`, args).then(r => r.rows[0].r);
const item = (uid, name, unit, min = 0, cost = null) => db.scalar(uid, `insert into public.inventory_items (tenant_id, name, unit, min_quantity, unit_cost_cents) values ($1,$2,$3,$4,$5) returning id`, [w.tA, name, unit, min, cost]);
const balance = async (id, branch = w.brA) => Number((await db.scalar(null, `select coalesce((select quantity from public.inventory_balances where item_id = $1 and branch_id = $2), 0)`, [id, branch])));
const stock = (uid, id, kind, qty, reason = null, cost = null, branch = w.brA) => rpc(uid, 'record_stock_movement', w.tA, branch, id, kind, qty, reason, cost).then(Number);
const recipe = (uid, product, itemId, qty, option = null) => db.as(uid, `insert into public.recipe_items (tenant_id, product_id, option_id, item_id, quantity) values ($1,$2,$3,$4,$5)`, [w.tA, product, option, itemId, qty]);
const notes = (uid) => rpc(uid, 'my_notifications', w.tA, true, 50);
const mkCoupon = (uid, f) => {
  const row = { code: 'BEMVINDO10', kind: 'percent', value: 10, ...f };
  const cols = Object.keys(row);
  return db.scalar(uid, `insert into public.coupons (tenant_id, ${cols.join(', ')}) values ($1, ${cols.map((_, i) => `$${i + 2}`).join(', ')}) returning id`, [w.tA, ...cols.map(c => row[c])]);
};
const iso = (ms) => new Date(Date.now() + ms).toISOString();
const uses = (c) => rpc(w.ana, 'coupon_usage', w.tA, c);

// ───────────── estoque ─────────────
test('insumos: só quem mexe no estoque cadastra; nome único; unidade válida', async () => {
  await fails(item(w.dave, 'Intruso', 'g'), 'row-level security');
  await fails(item(w.kai, 'Intruso', 'g'), 'row-level security');
  await fails(item(w.fin, 'Intruso', 'g'), 'row-level security');
  await fails(item(w.bob, 'Intruso', 'g'), 'row-level security');
  await fails(item(w.ana, 'arroz CRU', 'g'), 'unique|duplicate');                  // mesmo nome com outra caixa
  await fails(item(w.ana, 'Sal', 'litro'), 'check');
  await fails(item(w.ana, 'Sal', 'g', -1), 'check');
  await fails(item(w.ana, '   ', 'g'), 'check');
  assert.ok(arroz && carne && farinha);
  await db.as(w.ana, `update public.inventory_items set archived_at = now() where id = $1`, [farinha]);
  assert.equal(await db.scalar(null, `select is_active from public.inventory_items where id = $1`, [farinha]), false, 'arquivar desativa');
  await item(w.ana, 'Farinha de mandioca', 'g');                                     // o nome do arquivado pode ser reutilizado
  assert.equal(await db.scalar(w.erin, `select count(*)::int from public.inventory_items where name = 'Farinha de mandioca'`), 2);
});

test('movimentos: compra, desperdício, devolução e ajuste; saldo e custo acompanham; só inclusão', async () => {
  assert.equal(await stock(w.erin, arroz, 'purchase', 10000, null, 0.9), 10000);
  assert.equal(Number(await db.scalar(null, `select unit_cost_cents from public.inventory_items where id = $1`, [arroz])), 0.9, 'a compra atualiza o custo');
  assert.equal(await stock(w.ana, arroz, 'waste', 500, 'caiu no chão'), 9500);
  assert.equal(await stock(w.ana, arroz, 'return', 200, 'devolução do fornecedor'), 9700);
  assert.equal(await stock(w.ana, arroz, 'adjustment', -100, 'sobra na contagem'), 9600);
  assert.equal(await stock(w.ana, arroz, 'adjustment', 50, 'achei um pacote'), 9650);
  const mv = (await db.sql(`select kind, quantity, balance_after from public.inventory_movements where item_id = $1 order by created_at, id`, [arroz])).rows;
  assert.deepEqual(mv.map(m => [m.kind, Number(m.quantity), Number(m.balance_after)]),
    [['purchase', 10000, 10000], ['waste', -500, 9500], ['return', 200, 9700], ['adjustment', -100, 9600], ['adjustment', 50, 9650]]);
  assert.equal(await balance(arroz), 9650);
  await fails(stock(w.ana, arroz, 'consumption', 100), 'invalid_kind');                  // baixa só pelo pedido
  await fails(stock(w.ana, arroz, 'purchase', 0), 'invalid_quantity');
  await fails(stock(w.ana, arroz, 'purchase', -5), 'invalid_quantity');
  await fails(stock(w.ana, arroz, 'waste', -5, 'sinal errado'), 'invalid_quantity');
  await fails(stock(w.ana, arroz, 'waste', 5), 'reason_required');
  await fails(stock(w.ana, arroz, 'adjustment', 5, 'x'), 'reason_required');
  await fails(stock(w.ana, arroz, 'waste', 5, 'motivo válido', 1), 'invalid_cost');
  await fails(stock(w.ana, '00000000-0000-0000-0000-000000000000', 'purchase', 1), 'item_not_found');
  for (const uid of [w.dave, w.kai, w.fin, w.bob]) await fails(stock(uid, arroz, 'purchase', 1), 'forbidden');
  await fails(rpc(w.ana, 'record_stock_movement', w.tA, w.brB, arroz, 'purchase', 1, null, null), 'forbidden');   // unidade de outro restaurante
  await fails(rpc(w.ana, 'record_stock_movement', w.tA, null, arroz, 'purchase', 1, null, null), 'forbidden');
  await fails(db.sql(`update public.inventory_movements set quantity = 1`), 'append_only');
  await fails(db.sql(`delete from public.inventory_movements`), 'append_only');
  await fails(db.as(w.ana, `insert into public.inventory_movements (tenant_id, item_id, branch_id, kind, quantity, balance_after) values ($1,$2,$3,'purchase',5,5)`, [w.tA, arroz, w.brA]), 'permission denied');
  await fails(db.as(w.ana, `update public.inventory_balances set quantity = 999999`), 'permission denied');
  await fails(db.sql(`insert into public.inventory_movements (tenant_id, item_id, branch_id, kind, quantity, balance_after) values ($1,$2,$3,'consumption',-5,5)`, [w.tA, arroz, w.brA]), 'check');   // baixa exige pedido
});

test('contagem: lança só a diferença como ajuste; igual ao saldo não gera movimento', async () => {
  const antes = await db.scalar(null, `select count(*)::int from public.inventory_movements where item_id = $1`, [carne]);
  await stock(w.ana, carne, 'purchase', 5000, null, 5);
  assert.equal(Number(await rpc(w.ana, 'set_stock_count', w.tA, w.brA, carne, 4800, 'inventário semanal')), 4800);
  const last = (await db.sql(`select kind, quantity, reason from public.inventory_movements where item_id = $1 order by created_at desc limit 1`, [carne])).rows[0];
  assert.deepEqual([last.kind, Number(last.quantity), last.reason], ['adjustment', -200, 'inventário semanal']);
  assert.equal(Number(await rpc(w.ana, 'set_stock_count', w.tA, w.brA, carne, 4800)), 4800);
  assert.equal(await db.scalar(null, `select count(*)::int from public.inventory_movements where item_id = $1`, [carne]), antes + 2);
  await fails(rpc(w.ana, 'set_stock_count', w.tA, w.brA, carne, -1), 'invalid_quantity');
  await fails(rpc(w.dave, 'set_stock_count', w.tA, w.brA, carne, 10), 'forbidden');
});

test('ficha técnica e baixa automática: consome ao iniciar o preparo, por unidade e por opção, uma única vez', async () => {
  await recipe(w.ana, x.simple, arroz, 150);
  await recipe(w.ana, x.simple, carne, 100);
  await recipe(w.ana, x.build, arroz, 120);
  await recipe(w.ana, x.build, carne, 80, x.prot.options[1]);                       // Bife leva 80 g extras de carne
  await recipe(w.ana, x.build, farinha, 20, x.sides.options[2]);                      // Farofa
  const a0 = await balance(arroz), c0 = await balance(carne);
  const o = await place({ items: [{ product_id: x.simple, quantity: 2 }, { product_id: x.build, quantity: 1, options: [x.prot.options[1], x.sides.options[0], x.sides.options[2]] }] });
  await approve(o);                                                                    // pago e confirmado
  assert.equal(await balance(arroz), a0, 'pagar não baixa o estoque');
  await move(w.kai, o, 'preparing');
  assert.equal(await balance(arroz), a0 - 2 * 150 - 120);
  assert.equal(await balance(carne), c0 - 2 * 100 - 80);
  assert.equal(await balance(farinha), -20, 'o saldo pode ficar negativo: a cozinha não para por erro de contagem');
  const mv = (await db.sql(`select kind, order_id, reason, user_id from public.inventory_movements where order_id = $1`, [o.order_id])).rows;
  assert.equal(mv.length, 3); assert.ok(mv.every(m => m.kind === 'consumption' && /^Pedido #\d+$/.test(m.reason)));
  await db.sql(`select app.hook_stock_consume($1,$2)`, [w.tA, o.order_id]);
  assert.equal(await balance(arroz), a0 - 2 * 150 - 120, 'baixa repetida do mesmo pedido não consome de novo');
  await move(w.kai, o, 'ready'); await move(w.dave, o, 'completed');
  assert.equal(await balance(arroz), a0 - 420);
  // produto sem ficha não baixa nada; pedido cancelado antes do preparo não baixa
  const semFicha = await place({ items: [{ product_id: x.other, quantity: 1 }] }); await approve(semFicha); await move(w.kai, semFicha, 'preparing');
  assert.equal(await db.scalar(null, `select count(*)::int from public.inventory_movements where order_id = $1`, [semFicha.order_id]), 0);
  const cancel = await place(); await approve(cancel); await rpc(w.erin, 'cancel_order', w.tA, cancel.order_id, 'motivo', 'cliente desistiu', 'full', null);
  assert.equal(await db.scalar(null, `select count(*)::int from public.inventory_movements where order_id = $1`, [cancel.order_id]), 0);
});

test('ficha técnica: opção tem que ser do produto, sem repetição, só do próprio restaurante', async () => {
  await fails(recipe(w.ana, x.simple, arroz, 10, x.prot.options[0]), 'recipe_option_not_of_product');
  await fails(recipe(w.ana, x.simple, arroz, 10), 'unique|duplicate');
  await fails(recipe(w.ana, x.simple, carne, 0), 'check');
  await fails(recipe(w.dave, x.other, arroz, 10), 'row-level security');
  await fails(recipe(w.kai, x.other, arroz, 10), 'row-level security');
  const bobItem = await db.scalar(w.bob, `insert into public.inventory_items (tenant_id, name, unit) values ($1,'Insumo do Bob','g') returning id`, [w.tB]);
  await fails(recipe(w.ana, x.other, bobItem, 10), 'foreign key');                   // insumo de outro restaurante
  assert.equal(await db.scalar(w.bob, `select count(*)::int from public.recipe_items`), 0);
  const r = await db.scalar(null, `select id from public.recipe_items where product_id = $1 and item_id = $2 and option_id is null`, [x.simple, carne]);
  await db.as(w.ana, `update public.recipe_items set quantity = 110 where id = $1`, [r]);
  await db.as(w.ana, `update public.recipe_items set quantity = 100 where id = $1`, [r]);
});

test('estoque baixo: avisa quem vê estoque ao cruzar o mínimo e encerra o aviso quando repõe', async () => {
  const sal = await item(w.ana, 'Sal refinado', 'g', 500);
  await stock(w.ana, sal, 'purchase', 2000);
  assert.ok(!(await notes(w.ana)).some(n => n.ref_id === sal), 'acima do mínimo não avisa');
  await stock(w.ana, sal, 'waste', 1600, 'vazou o pacote');                            // 400 ≤ 500
  const n = (await notes(w.ana)).find(i => i.ref_id === sal);
  assert.ok(n); assert.equal(n.type, 'low_stock'); assert.equal(n.title, 'Estoque baixo: Sal refinado');
  assert.ok((await notes(w.erin)).some(i => i.ref_id === sal));
  for (const uid of [w.dave, w.kai, w.fin, w.bob]) assert.ok(!(await notes(uid)).some(i => i.ref_id === sal), 'aviso de estoque chegou a quem não vê estoque');
  await stock(w.ana, sal, 'waste', 100, 'mais um pouco');                              // continua baixo: sem aviso repetido
  assert.equal((await notes(w.ana)).filter(i => i.ref_id === sal).length, 1);
  await stock(w.ana, sal, 'purchase', 3000);
  assert.ok(!(await notes(w.ana)).some(i => i.ref_id === sal), 'resolvido na reposição');
});

test('visão do estoque por unidade e custo/margem da ficha técnica', async () => {
  const ov = await rpc(w.erin, 'stock_overview', w.tA, w.brA);
  const a = ov.find(i => i.item_id === arroz);
  assert.equal(a.name, 'Arroz cru'); assert.equal(Number(a.quantity), await balance(arroz)); assert.equal(a.low, false); assert.equal(Number(a.unit_cost_cents), 0.9);
  assert.equal(ov.find(i => i.item_id === farinha) === undefined, true, 'item arquivado não aparece');
  await fails(rpc(w.dave, 'stock_overview', w.tA, w.brA), 'forbidden');
  await fails(rpc(w.bob, 'stock_overview', w.tA, w.brA), 'forbidden');
  const c = await rpc(w.erin, 'recipe_cost', w.tA, x.simple, w.brA, []);
  assert.equal(c.cost_cents, Math.round(150 * 0.9 + 100 * 5), '150 g de arroz a 0,9¢ + 100 g de carne a 5¢ (última compra)');
  assert.equal(c.price_cents, 2500); assert.equal(c.margin_cents, 2500 - c.cost_cents);
  assert.equal(c.margin_percent, Math.round(((2500 - c.cost_cents) * 100 / 2500) * 10) / 10);
  assert.equal(c.items.length, 2);
  const b = await rpc(w.erin, 'recipe_cost', w.tA, x.build, w.brA, [x.prot.options[1], x.sides.options[2]]);
  assert.equal(b.price_cents, 2200 + 500 + 150, 'preço inclui os adicionais das opções');
  assert.equal(b.items_without_cost, 1, 'a farinha ainda não tem custo informado');
  assert.equal((await rpc(w.erin, 'recipe_cost', w.tA, x.build, w.brA, [])).items.length, 1, 'sem opções, só a base');
  await fails(rpc(w.dave, 'recipe_cost', w.tA, x.simple, w.brA, []), 'forbidden');
  await fails(rpc(w.erin, 'recipe_cost', w.tA, '00000000-0000-0000-0000-000000000000', w.brA, []), 'product_not_found');
});

test('bloquear sem estoque: o produto some do cardápio e do pedido quando falta insumo, e volta na reposição', async () => {
  const frango = await item(w.ana, 'Peito de frango', 'g', 0);
  const prod = await db.scalar(w.ana, `insert into public.products (tenant_id, category_id, name, stock_mode) values ($1,$2,'Frango grelhado','block') returning id`, [w.tA, x.cat]);
  await db.as(w.ana, `select public.set_product_price($1,$2,null,3000)`, [w.tA, prod]);
  await recipe(w.ana, prod, frango, 200);
  const menu = async () => (await db.anon(`select public.store_menu('marmitas-ana') as m`)).rows[0].m;
  const entry = async () => (await menu()).categories.flatMap(c => c.products).find(p => p.id === prod);
  await fails(place({ items: [{ product_id: prod, quantity: 1 }] }), 'product_unavailable');
  const e0 = await entry();
  assert.ok(e0, 'produto esgotado continua listado, mas indisponível');
  assert.equal(e0.available, false); assert.equal(e0.unavailable_reason, 'out_of_stock');
  await stock(w.ana, frango, 'purchase', 150);                                          // ainda não cobre uma porção de 200 g
  await fails(place({ items: [{ product_id: prod, quantity: 1 }] }), 'product_unavailable');
  await stock(w.ana, frango, 'purchase', 100);                                          // 250 g
  const o = await place({ items: [{ product_id: prod, quantity: 1 }] });
  assert.equal(o.total_cents, 3000);
  const e1 = await entry(); assert.equal(e1.available, true);
  // modo desligado ignora o saldo
  await db.as(w.ana, `update public.products set stock_mode = 'off' where id = $1`, [prod]);
  await stock(w.ana, frango, 'waste', 250, 'perdeu a geladeira');
  assert.ok(await place({ items: [{ product_id: prod, quantity: 1 }] }));
  // saldo em outra unidade não ajuda esta
  await db.as(w.ana, `update public.products set stock_mode = 'block' where id = $1`, [prod]);
  await fails(place({ items: [{ product_id: prod, quantity: 1 }] }), 'product_unavailable');
  const r = await db.as(w.dave, `update public.products set stock_mode = 'off' where id = $1`, [prod]);
  assert.equal(r.affectedRows, 0, 'atendente não altera o cardápio');
  assert.equal(await db.scalar(null, `select stock_mode from public.products where id = $1`, [prod]), 'block');
});

test('plano sem estoque nem cupons (período de teste): recursos recusados, sem vazar o plano de outro restaurante', async () => {
  const trial = `(select id from public.plans where key = 'trial')`, pro = `(select id from public.plans where key = 'pro')`;
  await db.sql(`update public.subscriptions set plan_id = ${trial} where tenant_id = $1`, [w.tA]);
  await fails(item(w.ana, 'Insumo no teste', 'g'), 'plan_feature_unavailable');
  await fails(mkCoupon(w.ana, { code: 'TESTE10' }), 'plan_feature_unavailable');
  await fails(db.as(w.ana, `update public.products set stock_mode = 'block' where id = $1`, [x.simple]), 'plan_feature_unavailable');
  await fails(place({ coupon_code: 'BEMVINDO10' }), 'coupon_invalid');
  assert.equal(await db.scalar(w.ana, `select count(*)::int from public.coupons where code = 'TESTE10'`), 0);
  // quem não pertence ao restaurante recebe o erro de acesso, não o do plano
  await fails(db.as(w.bob, `insert into public.coupons (tenant_id, code, kind, value) values ($1,'INVASOR10','percent',10)`, [w.tA]), 'row-level security');
  await db.sql(`update public.subscriptions set plan_id = ${pro} where tenant_id = $1`, [w.tA]);
  assert.ok(await item(w.ana, 'Insumo no pro', 'g'));
});

// ───────────── cupons ─────────────
test('criar cupom: só quem gerencia; código normalizado; regras de valor, período e canal', async () => {
  const id = await mkCoupon(w.ana, { code: ' bemvindo10 ', description: '10% na primeira compra' });
  assert.equal(await db.scalar(null, `select code from public.coupons where id = $1`, [id]), 'BEMVINDO10');
  await fails(mkCoupon(w.erin, { code: 'bemvindo10' }), 'unique|duplicate');
  for (const uid of [w.dave, w.kai, w.fin, w.lia]) await fails(mkCoupon(uid, { code: 'OUTRO10' }), 'row-level security');
  await fails(mkCoupon(w.ana, { code: 'AB' }), 'check');
  await fails(mkCoupon(w.ana, { code: 'COM ESPACO' }), 'check');
  await fails(mkCoupon(w.ana, { code: 'MAIS100', value: 101 }), 'check');
  await fails(mkCoupon(w.ana, { code: 'ZERO', value: 0 }), 'check');
  await fails(mkCoupon(w.ana, { code: 'FIXO5', kind: 'fixed', value: 500, max_discount_cents: 300 }), 'check');       // teto só vale para percentual
  await fails(mkCoupon(w.ana, { code: 'PERIODO', starts_at: iso(7200e3), ends_at: iso(3600e3) }), 'check');
  await fails(mkCoupon(w.ana, { code: 'CANAL', channels: ['loja'] }), 'check');
  await fails(mkCoupon(w.ana, { code: 'VAZIO', channels: [] }), 'check');
  await fails(mkCoupon(w.ana, { code: 'TIPO', kind: 'brinde' }), 'check');
  await fails(db.as(w.ana, `update public.coupons set code = 'OUTROCODIGO' where id = $1`, [id]), 'coupon_code_immutable');
  await fails(db.as(w.ana, `delete from public.coupons where id = $1`, [id]), 'permission denied');
  await fails(db.sql(`delete from public.coupons where id = $1`, [id]), 'coupon_delete_forbidden');
  assert.equal(await db.scalar(w.bob, `select count(*)::int from public.coupons`), 0);
  const igual = await db.scalar(w.bob, `insert into public.coupons (tenant_id, code, kind, value) values ($1,'BEMVINDO10','percent',50) returning id`, [w.tB]);
  assert.ok(igual, 'o mesmo código em outro restaurante é outro cupom');
});

test('desconto no pedido: percentual, teto, valor fixo, mínimo; a taxa de entrega não é descontada', async () => {
  const pct = await mkCoupon(w.ana, { code: 'DEZ', kind: 'percent', value: 10 });
  const o = await place({ coupon_code: 'dez' });                                       // caixa não importa
  assert.deepEqual([o.subtotal_cents, o.discount_cents, o.total_cents], [5000, 500, 4500]);
  const row = (await db.sql(`select coupon_id, discount_cents from public.orders where id = $1`, [o.order_id])).rows[0];
  assert.equal(row.coupon_id, pct); assert.equal(Number(row.discount_cents), 500);
  const del = await place({ coupon_code: 'DEZ', modality: 'delivery', address: ADDR });
  assert.deepEqual([del.discount_cents, del.delivery_fee_cents, del.total_cents], [500, 600, 5100]);
  await mkCoupon(w.ana, { code: 'TETO', kind: 'percent', value: 50, max_discount_cents: 800 });
  assert.equal((await place({ coupon_code: 'TETO' })).discount_cents, 800, 'metade de 5000 seria 2500; o teto manda');
  await mkCoupon(w.ana, { code: 'CINCO', kind: 'fixed', value: 500 });
  assert.equal((await place({ coupon_code: 'CINCO' })).total_cents, 4500);
  await mkCoupon(w.ana, { code: 'GRANDE', kind: 'fixed', value: 9000 });
  await fails(place({ items: [{ product_id: x.simple, quantity: 1 }], coupon_code: 'GRANDE' }), 'invalid_total');       // cupom não zera um pedido sem taxa
  const gd = await place({ items: [{ product_id: x.simple, quantity: 1 }], coupon_code: 'GRANDE', modality: 'delivery', address: ADDR });
  assert.deepEqual([gd.discount_cents, gd.total_cents], [2500, 600], 'o desconto nunca passa do subtotal; sobra a taxa de entrega');
  await mkCoupon(w.ana, { code: 'MINIMO', kind: 'fixed', value: 300, min_order_cents: 6000 });
  await fails(place({ coupon_code: 'MINIMO' }), 'coupon_invalid');
  assert.equal((await place({ items: [{ product_id: x.simple, quantity: 3 }], coupon_code: 'MINIMO' })).discount_cents, 300);
  // preço confirmado pelo cliente considera o desconto
  await fails(place({ coupon_code: 'DEZ', expected_total_cents: 5000 }), 'price_changed');
  assert.equal((await place({ coupon_code: 'DEZ', expected_total_cents: 4500 })).total_cents, 4500);
});

test('cupom inválido (teste 19): recusado com o motivo: inexistente, inativo, fora do período, canal e restaurante errado', async () => {
  const reason = async (over, expected) => {
    await assert.rejects(place(over), e => { assert.match(e.message, /coupon_invalid/); assert.match(e.detail, new RegExp(`"reason": "${expected}"`)); return true; });
  };
  await reason({ coupon_code: 'NAOEXISTE' }, 'not_found');
  const off = await mkCoupon(w.ana, { code: 'DESLIGADO' }); await db.as(w.ana, `update public.coupons set is_active = false where id = $1`, [off]);
  await reason({ coupon_code: 'DESLIGADO' }, 'inactive');
  await mkCoupon(w.ana, { code: 'FUTURO', starts_at: iso(3600e3) }); await reason({ coupon_code: 'FUTURO' }, 'not_started');
  await mkCoupon(w.ana, { code: 'VENCIDO', starts_at: iso(-7200e3), ends_at: iso(-3600e3) }); await reason({ coupon_code: 'VENCIDO' }, 'expired');
  await mkCoupon(w.ana, { code: 'SOBALCAO', channels: ['counter'] }); await reason({ coupon_code: 'SOBALCAO' }, 'channel');
  const arquivado = await mkCoupon(w.ana, { code: 'ARQUIVADO' }); await db.as(w.ana, `update public.coupons set archived_at = now() where id = $1`, [arquivado]);
  await reason({ coupon_code: 'ARQUIVADO' }, 'inactive');
  await db.as(w.bob, `insert into public.coupons (tenant_id, code, kind, value) values ($1,'SOBOB','percent',90)`, [w.tB]);
  await reason({ coupon_code: 'SOBOB' }, 'not_found');                                   // cupom de outro restaurante não existe aqui
  assert.ok(await place({ coupon_code: '   ' }), 'código em branco = sem cupom');
});

test('cupom por produto: o desconto incide só sobre os itens elegíveis', async () => {
  const c = await mkCoupon(w.ana, { code: 'SOMARMITA', kind: 'percent', value: 20 });
  await db.as(w.ana, `insert into public.coupon_products (tenant_id, coupon_id, product_id) values ($1,$2,$3)`, [w.tA, c, x.other]);
  await fails(place({ items: [{ product_id: x.simple, quantity: 2 }], coupon_code: 'SOMARMITA' }), 'coupon_invalid');          // nenhum item elegível
  const o = await place({ items: [{ product_id: x.simple, quantity: 2 }, { product_id: x.other, quantity: 1 }], coupon_code: 'SOMARMITA' });
  assert.equal(o.subtotal_cents, 5000 + 1800);
  assert.equal(o.discount_cents, 360, '20% de 1800, só do produto elegível');
  await fails(db.as(w.ana, `insert into public.coupon_products (tenant_id, coupon_id, product_id) values ($1,$2,$3)`, [w.tA, c, '00000000-0000-0000-0000-000000000000']), 'foreign key');
  await fails(db.as(w.dave, `insert into public.coupon_products (tenant_id, coupon_id, product_id) values ($1,$2,$3)`, [w.tA, c, x.simple]), 'row-level security');
});

test('limite de usos: a reserva nasce com o pedido; cancelar antes de pagar devolve o uso', async () => {
  const c = await mkCoupon(w.ana, { code: 'DOISUSOS', kind: 'fixed', value: 200, max_uses: 2 });
  const a = await place({ coupon_code: 'DOISUSOS' }); const b = await place({ coupon_code: 'DOISUSOS' });
  assert.deepEqual([(await uses(c)).reserved, (await uses(c)).remaining], [2, 0], 'pedidos ainda sem pagar já seguram o uso');
  await assert.rejects(place({ coupon_code: 'DOISUSOS' }), e => { assert.match(e.message, /coupon_invalid/); assert.match(e.detail, /exhausted/); return true; });
  assert.equal(await db.scalar(null, `select count(*)::int from public.orders where coupon_id = $1`, [c]), 2, 'o pedido recusado não deixou rastro');
  await rpc(w.dave, 'cancel_order', w.tA, a.order_id, 'motivo', 'desistiu', 'full', null);          // cancelado sem pagar
  const u = await uses(c); assert.deepEqual([u.reserved, u.released, u.remaining], [1, 1, 1]);
  assert.ok(await place({ coupon_code: 'DOISUSOS' }), 'o uso devolvido pode ser aproveitado');
  void b;
});

test('limite por cliente e primeira compra', async () => {
  const c = await mkCoupon(w.ana, { code: 'UMPORPESSOA', kind: 'fixed', value: 100, max_uses_per_customer: 1 });
  const me = { name: 'Fiel Cliente', phone: phone() };
  await place({ coupon_code: 'UMPORPESSOA' }, me);
  await assert.rejects(place({ coupon_code: 'UMPORPESSOA' }, me), e => { assert.match(e.detail, /customer_limit/); return true; });
  assert.ok(await place({ coupon_code: 'UMPORPESSOA' }, { name: 'Outra Pessoa', phone: phone() }), 'outro cliente usa normalmente');
  await mkCoupon(w.ana, { code: 'PRIMEIRA', kind: 'percent', value: 15, first_order_only: true });
  const novo = { name: 'Cliente Novo', phone: phone() };
  const p1 = await place({ coupon_code: 'PRIMEIRA' }, novo);
  assert.equal(p1.discount_cents, 750);
  await approve(p1);                                                                        // agora já comprou
  await assert.rejects(place({ coupon_code: 'PRIMEIRA' }, novo), e => { assert.match(e.detail, /first_order_only/); return true; });
  void c;
});

test('ciclo do uso: reservado → usado quando a loja confirma → devolvido se cancelar antes do preparo; depois do preparo fica usado', async () => {
  const c = await mkCoupon(w.ana, { code: 'CICLO', kind: 'fixed', value: 300 });
  const st = async (o) => (await db.sql(`select status from public.coupon_redemptions where order_id = $1`, [o.order_id])).rows[0].status;
  const o1 = await place({ coupon_code: 'CICLO' });
  assert.equal(await st(o1), 'reserved');
  await approve(o1);
  assert.equal(await st(o1), 'redeemed');
  assert.equal(Number((await db.sql(`select discount_cents from public.coupon_redemptions where order_id = $1`, [o1.order_id])).rows[0].discount_cents), 300);
  await rpc(w.erin, 'cancel_order', w.tA, o1.order_id, 'motivo', 'cliente ligou cancelando', 'full', null);   // pago, ainda confirmado
  assert.equal(await st(o1), 'released', 'cancelou antes do preparo: o uso volta');
  const o2 = await place({ coupon_code: 'CICLO' }); await approve(o2); await move(w.kai, o2, 'preparing');
  await rpc(w.erin, 'cancel_order', w.tA, o2.order_id, 'motivo', 'falta de insumo', 'full', null);
  assert.equal(await st(o2), 'redeemed', 'a cozinha já começou: o desconto foi consumido');
  const o3 = await place({ coupon_code: 'CICLO' });                                         // a loja não confirma até o prazo vencer
  await db.sql(`alter table public.orders disable trigger orders_guard`);
  await db.sql(`update public.orders set created_at = now() - interval '3 hours' where id = $1`, [o3.order_id]);
  await db.sql(`alter table public.orders enable trigger orders_guard`);
  await db.svc(`select public.expire_unconfirmed_orders(200)`);
  assert.equal(await st(o3), 'released');
  const u = await uses(c);
  assert.deepEqual([u.reserved, u.redeemed, u.released, u.discount_cents], [0, 1, 2, 300]);
  // pedido cancelado não volta: confirmar de novo é recusado e o uso continua devolvido
  await assert.rejects(db.as(w.ana, `select public.transition_order($1,$2,'confirmed')`, [w.tA, o3.order_id]), /invalid_transition/);
  assert.equal(await st(o3), 'released');
});

test('cupom em uso não muda de valor; dá para encerrar, mas não reduzir abaixo do que já foi usado', async () => {
  const c = await mkCoupon(w.ana, { code: 'TRAVADO', kind: 'percent', value: 10, max_uses: 5 });
  await db.as(w.ana, `update public.coupons set value = 20 where id = $1`, [c]);                  // ainda não usado: pode mudar
  await place({ coupon_code: 'TRAVADO' }); await place({ coupon_code: 'TRAVADO' });
  await fails(db.as(w.ana, `update public.coupons set value = 50 where id = $1`, [c]), 'coupon_in_use');
  await fails(db.as(w.ana, `update public.coupons set kind = 'fixed' where id = $1`, [c]), 'coupon_in_use');
  await fails(db.as(w.ana, `update public.coupons set min_order_cents = 9000 where id = $1`, [c]), 'coupon_in_use');
  await fails(db.as(w.ana, `update public.coupons set max_uses = 1 where id = $1`, [c]), 'max_uses_below_used');
  await db.as(w.ana, `update public.coupons set max_uses = 2, ends_at = now() + interval '1 day', description = 'agora só 2' where id = $1`, [c]);
  await fails(place({ coupon_code: 'TRAVADO' }), 'coupon_invalid');
  await db.as(w.ana, `update public.coupons set is_active = false where id = $1`, [c]);
  assert.equal((await uses(c)).remaining, 0);
});

test('registro de usos é protegido: sem escrita direta, sem exclusão, identidade imutável', async () => {
  const c = await mkCoupon(w.ana, { code: 'PROTEGIDO', kind: 'fixed', value: 100 });
  const o = await place({ coupon_code: 'PROTEGIDO' });
  const id = await db.scalar(null, `select id from public.coupon_redemptions where order_id = $1`, [o.order_id]);
  await fails(db.as(w.ana, `update public.coupon_redemptions set status = 'released', released_at = now() where id = $1`, [id]), 'permission denied');
  await fails(db.as(w.ana, `delete from public.coupon_redemptions where id = $1`, [id]), 'permission denied');
  await fails(db.svc(`update public.coupon_redemptions set status = 'redeemed', redeemed_at = now() where id = $1`, [id]), 'redemption_via_function_only');
  await fails(db.sql(`delete from public.coupon_redemptions where id = $1`, [id]), 'block|delete|immutable|forbidden|append');
  await fails(db.sql(`update public.coupon_redemptions set discount_cents = 1 where id = $1`, [id]), 'redemption_identity_immutable');
  await fails(db.as(w.ana, `insert into public.coupon_redemptions (tenant_id, coupon_id, order_id, discount_cents) values ($1,$2,$3,100)`, [w.tA, c, o.order_id]), 'permission denied');
  await rpc(w.dave, 'cancel_order', w.tA, o.order_id, 'motivo', 'desistiu', 'full', null);
  await fails(db.sql(`update public.coupon_redemptions set status = 'reserved', released_at = null where id = $1`, [id]), 'redemption_released');   // devolvido não reabre
});

test('ISOLAMENTO Fase 8: estoque e cupons ficam restritos a quem gerencia, e a cada restaurante', async () => {
  for (const t of ['inventory_items', 'inventory_balances', 'inventory_movements', 'recipe_items', 'coupons', 'coupon_products', 'coupon_redemptions']) {
    assert.equal(await db.scalar(w.bob, `select count(*)::int from public.${t} where tenant_id = $1`, [w.tA]), 0, `Bob leu ${t} do restaurante A`);
    assert.equal(await db.scalar(w.dave, `select count(*)::int from public.${t}`), 0, `o atendente leu ${t}`);
    assert.equal(await db.scalar(w.kai, `select count(*)::int from public.${t}`), 0, `a cozinha leu ${t}`);
    assert.equal(await db.scalar(w.fin, `select count(*)::int from public.${t}`), 0, `o financeiro leu ${t}`);
    await fails(db.anon(`select * from public.${t}`), 'permission denied');
  }
  assert.ok(await db.scalar(w.erin, `select count(*)::int from public.coupons`) > 0);
  assert.ok(await db.scalar(w.erin, `select count(*)::int from public.inventory_movements`) > 0);
  await fails(rpc(w.bob, 'coupon_usage', w.tA, (await db.scalar(null, `select id from public.coupons where tenant_id = $1 limit 1`, [w.tA]))), 'forbidden');
  await fails(rpc(w.dave, 'coupon_usage', w.tA, (await db.scalar(null, `select id from public.coupons where tenant_id = $1 limit 1`, [w.tA]))), 'forbidden');
  await fails(db.anon(`select public.record_stock_movement($1,$2,$3,'purchase',1,null,null)`, [w.tA, w.brA, arroz]), 'permission denied');
  assert.equal(await db.scalar(w.bob, `select count(*)::int from public.coupons`), 2, 'Bob vê só os dois cupons do próprio restaurante');
  // atendente vinculado só a outra unidade continua sem acesso; gerente de uma unidade só mexe no estoque dela
  const brN = await db.scalar(w.ana, `insert into public.branches (tenant_id, name) values ($1,'Filial Norte') returning id`, [w.tA]);
  const gerN = await db.user('gerente-norte');
  await db.as(w.ana, `select public.add_member($1,$2,'manager',$3)`, [w.tA, gerN, brN]);
  await fails(rpc(gerN, 'record_stock_movement', w.tA, w.brA, arroz, 'purchase', 1, null, null), 'forbidden');
  assert.equal(Number(await rpc(gerN, 'record_stock_movement', w.tA, brN, arroz, 'purchase', 70, null, null)), 70, 'cada unidade tem o próprio saldo');
  assert.equal(await balance(arroz, brN), 70);
  assert.equal(await db.scalar(gerN, `select count(*)::int from public.inventory_balances where branch_id = $1`, [w.brA]), 0);
});
