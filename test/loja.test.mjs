// Vitrine do cliente: regras do carrinho (puras), o que a loja informa (store_info), a cotação que não grava nada (store_quote)
// e o caminho inteiro do cliente (pedir, pagar, acompanhar, cancelar) falando com o banco como visitante, do mesmo jeito que a tela faz.
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { bootDemo } from '../panel/dev/node-boot.mjs';
import * as C from '../panel/js/loja/cart.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const SLUG = 'marmitaria-da-ana';
let d, api, demo, U, anon, svc;

const code = async p => { try { await p; return null; } catch (e) { return e.code ?? e.message; } };
const detail = async p => { try { await p; return null; } catch (e) { return { code: e.code, ...e.detail }; } };
const counts = async () => (await d.driver.sql(`select (select count(*) from public.orders)::int orders, (select count(*) from public.customers)::int customers,
  (select coalesce(sum(last_number),0) from public.order_sequences)::int seq, (select count(*) from public.audit_logs)::int audit,
  (select count(*) from public.coupon_redemptions)::int redemptions, (select count(*) from public.payments)::int payments`)).rows[0];

before(async () => {
  d = await bootDemo(); ({ api, demo } = d); U = demo.users; anon = api.anon(); svc = api.service();
});
after(async () => { await d?.close(); });

const menuOf = async slug => C.indexMenu(await anon.rpc('store_menu', { slug }));
const byName = (idx, name) => [...idx.values()].find(p => p.name === name);

// ───────────── regras puras do carrinho ─────────────
const monte = {
  id: 'p1', name: 'Monte', price_cents: 2200, available: true,
  groups: [
    { id: 'g1', name: 'Proteína', min: 1, max: 1, options: [{ id: 'o1', name: 'Frango', price_delta_cents: 0, available: true, default: false }, { id: 'o2', name: 'Bife', price_delta_cents: 500, available: true }, { id: 'o3', name: 'Peixe', price_delta_cents: 600, available: false }] },
    { id: 'g2', name: 'Acompanhamentos', min: 0, max: 2, options: [{ id: 'o4', name: 'Arroz', price_delta_cents: 0, available: true, default: true }, { id: 'o5', name: 'Farofa', price_delta_cents: 150, available: true, default: true }, { id: 'o6', name: 'Salada', price_delta_cents: 0, available: true, default: true }] },
  ],
};

test('carrinho: opções, preço da unidade, «a partir de» e conferência das escolhas', () => {
  assert.deepEqual(C.defaultSelection(monte), ['o4', 'o5'], 'respeita o máximo do grupo (3 padrões, máximo 2)');
  assert.equal(C.unitPrice(monte, ['o2', 'o5']), 2200 + 500 + 150);
  assert.equal(C.fromPrice(monte), 2200, 'a mais barata das obrigatórias custa 0');
  assert.equal(C.fromPrice({ ...monte, groups: [{ ...monte.groups[0], options: [{ id: 'x', price_delta_cents: 300, available: true }, { id: 'y', price_delta_cents: 500, available: true }] }] }), 2500);
  assert.equal(C.fromPrice({ id: 'q', price_cents: 900, groups: [] }), 900);

  const ok = C.checkChoices(monte, ['o2', 'o4']); assert.equal(ok.ok, true);
  const falta = C.checkChoices(monte, ['o4']); assert.deepEqual(falta.problems.map(p => [p.kind, p.group]), [['min', 'Proteína']]);
  assert.equal(C.checkChoices(monte, ['o2', 'o4', 'o5', 'o6']).problems[0].kind, 'max');
  assert.equal(C.checkChoices(monte, ['o3']).problems.some(p => p.kind === 'unavailable'), true, 'opção esgotada');
  assert.equal(C.checkChoices(monte, ['o1', 'zzz']).problems.some(p => p.kind === 'invalid'), true, 'opção de outro produto');
  assert.equal(C.groupRule(monte.groups[0]), 'Escolha 1');
  assert.equal(C.groupRule(monte.groups[1]), 'Escolha até 2 (opcional)');
  assert.equal(C.groupRule({ min: 2, max: 2 }), 'Escolha 2');
  assert.equal(C.groupRule({ min: 1, max: 3 }), 'Escolha de 1 a 3');
});

test('carrinho: linhas iguais se juntam, quantidade tem teto e some ao zerar', () => {
  let l = C.addLine([], { productId: 'p1', optionIds: ['o1', 'o4'], notes: ' Sem sal ' });
  l = C.addLine(l, { productId: 'p1', optionIds: ['o4', 'o1'], notes: 'sem SAL' });
  assert.equal(l.length, 1, 'mesma escolha em outra ordem e com a observação em maiúscula é a mesma linha');
  assert.equal(l[0].qty, 2); assert.equal(l[0].notes, 'Sem sal');
  l = C.addLine(l, { productId: 'p1', optionIds: ['o2'], qty: 3 }); assert.equal(l.length, 2);
  assert.equal(C.setQty(l, l[0].key, 99)[0].qty, 50);
  assert.equal(C.setQty(l, l[0].key, 0).length, 1);
  assert.equal(C.removeLine(l, l[1].key).length, 1);

  const idx = new Map([['p1', monte]]);
  const s = C.summarize(C.addLine([], { productId: 'p1', optionIds: ['o2', 'o4'], qty: 2 }), idx);
  assert.equal(s.count, 2); assert.equal(s.subtotal, 2 * (2200 + 500)); assert.equal(s.problems.length, 0);
  assert.deepEqual(s.lines[0].optionNames.sort(), ['Arroz', 'Bife']);
  const gone = C.summarize(C.addLine([], { productId: 'sumiu' }), idx);
  assert.equal(gone.problems[0].reason, 'Não está mais no cardápio'); assert.equal(gone.subtotal, 0);
  const off = C.summarize(C.addLine([], { productId: 'p1', optionIds: ['o1'] }), new Map([['p1', { ...monte, available: false }]]));
  assert.equal(off.problems[0].reason, 'Indisponível agora');
  const miss = C.summarize(C.addLine([], { productId: 'p1' }), idx); assert.equal(miss.problems[0].reason, 'Faltam escolhas');
});

test('carrinho: o pedido que sai da tela só leva o que o banco pede', () => {
  const lines = C.addLine([], { productId: 'p1', optionIds: ['o1'], notes: 'sem cebola', qty: 2 });
  const pk = C.buildPayload({ branchId: 'b1', modality: 'pickup', method: 'pix', customer: { name: ' Ana ', phone: '(41) 99999-0000', email: '' }, address: { street: 'não vai' }, notes: '  ', coupon: ' bemvindo10 ', lines, consent: { whatsapp: true }, checkoutToken: 't1', expectedTotal: 5000 });
  assert.equal(pk.address, undefined, 'retirada não leva endereço');
  assert.equal(pk.coupon_code, 'BEMVINDO10'); assert.equal(pk.notes, undefined); assert.equal(pk.customer.email, undefined); assert.equal(pk.customer.name, 'Ana');
  assert.deepEqual(pk.consent, { whatsapp: true, marketing: false });
  assert.deepEqual(pk.items, [{ product_id: 'p1', quantity: 2, options: ['o1'], notes: 'sem cebola' }]);
  assert.equal(pk.checkout_token, 't1'); assert.equal(pk.expected_total_cents, 5000);
  const dl = C.buildPayload({ modality: 'delivery', method: 'credit_card', customer: { name: 'B', phone: '1' }, address: { street: ' Rua A ', number: '', district: 'Centro', city: 'Curitiba', state: 'PR' }, lines });
  assert.deepEqual(dl.address, { street: 'Rua A', district: 'Centro', city: 'Curitiba', state: 'PR' }, 'campos vazios não vão');
  assert.equal(dl.checkout_token, undefined); assert.equal(dl.coupon_code, undefined);
});

test('carrinho: telefone, horários, etapas do pedido e mensagens de erro', () => {
  assert.equal(C.maskPhone('41988776655'), '(41) 98877-6655'); assert.equal(C.maskPhone('4133445566'), '(41) 3344-5566'); assert.equal(C.maskPhone('419'), '(41) 9');
  assert.equal(C.phoneDigits('+55 (41) 98877-6655'), '41988776655'); assert.equal(C.phoneOk('(41) 98877-6655'), true); assert.equal(C.phoneOk('98877-6655'), false);

  const todos = Array.from({ length: 7 }, (_, i) => ({ weekday: i, opens_min: 0, closes_min: 1440 }));
  assert.equal(C.hoursSummary(todos), 'Todos os dias, 24 horas');
  const util = [1, 2, 3, 4, 5].map(i => ({ weekday: i, opens_min: 660, closes_min: 900 })).concat([{ weekday: 6, opens_min: 660, closes_min: 840 }]);
  assert.equal(C.hoursSummary(util), 'seg a sex 11:00–15:00 · sáb 11:00–14:00');
  assert.equal(C.hoursSummary([{ weekday: 1, opens_min: 660, closes_min: 840 }, { weekday: 1, opens_min: 1080, closes_min: 1380 }]), 'seg 11:00–14:00 e 18:00–23:00');
  assert.equal(C.hoursSummary([]), '');

  assert.deepEqual(C.progressSteps('delivery').map(s => s[1]), ['Confirmado', 'Em preparo', 'A caminho', 'Entregue']);
  assert.deepEqual(['pending_payment', 'confirmed', 'preparing', 'ready', 'out_for_delivery', 'completed'].map(s => C.progressIndex(s, 'delivery')), [-1, 0, 1, 1, 2, 3]);
  assert.deepEqual(['pending_payment', 'confirmed', 'preparing', 'ready', 'completed'].map(s => C.progressIndex(s, 'pickup')), [-1, 0, 1, 2, 3]);
  assert.equal(C.customerStatus('ready', 'pickup'), 'Pronto para retirar'); assert.equal(C.customerStatus('completed', 'delivery'), 'Entregue');
  assert.equal(C.countdown(14 * 60000 + 5000), '14:05'); assert.equal(C.countdown(-5), '00:00');

  assert.match(C.storeError({ code: 'coupon_invalid', detail: { reason: 'expired' } }), /venceu/);
  assert.match(C.storeError({ code: 'coupon_invalid', detail: { reason: 'min_order', min_order_cents: 6000 } }), /R\$\s?60,00/);
  assert.match(C.storeError({ code: 'below_minimum', detail: { min_order_cents: 3000 } }), /R\$\s?30,00/);
  assert.match(C.storeError({ code: 'delivery_unavailable', detail: { reason: 'district_not_served' } }), /bairro/);
  assert.match(C.storeError({ code: 'delivery_unavailable', detail: { reason: 'below_zone_minimum', min_order_cents: 4000 } }), /R\$\s?40,00/);
  // abuso da vitrine (0020): quem não fez os pedidos é orientado a ligar; ninguém lê «você já tem pedidos» sem ter feito
  assert.match(C.storeError({ code: 'too_many_pending_orders' }), /ligue para a loja/);
  assert.doesNotMatch(C.storeError({ code: 'too_many_pending_orders' }), /Você já tem/);
  assert.match(C.storeError({ code: 'storefront_busy' }), /alguns minutos.*ligue para a loja/);
  assert.match(C.storeError({ code: 'customer_anonymized' }), /apagados/);
  assert.match(C.storeError({ code: 'too_many_requests' }), /vários pedidos/);
  assert.match(C.storeError({ code: 'too_many_changes' }), /várias vezes/);
  assert.match(C.storeError({ code: 'xyz_desconhecido' }), /Tente de novo/, 'erro novo nunca vaza código técnico');
  assert.doesNotMatch(C.storeError({ code: 'xyz_desconhecido' }), /xyz/);
});

// ───────────── o que a loja informa ─────────────
test('store_info: modalidades e formas de pagamento reais, sem expor o que o cliente não pode usar', async () => {
  const i = await anon.rpc('store_info', { slug: SLUG });
  assert.deepEqual(i.modalities, ['delivery', 'pickup']); assert.deepEqual(i.payment_methods, ['cash', 'pix', 'credit_card', 'debit_card']);
  assert.equal(i.prep_time_min, 40); assert.equal(i.delivery_time_min, 30);
  assert.equal(i.branches[0].street, 'Rua das Flores'); assert.equal(i.name, 'Marmitaria da Ana');
  for (const k of ['slug', 'name', 'description', 'min_order_cents', 'paused', 'open', 'branches', 'hours', 'contact_phone']) assert.ok(k in i, `store_info perdeu «${k}»`);

  const ana = api.as(U.ana);
  try {
    await ana.update('tenant_settings', { modalities_enabled: ['pickup', 'dine_in'] }, {});
    assert.deepEqual((await anon.rpc('store_info', { slug: SLUG })).modalities, ['pickup'], 'consumo no local não existe na vitrine');
    await d.driver.sql(`update public.tenant_settings set payment_methods_enabled = array['pix','cash'] where tenant_id = $1`, [demo.tenantA]);
    assert.deepEqual((await anon.rpc('store_info', { slug: SLUG })).payment_methods, ['cash', 'pix'], 'só as formas que a loja aceita na entrega ou na retirada');
  } finally {
    await d.driver.sql(`update public.tenant_settings set modalities_enabled = array['delivery','pickup','dine_in'] where tenant_id = $1`, [demo.tenantA]);
    await d.driver.sql(`update public.tenant_settings set payment_methods_enabled = array['cash','pix','credit_card','debit_card'] where tenant_id = $1`, [demo.tenantA]);
  }
  assert.deepEqual((await anon.rpc('store_info', { slug: SLUG })).payment_methods, ['cash', 'pix', 'credit_card', 'debit_card']);
  assert.equal(await anon.rpc('store_info', { slug: 'nao-existe' }), null);
});

// ───────────── cotação ─────────────
test('store_quote: dá o mesmo total do pedido de verdade e não grava nada', async () => {
  const idx = await menuOf(SLUG); const trad = byName(idx, 'Marmita Tradicional');
  const base = { modality: 'delivery', payment_method: 'pix', branch_id: demo.branchA, items: [{ product_id: trad.id, quantity: 2 }], address: { street: 'Rua X', district: 'Centro', city: 'Curitiba', state: 'PR' } };

  const before = await counts();
  const q1 = await anon.rpc('store_quote', { slug: SLUG, in: base });
  assert.deepEqual({ s: q1.subtotal_cents, d: q1.discount_cents, f: q1.delivery_fee_cents, t: q1.total_cents }, { s: 5000, d: 0, f: 600, t: 5600 });
  const q2 = await anon.rpc('store_quote', { slug: SLUG, in: { ...base, coupon_code: 'bemvindo10' } });
  assert.deepEqual({ d: q2.discount_cents, t: q2.total_cents, c: q2.coupon_code }, { d: 500, t: 5100, c: 'BEMVINDO10' });
  const q3 = await anon.rpc('store_quote', { slug: SLUG, in: { ...base, address: { ...base.address, district: 'Portão' } } });
  assert.equal(q3.delivery_fee_cents, 1400, 'a taxa segue o bairro');
  const q4 = await anon.rpc('store_quote', { slug: SLUG, in: { ...base, items: [{ product_id: trad.id, quantity: 4 }] } });
  assert.equal(q4.delivery_fee_cents, 0, 'Centro acima de R$ 80 não paga entrega');
  assert.deepEqual(await counts(), before, 'cotar não cria pedido, cliente, número, pagamento, uso de cupom nem auditoria');

  const real = await anon.rpc('create_order', { slug: SLUG, in: { ...base, coupon_code: 'BEMVINDO10', customer: { name: 'Cota Real', phone: '41977776666' }, policy_version: 'demo-v0' } });
  assert.equal(real.total_cents, q2.total_cents); assert.equal(real.discount_cents, q2.discount_cents); assert.equal(real.delivery_fee_cents, q2.delivery_fee_cents);
  const after = await counts(); assert.equal(after.orders, before.orders + 1); assert.equal(after.seq, before.seq + 1, 'só o pedido de verdade gasta número');

  // cotar de novo, agora com os dados do cliente que já comprou: o «primeiro pedido» só vale até pagar
  const again = await anon.rpc('store_quote', { slug: SLUG, in: { ...base, coupon_code: 'BEMVINDO10', customer: { name: 'Cota Real', phone: '41977776666' }, checkout_token: 'qualquer' } });
  assert.equal(again.total_cents, 5100, 'checkout_token é ignorado: cotar nunca devolve um pedido já feito');
  assert.equal((await counts()).orders, after.orders);
});

test('store_quote: recusa pelos mesmos motivos do pedido, com o mesmo código', async () => {
  const idx = await menuOf(SLUG); const trad = byName(idx, 'Marmita Tradicional'); const monteP = byName(idx, 'Monte a sua marmita');
  const base = { modality: 'delivery', payment_method: 'pix', branch_id: demo.branchA, items: [{ product_id: trad.id, quantity: 1 }], address: { street: 'Rua X', district: 'Centro', city: 'Curitiba', state: 'PR' } };
  const q = x => anon.rpc('store_quote', { slug: SLUG, in: x });
  const before = await counts();

  assert.deepEqual(await detail(q({ ...base, coupon_code: 'NAOEXISTE' })), { code: 'coupon_invalid', reason: 'not_found' });
  assert.equal((await detail(q({ ...base, coupon_code: 'MARMITA5' }))).reason, 'min_order', 'R$ 5 só a partir de R$ 60');
  assert.equal((await detail(q({ ...base, address: { ...base.address, district: 'Marte' } }))).code, 'delivery_unavailable');
  assert.equal(await code(q({ ...base, items: [] })), 'empty_cart');
  assert.equal(await code(q({ ...base, modality: 'dine_in' })), 'invalid_modality');
  assert.notEqual(await code(q({ ...base, payment_method: 'boleto' })), null, 'forma de pagamento que a loja não tem');
  assert.equal(await code(q({ ...base, items: [{ product_id: monteP.id, quantity: 1 }] })), 'option_group_min', 'falta a proteína obrigatória');
  assert.equal(await code(q({ ...base, items: [{ product_id: trad.id, quantity: 0 }] })), 'invalid_quantity');
  assert.equal(await code(anon.rpc('store_quote', { slug: 'nao-existe', in: base })), 'store_unavailable');
  assert.equal(await code(anon.rpc('store_quote', { slug: SLUG, in: '"texto"' })), 'invalid_payload');
  assert.equal(await code(anon.rpc('store_quote', { slug: SLUG, in: '[1,2]' })), 'invalid_payload');
  assert.deepEqual(await counts(), before, 'recusar também não grava nada');

  // um restaurante não cota com o cardápio do outro
  assert.notEqual(await code(anon.rpc('store_quote', { slug: 'sabor-do-bob', in: { ...base, branch_id: demo.branchB } })), null, 'produto da Ana não existe no Bob');

  // fechada ou pausada: a cotação também recusa (o cliente vê o aviso antes de preencher tudo)
  try {
    await d.driver.sql(`update public.tenant_settings set store_paused = true where tenant_id = $1`, [demo.tenantA]);
    assert.notEqual(await code(q(base)), null);
    assert.equal((await anon.rpc('store_info', { slug: SLUG })).paused, true);
  } finally { await d.driver.sql(`update public.tenant_settings set store_paused = false where tenant_id = $1`, [demo.tenantA]); }
});

// ───────────── o caminho do cliente ─────────────
test('cliente: pede, a loja confirma, acompanha e recebe; o painel vê o mesmo pedido', async () => {
  const idx = await menuOf(SLUG); const trad = byName(idx, 'Marmita Tradicional'); const monteP = byName(idx, 'Monte a sua marmita');
  const prot = monteP.groups.find(g => g.name === 'Proteína'); const bife = prot.options.find(o => o.name === 'Bife acebolado');
  const lines = C.addLine(C.addLine([], { productId: trad.id }), { productId: monteP.id, optionIds: [bife.id], notes: 'sem cebola', qty: 2 });
  const sum = C.summarize(lines, idx); assert.equal(sum.problems.length, 0); assert.equal(sum.subtotal, 2500 + 2 * (2200 + 500), 'o total da prévia bate com o do cardápio');

  const mk = extra => C.buildPayload({ branchId: demo.branchA, modality: 'delivery', method: 'pix', customer: { name: 'Cliente Vitrine', phone: '(41) 96666-5555', email: 'cliente@exemplo.com' },
    address: { street: 'Rua das Palmeiras', number: '45', complement: 'ap 2', district: 'Batel', city: 'Curitiba', state: 'PR', reference: 'perto da praça' }, lines, consent: { whatsapp: true, marketing: false }, ...extra });
  const quote = await anon.rpc('store_quote', { slug: SLUG, in: mk({}) });
  assert.equal(quote.subtotal_cents, sum.subtotal); assert.equal(quote.delivery_fee_cents, 900);

  // total desatualizado (o cardápio mudou enquanto o cliente preenchia): o banco recusa e a tela cota de novo
  assert.equal(await code(anon.rpc('create_order', { slug: SLUG, in: mk({ checkoutToken: 'checkout-token-0001', expectedTotal: quote.total_cents - 100 }) })), 'price_changed');
  const placed = await anon.rpc('create_order', { slug: SLUG, in: mk({ checkoutToken: 'checkout-token-0001', expectedTotal: quote.total_cents }) });
  assert.equal(placed.total_cents, quote.total_cents); assert.equal(placed.status, 'pending_confirmation'); assert.equal(placed.idempotent_replay, false);
  // duplo clique / rede lenta: o mesmo código de checkout devolve o mesmo pedido
  const replay = await anon.rpc('create_order', { slug: SLUG, in: mk({ checkoutToken: 'checkout-token-0001', expectedTotal: quote.total_cents }) });
  assert.equal(replay.order_id, placed.order_id); assert.equal(replay.idempotent_replay, true); assert.equal(replay.display_number, placed.display_number);

  const t0 = await anon.rpc('track_order', { public_token: placed.public_token });
  assert.equal(t0.status, 'pending_confirmation'); assert.equal(t0.payment.status, 'pending'); assert.equal(t0.payment.method, 'pix'); assert.equal(t0.payment.expires_at, undefined, 'não há prazo de pagamento online');
  assert.equal(t0.cancel_allowed, true); assert.equal(t0.total_cents, quote.total_cents); assert.equal(t0.number, placed.display_number);
  assert.equal(C.progressIndex(t0.status, t0.modality), -1);
  const raw = JSON.stringify(t0);
  for (const dado of ['41966665555', 'cliente@exemplo.com', 'Rua das Palmeiras', 'perto da praça', placed.order_id]) assert.ok(!raw.includes(dado), `o acompanhamento público vazou «${dado}»`);

  // a loja já vê o pedido, ainda sem confirmar: não vai para a cozinha
  const ana = api.as(U.ana);
  assert.equal((await ana.select('orders', { where: { id: placed.order_id } }))[0].status, 'pending_confirmation');

  // quem confirma é a atendente (por telefone ou WhatsApp); o pagamento continua a receber
  await d.driver.as(U.dave, `select public.transition_order($1,$2,'confirmed')`, [demo.tenantA, placed.order_id]);
  const t1 = await anon.rpc('track_order', { public_token: placed.public_token });
  assert.equal(t1.status, 'confirmed'); assert.equal(t1.payment.status, 'pending'); assert.ok(t1.promised_at); assert.equal(C.progressIndex(t1.status, t1.modality), 0);
  assert.deepEqual(t1.timeline.map(x => x.status), ['pending_confirmation', 'confirmed']);

  // a cozinha e o entregador andam; o cliente enxerga cada etapa
  const move = (uid, to) => d.driver.as(uid, `select public.transition_order($1,$2,$3)`, [demo.tenantA, placed.order_id, to]);
  await move(U.kai, 'preparing'); assert.equal((await anon.rpc('track_order', { public_token: placed.public_token })).status, 'preparing');
  await move(U.kai, 'ready'); const t3 = await anon.rpc('track_order', { public_token: placed.public_token });
  assert.equal(t3.status, 'ready'); assert.equal(C.progressIndex(t3.status, t3.modality), 1, 'pronto, mas o entregador ainda não saiu');
  const dId = (await d.driver.sql(`select id from public.deliveries where order_id = $1`, [placed.order_id])).rows[0].id;
  await d.driver.as(U.erin, `select public.assign_driver($1,$2,$3)`, [demo.tenantA, dId, (await d.driver.sql(`select id from public.delivery_drivers where user_id = $1`, [U.lia])).rows[0].id]);
  await d.driver.as(U.lia, `select public.delivery_depart($1,$2)`, [demo.tenantA, dId]);
  const t4 = await anon.rpc('track_order', { public_token: placed.public_token });
  assert.equal(t4.status, 'out_for_delivery'); assert.equal(C.progressIndex(t4.status, t4.modality), 2); assert.equal(C.customerStatus(t4.status, t4.modality), 'Saiu para entrega');
  await d.driver.as(U.lia, `select public.delivery_complete($1,$2)`, [demo.tenantA, dId]);
  await d.driver.as(U.dave, `select public.register_payment($1,$2)`, [demo.tenantA, placed.order_id]);             // a loja registra o que recebeu na entrega
  const t5 = await anon.rpc('track_order', { public_token: placed.public_token });
  assert.equal(t5.payment.status, 'approved');
  assert.equal(t5.status, 'completed'); assert.equal(C.progressIndex(t5.status, t5.modality), 3); assert.equal(t5.cancel_allowed, false);
  assert.notEqual(await code(anon.rpc('customer_cancel_order', { public_token: placed.public_token })), null, 'entregue não cancela pela vitrine');
  assert.ok(t5.timeline.length >= 6);
});

test('cliente: cancela sozinho antes e depois de a loja confirmar, mas não depois do recebimento, e não mexe em pedido alheio', async () => {
  const idx = await menuOf(SLUG); const trad = byName(idx, 'Marmita Tradicional');
  const order = async (phone, method = 'pix') => anon.rpc('create_order', { slug: SLUG, in: C.buildPayload({ branchId: demo.branchA, modality: 'pickup', method, customer: { name: 'Quem Cancela', phone },
    lines: C.addLine([], { productId: trad.id }), consent: {}, checkoutToken: `ck-${phone}` }) });

  const a = await order('41955550001');
  const ca = await anon.rpc('customer_cancel_order', { public_token: a.public_token, reason: 'desisti' });
  assert.equal(ca.status, 'cancelled'); assert.equal(Number(ca.refund_cents), 0, 'não pagou, não há o que devolver');
  const ta = await anon.rpc('track_order', { public_token: a.public_token });
  assert.equal(ta.status, 'cancelled'); assert.equal(ta.cancel_allowed, false); assert.equal(C.customerStatus(ta.status, ta.modality), 'Cancelado');

  const b = await order('41955550002', 'credit_card');
  await d.driver.as(U.dave, `select public.transition_order($1,$2,'confirmed')`, [demo.tenantA, b.order_id]);
  assert.equal((await anon.rpc('track_order', { public_token: b.public_token })).cancel_allowed, true, 'confirmado e ainda sem receber: dá para desistir');
  const cb = await anon.rpc('customer_cancel_order', { public_token: b.public_token });
  assert.equal(cb.status, 'cancelled'); assert.equal(Number(cb.refund_cents), 0, 'nada foi recebido: nada a devolver');
  assert.equal((await anon.rpc('track_order', { public_token: b.public_token })).status, 'cancelled');

  const c = await order('41955550003');                                           // recebimento já registrado: só a loja cancela e devolve
  await d.driver.as(U.dave, `select public.transition_order($1,$2,'confirmed')`, [demo.tenantA, c.order_id]);
  await d.driver.as(U.dave, `select public.register_payment($1,$2)`, [demo.tenantA, c.order_id]);
  assert.equal((await anon.rpc('track_order', { public_token: c.public_token })).cancel_allowed, false);
  assert.notEqual(await code(anon.rpc('customer_cancel_order', { public_token: c.public_token })), null);

  // códigos que não existem ou foram inventados não dão pista alguma
  assert.equal(await anon.rpc('track_order', { public_token: 'f'.repeat(64) }).then(r => r, e => e.code), await anon.rpc('track_order', { public_token: 'a'.repeat(64) }).then(r => r, e => e.code));
  assert.notEqual(await code(anon.rpc('customer_cancel_order', { public_token: 'f'.repeat(64) })), null);
});

// ───────────── a tela ─────────────
test('privacidade (auditoria M5): caixas nascem desmarcadas, direitos e prazo de guarda sem prometer o que o sistema não faz', () => {
  assert.deepEqual(C.consentDefaults(undefined), { wa: false, mk: false, remember: false });
  assert.deepEqual(C.consentDefaults({}), { wa: false, mk: false, remember: false }, 'quem nunca escolheu não vem marcado');
  assert.deepEqual(C.consentDefaults({ remember: false }), { wa: false, mk: false, remember: false });
  assert.deepEqual(C.consentDefaults({ wa: true, mk: true, remember: true }), { wa: true, mk: true, remember: true }, 'só vale o que a própria pessoa escolheu antes');
  assert.deepEqual(C.consentDefaults({ wa: 'sim', mk: 1, remember: 'true' }), { wa: false, mk: false, remember: false }, 'valor estranho guardado no aparelho não liga caixa');
  // a tela usa essa função e nenhuma caixa volta a nascer marcada por outro caminho
  const loja = readFileSync(join(root, 'panel', 'js', 'loja', 'loja.mjs'), 'utf8');
  for (const k of ['wa', 'mk', 'remember']) assert.match(loja, new RegExp(`C\\.consentDefaults\\(me\\)\\.${k}\\b`), `a caixa «${k}» tem de vir de consentDefaults`);
  assert.doesNotMatch(loja, /me\.(wa|mk|remember)\s*!==\s*false/, 'caixa pré-marcada');
  assert.deepEqual(C.REQUEST_TYPES.map(r => r.type).sort(), ['access', 'correction', 'deletion', 'portability']);
  assert.ok(C.REQUEST_TYPES.every(r => r.title && r.hint));
  assert.match(C.requestTitle('deletion'), /Apagar/); assert.equal(C.requestTitle('xyz'), 'xyz');
  assert.match(C.retentionText(12), /12 meses/); assert.match(C.retentionText(null), /ainda não definiu/); assert.match(C.retentionText(0), /ainda não definiu/);
  assert.deepEqual(Object.keys(C.REQUEST_STATUS).sort(), ['done', 'in_progress', 'open', 'rejected']);
});

test('cliente: privacidade pelo link do pedido, do jeito que a tela chama (aviso, meus dados, avisos e direitos)', async () => {
  const idx = await menuOf(SLUG); const trad = byName(idx, 'Marmita Tradicional');
  const placed = await anon.rpc('create_order', { slug: SLUG, in: C.buildPayload({ branchId: demo.branchA, modality: 'pickup', method: 'pix',
    customer: { name: 'Quem Pede Privacidade', phone: '(41) 95555-4444' }, lines: C.addLine([], { productId: trad.id }), consent: { whatsapp: false, marketing: false } }) });
  const tok = placed.public_token;

  const aviso = await anon.rpc('privacy_notice', { slug: SLUG });
  assert.ok(aviso.policy_version && aviso.name);
  assert.equal(await anon.rpc('privacy_notice', { slug: 'loja-que-nao-existe' }), null);
  const eu = await anon.rpc('my_privacy', { public_token: tok });
  assert.equal(eu.consents.whatsapp.active, false); assert.equal(eu.consents.marketing.active, false, 'sem caixa marcada, a loja não recebe consentimento algum');
  assert.equal(eu.phone_hint, '•••• 4444');

  assert.equal((await anon.rpc('my_set_consent', { public_token: tok, purpose: 'whatsapp', granted: true })).consents.whatsapp.active, true);
  assert.equal((await anon.rpc('my_set_consent', { public_token: tok, purpose: 'whatsapp', granted: false })).consents.whatsapp.active, false);
  assert.equal(await code(anon.rpc('my_set_consent', { public_token: tok, purpose: 'order_processing', granted: false })), 'invalid_purpose');

  // todo direito que a tela oferece é aceito pelo banco, e o restaurante vê os pedidos
  for (const r of C.REQUEST_TYPES) assert.equal((await anon.rpc('my_open_request', { public_token: tok, type: r.type, note: 'pedido de teste' })).already_open, false, r.type);
  const depois = await anon.rpc('my_privacy', { public_token: tok });
  assert.deepEqual(depois.requests.map(r => r.status), ['open', 'open', 'open', 'open']);
  assert.ok(depois.requests.every(r => C.requestTitle(r.type) !== r.type && C.REQUEST_STATUS[r.status]), 'a tela sabe nomear cada tipo e cada situação');
  assert.equal(await code(anon.rpc('my_open_request', { public_token: tok, type: 'tudo' })), 'invalid_type');
  const cid = (await d.driver.sql(`select customer_id from public.orders where id = $1`, [placed.order_id])).rows[0].customer_id;
  const ana = api.as(U.ana); const T = demo.tenantA;
  const pedidos = await ana.select('data_subject_requests', { where: { customer_id: cid }, order: [['opened_at', 'asc']] });
  assert.equal(pedidos.length, 4);
  const por = tipo => pedidos.find(p => p.type === tipo);
  assert.match(por('access').note, /^Pedido feito pelo próprio cliente na vitrine\./);

  // o restaurante atende pelos mesmos nomes de parâmetro que a tela de Clientes usa
  assert.equal(await code(ana.rpc('update_data_request', { tenant: T, request: por('portability').id, status: 'rejected' })), 'note_required', 'recusar exige o motivo');
  await ana.rpc('update_data_request', { tenant: T, request: por('portability').id, status: 'rejected', note: 'não conseguimos confirmar quem pede' });
  assert.equal((await ana.update('customers', { name: 'Nome Corrigido', email: 'novo@exemplo.com' }, { id: cid })).length, 1, 'corrigir nome e e-mail');
  await ana.rpc('update_data_request', { tenant: T, request: por('correction').id, status: 'done' });
  const copia = await ana.rpc('export_customer_data', { tenant: T, customer: cid, request: por('access').id });
  assert.equal(copia.customer.name, 'Nome Corrigido'); assert.equal(copia.customer.email, 'novo@exemplo.com');
  await ana.rpc('anonymize_customer', { tenant: T, customer: cid, request: por('deletion').id });
  const fim = await anon.rpc('my_privacy', { public_token: tok });
  assert.equal(fim.anonymized, true);
  assert.deepEqual(fim.requests.map(r => r.status).sort(), ['done', 'done', 'done', 'rejected'], 'o cliente vê tudo fechado');
});

test('tela: a vitrine roda dentro da mesma página, sem rede e sem mexer no painel', async () => {
  const html = readFileSync(join(root, 'panel', 'index.html'), 'utf8');
  assert.match(html, /id="store"/); assert.match(html, /css\/loja\.css/);
  for (const ic of ['i-minus', 'i-card', 'i-qr', 'i-store', 'i-plus']) assert.ok(html.includes(`id="${ic}"`), `falta o ícone ${ic}`);
  const loja = readFileSync(join(root, 'panel', 'js', 'loja', 'loja.mjs'), 'utf8');
  const usados = [...loja.matchAll(/icon\('([a-z-]+)'\)/g)].map(m => m[1]);
  for (const u of new Set(usados)) assert.ok(html.includes(`id="i-${u}"`), `a vitrine usa o ícone «${u}» que não existe na página`);
  assert.doesNotMatch(loja, /https?:\/\/(?!127\.0\.0\.1|localhost)/, 'sem chamadas ou fontes externas');
  assert.doesNotMatch(loja, /\beval\(|new Function\(|document\.write\(/);
  // tudo da vitrine mora dentro de #store: nada do CSS dela vaza para o painel
  const css = readFileSync(join(root, 'panel', 'css', 'loja.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
  const topo = css.match(/^[^\s@}{][^{}]*\{/gm).map(s => s.trim());
  assert.deepEqual(topo.filter(s => !/^(body\[data-mode="store"\]|#store)/.test(s)), [], 'regra fora de #store');
  const { mountStore } = await import('../panel/js/loja/loja.mjs'); assert.equal(typeof mountStore, 'function');
  const main = readFileSync(join(root, 'panel', 'js', 'main.mjs'), 'utf8');
  assert.match(main, /marmitaflow-db/, 'o banco do navegador tem trava de uma aba só');
});
