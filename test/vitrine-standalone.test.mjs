// Vitrine em página única (sem servidor): o «banco» de brinquedo tem de dar as MESMAS respostas que o banco de verdade
// (preço, taxa de entrega, cupom e erros), e a página montada não pode depender de nada de fora.
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { bootDemo } from '../panel/dev/node-boot.mjs';
import * as C from '../panel/js/loja/cart.mjs';
import { createDemoStore, DEMO_STEPS } from '../scripts/demo-store.mjs';
import { collectStoreSnapshot, buildStoreHtml } from '../scripts/build-store-standalone.mjs';

let d, snap, real, prods, simple, custom, unavailable, branchId, zones;
const SLUG = 'marmitaria-da-ana';
const code = async p => { try { await p; return null; } catch (e) { return e.code ?? e.message; } };

before(async () => {
  d = await bootDemo();
  snap = await collectStoreSnapshot(d);
  real = d.api.anon();
  prods = [...C.indexMenu(snap.menu).values()];
  simple = prods.find(p => !p.groups?.length && p.available && Number(p.price_cents) === 2500) ?? prods.find(p => !p.groups?.length && p.available);
  custom = prods.find(p => p.groups?.length && p.available);
  unavailable = prods.find(p => !p.available);
  branchId = snap.menu.branch_id; zones = snap.zones;
});
after(async () => { await d?.close(); });

/** Um relógio e um gerador de ids que a gente controla. */
function fresh(extra = {}) {
  let t = Date.parse('2026-12-13T15:00:00Z'), n = 0, mem = new Map();
  const storage = { getItem: k => mem.get(k) ?? null, setItem: (k, v) => mem.set(k, v) };
  const make = () => createDemoStore({ snap, C, now: () => t, uuid: () => `00000000-0000-4000-8000-${String(++n).padStart(12, '0')}`, storage, ...extra });
  return { back: make(), remake: make, storage, tick: s => { t += s * 1000; }, now: () => t };
}

/** Escolhe, em cada grupo do produto, as primeiras opções disponíveis até o mínimo exigido. */
const pick = p => (p.groups ?? []).flatMap(g => g.options.filter(o => o.available).slice(0, g.min).map(o => o.id));
const payload = (over = {}) => C.buildPayload({
  branchId, modality: 'pickup', method: 'pix', customer: { name: 'Cliente Teste', phone: '41988880000' },
  address: { street: 'Rua A', number: '10', district: zones[0].districts[0], city: 'Curitiba', state: 'PR' },
  lines: [{ productId: simple.id, qty: 1, optionIds: [] }], consent: {}, checkoutToken: crypto.randomUUID(), ...over,
});
const line = (p, qty = 1, optionIds = pick(p)) => ({ productId: p.id, qty, optionIds });

// ───────────── cotação: mesmas contas, mesmos erros ─────────────
test('cotação igual à do banco: preço, taxa de entrega, cupons e todos os erros', async () => {
  const { back } = fresh();
  const centro = zones.find(z => z.free_above_cents != null), centroD = centro.districts[0];
  const cases = {
    'retirada, 1 item': payload(),
    'retirada, 3 itens': payload({ lines: [line(simple, 3)] }),
    'produto com opções': payload({ lines: [line(custom, 2)] }),
    'produto com opções e extras': payload({ lines: [{ productId: custom.id, qty: 1, optionIds: [...pick(custom), ...custom.groups[0].options.slice(0, 3).map(o => o.id)] }] }),
    ...Object.fromEntries(zones.map(z => [`entrega, ${z.name}`, payload({ modality: 'delivery', address: { street: 'Rua B', number: '1', district: z.districts[0], city: 'Curitiba', state: 'PR' } })])),
    'entrega grátis acima do limite': payload({ modality: 'delivery', lines: [line(simple, 4)], address: { street: 'Rua B', district: centroD, city: 'Curitiba', state: 'PR' } }),
    'entrega logo acima do limite': payload({ modality: 'delivery', lines: [line(simple, Math.ceil(Number(centro.free_above_cents) / Number(simple.price_cents)))], address: { street: 'Rua B', district: centroD, city: 'Curitiba', state: 'PR' } }),
    'cupom % na primeira compra': payload({ coupon: 'BEMVINDO10', lines: [line(custom, 1)] }),
    'cupom % com valor quebrado': payload({ coupon: 'bemvindo10', lines: [line(custom, 3)] }),
    'cupom % passa do teto': payload({ coupon: 'BEMVINDO10', lines: [line(simple, 9)] }),
    'cupom fixo abaixo do mínimo': payload({ coupon: 'MARMITA5', lines: [line(simple, 1)] }),
    'cupom fixo no mínimo': payload({ coupon: 'MARMITA5', lines: [line(simple, 3)] }),
    'cupom fixo e entrega': payload({ coupon: 'MARMITA5', modality: 'delivery', lines: [line(simple, 3)], address: { street: 'Rua B', district: centroD, city: 'Curitiba', state: 'PR' } }),
    'cupom que não existe': payload({ coupon: 'NAOEXISTE' }),
    'bairro que não atende': payload({ modality: 'delivery', address: { street: 'Rua B', district: 'Lugar Nenhum', city: 'Curitiba', state: 'PR' } }),
    'entrega sem rua': payload({ modality: 'delivery', address: { district: zones[0].districts[0], city: 'Curitiba', state: 'PR' } }),
    'carrinho vazio': payload({ lines: [] }),
    'quantidade zero': payload({ lines: [line(simple, 0)] }),
    'quantidade demais': payload({ lines: [line(simple, 51)] }),
    'produto que não existe': payload({ lines: [{ productId: crypto.randomUUID(), qty: 1, optionIds: [] }] }),
    'opção que não existe': payload({ lines: [{ productId: custom.id, qty: 1, optionIds: [...pick(custom), crypto.randomUUID()] }] }),
    'falta a escolha obrigatória': payload({ lines: [{ productId: custom.id, qty: 1, optionIds: [] }] }),
    'escolhas demais num grupo': payload({ lines: [{ productId: custom.id, qty: 1, optionIds: [...pick(custom), ...custom.groups.flatMap(g => g.options.map(o => o.id)).slice(0, 12)] }] }),
    'opção repetida': payload({ lines: [{ productId: custom.id, qty: 1, optionIds: [...pick(custom), ...pick(custom)] }] }),
    'pagamento que a loja não aceita': payload({ method: 'debit_card' }),
    'forma de receber que a loja não tem': payload({ modality: 'dine_in' }),
    ...(unavailable ? { 'produto indisponível': payload({ lines: [line(unavailable, 1, [])] }) } : {}),
  };
  assert.ok(Object.keys(cases).length >= 28);
  const diffs = [];
  for (const [name, p] of Object.entries(cases)) {
    let r, mine;
    try { r = { ok: await real.rpc('store_quote', { slug: SLUG, in: p }) }; } catch (e) { r = { code: e.code, detail: e.detail }; }
    try { mine = { ok: back.rpc('store_quote', { slug: SLUG, in: p }) }; } catch (e) { mine = { code: e.code, detail: e.detail }; }
    if (r.ok) {
      const pick5 = q => ({ subtotal: Number(q.subtotal_cents), discount: Number(q.discount_cents), fee: Number(q.delivery_fee_cents), total: Number(q.total_cents), coupon: q.coupon_code });
      if (!mine.ok) diffs.push(`${name}: o banco aceitou e a simulação recusou (${mine.code})`);
      else if (JSON.stringify(pick5(mine.ok)) !== JSON.stringify(pick5(r.ok))) diffs.push(`${name}: banco ${JSON.stringify(pick5(r.ok))}, simulação ${JSON.stringify(pick5(mine.ok))}`);
    } else if (mine.code !== r.code) diffs.push(`${name}: erro diferente (banco ${r.code} ${JSON.stringify(r.detail)}, simulação ${mine.code ?? 'aceitou'})`);
    else for (const k of ['reason', 'min_order_cents']) if (r.detail?.[k] !== undefined && mine.detail?.[k] !== r.detail[k]) diffs.push(`${name}: detalhe ${k} (banco ${r.detail[k]}, simulação ${mine.detail?.[k]})`);
  }
  assert.deepEqual(diffs, []);
});

// ───────────── pedido: mesmo formato, mesmas travas ─────────────
test('pedido e acompanhamento têm o mesmo formato do banco, e «primeira compra» vale só uma vez', async () => {
  const { back, tick } = fresh();
  const phone = '41977770001';
  const p = () => payload({ customer: { name: 'Fulana Teste', phone }, lines: [line(simple, 2)] });
  const r = await real.rpc('create_order', { slug: SLUG, in: p() });
  const m = back.rpc('create_order', { slug: SLUG, in: p() });
  const shape = o => (Array.isArray(o) ? [shape(o[0])] : o && typeof o === 'object' ? Object.fromEntries(Object.keys(o).sort().map(k => [k, shape(o[k])])) : typeof o);
  assert.deepEqual(shape(m), shape(r), 'create_order: mesmas chaves');
  assert.deepEqual(m.payment && Object.keys(m.payment).sort(), Object.keys(r.payment).sort());
  const tr = await real.rpc('track_order', { public_token: r.public_token }), tm = back.rpc('track_order', { public_token: m.public_token });
  assert.deepEqual(shape(tm), shape(tr), 'track_order: mesmas chaves');
  assert.deepEqual(shape(tm.items), shape(tr.items)); assert.deepEqual(shape(tm.timeline), shape(tr.timeline)); assert.deepEqual(shape(tm.store), shape(tr.store));
  assert.equal(tm.status, 'pending_confirmation'); assert.equal(tm.cancel_allowed, tr.cancel_allowed); assert.equal(tm.total_cents, tr.total_cents);
  assert.equal(back.rpc('track_order', { public_token: 'nada' }), null);
  assert.equal(await real.rpc('track_order', { public_token: 'nada' }).catch(() => null), null);

  // a loja confirmar um pedido tira o direito ao cupom de primeira compra, igual no banco
  const ord = (await d.driver.sql(`select tenant_id, id from public.orders where public_token = $1`, [r.public_token])).rows[0];
  await d.driver.sql(`select app.order_transition($1,$2,'confirmed','system',null,'teste')`, [ord.tenant_id, ord.id]);
  tick(9);                                                    // na simulação a «loja» confirma sozinha depois de alguns segundos
  const withCoupon = (ph) => payload({ customer: { name: 'Fulana Teste', phone: ph }, coupon: 'BEMVINDO10' });
  assert.equal(await code(real.rpc('store_quote', { slug: SLUG, in: withCoupon(phone) })), 'coupon_invalid');
  assert.equal(await code(Promise.resolve().then(() => back.rpc('store_quote', { slug: SLUG, in: withCoupon(phone) }))), 'coupon_invalid');
  assert.equal(await code(Promise.resolve().then(() => back.rpc('store_quote', { slug: SLUG, in: withCoupon('41977770002') }))), null, 'outro telefone ainda é primeira compra');
});

// ───────────── a simulação: andamento, cancelamento, vencimento ─────────────
const status = (back, tok) => back.rpc('track_order', { public_token: tok }).status;

test('simulação: a loja confirma sozinha e o pedido anda na ordem certa, para entrega e para retirada', () => {
  for (const modality of ['delivery', 'pickup']) {
    const { back, tick } = fresh();
    const o = back.rpc('create_order', { slug: SLUG, in: payload({ modality, customer: { name: 'Ana Teste', phone: '41966660001' } }) });
    assert.equal(status(back, o.public_token), 'pending_confirmation');
    const seen = [status(back, o.public_token)];
    for (let s = 0; s < 120; s++) { tick(1); const st = status(back, o.public_token); if (st !== seen.at(-1)) seen.push(st); }
    assert.deepEqual(seen, ['pending_confirmation', ...DEMO_STEPS[modality].map(([k]) => k)], `${modality}: etapas na ordem`);
    const t = back.rpc('track_order', { public_token: o.public_token });
    assert.equal(t.payment.status, 'pending', 'na simulação nada é recebido: o pagamento é na entrega ou na retirada'); assert.equal(t.cancel_allowed, false);
    assert.ok(t.promised_at && Date.parse(t.promised_at) > Date.parse(t.created_at));
    assert.deepEqual(t.timeline.map(x => x.status), ['pending_confirmation', ...DEMO_STEPS[modality].map(([k]) => k)], 'linha do tempo completa');
  }
});

test('simulação: cancelar antes de a loja confirmar, depois de confirmar, e tarde demais', () => {
  // antes de a loja confirmar
  let f = fresh(); let o = f.back.rpc('create_order', { slug: SLUG, in: payload({ customer: { name: 'Bia Teste', phone: '41966660002' } }) });
  assert.deepEqual(f.back.rpc('customer_cancel_order', { public_token: o.public_token }), { refund_cents: 0 });
  let t = f.back.rpc('track_order', { public_token: o.public_token });
  assert.equal(t.status, 'cancelled'); assert.equal(t.payment.status, 'cancelled'); assert.equal(t.refund, null); assert.equal(t.cancel_allowed, false);
  assert.throws(() => f.back.rpc('customer_cancel_order', { public_token: o.public_token }), e => e.code === 'cancel_not_allowed', 'cancelar duas vezes não vale');
  // confirmado, ainda cedo: cancela sem nada a devolver (nada foi pago)
  f = fresh(); o = f.back.rpc('create_order', { slug: SLUG, in: payload({ customer: { name: 'Caio Teste', phone: '41966660003' }, lines: [line(simple, 2)] }) });
  f.tick(10);
  assert.equal(status(f.back, o.public_token), 'confirmed');
  assert.deepEqual(f.back.rpc('customer_cancel_order', { public_token: o.public_token }), { refund_cents: 0 });
  t = f.back.rpc('track_order', { public_token: o.public_token });
  assert.equal(t.status, 'cancelled'); assert.equal(t.payment.status, 'cancelled');
  // já em preparo: não dá mais
  f = fresh(); o = f.back.rpc('create_order', { slug: SLUG, in: payload({ customer: { name: 'Davi Teste', phone: '41966660004' } }) });
  f.tick(25);
  assert.equal(status(f.back, o.public_token), 'preparing');
  assert.throws(() => f.back.rpc('customer_cancel_order', { public_token: o.public_token }), e => e.code === 'cancel_not_allowed');
  assert.throws(() => f.back.rpc('customer_cancel_order', { public_token: 'nada' }), e => e.code === 'order_not_found');
});

test('simulação: repetir o envio não duplica o pedido, preço mudado é recusado, dados ruins são recusados e o estado sobrevive a recarregar', () => {
  const f = fresh(); const tok = crypto.randomUUID();
  const mk = (over = {}) => payload({ customer: { name: 'Fabi Teste', phone: '41966660006' }, checkoutToken: tok, ...over });
  const a = f.back.rpc('create_order', { slug: SLUG, in: mk() });
  const b = f.back.rpc('create_order', { slug: SLUG, in: mk() });
  assert.equal(b.idempotent_replay, true); assert.equal(b.public_token, a.public_token); assert.equal(b.display_number, a.display_number);
  assert.equal(f.back._orders().length, 1);
  assert.throws(() => f.back.rpc('create_order', { slug: SLUG, in: mk({ checkoutToken: crypto.randomUUID(), expectedTotal: a.total_cents + 100 }) }), e => e.code === 'price_changed');
  assert.throws(() => f.back.rpc('create_order', { slug: SLUG, in: payload({ customer: { name: 'A', phone: '41966660006' } }) }), e => e.code === 'invalid_customer');
  assert.throws(() => f.back.rpc('create_order', { slug: SLUG, in: payload({ customer: { name: 'Fabi', phone: '123' } }) }), e => e.code === 'invalid_phone');
  assert.throws(() => f.back.rpc('create_order', { slug: SLUG, in: payload({ customer: { name: 'Fabi', phone: '41966660006', email: 'sem-arroba' } }) }), e => e.code === 'invalid_email');
  const n = f.back.rpc('create_order', { slug: SLUG, in: mk({ checkoutToken: crypto.randomUUID() }) });
  assert.equal(n.display_number, a.display_number + 1, 'a numeração segue');
  const again = f.remake();                                                  // «recarregar a página»: o mesmo armazenamento
  assert.equal(again.rpc('track_order', { public_token: a.public_token }).number, a.display_number);
  assert.equal(f.back.rpc('store_info', { slug: 'outra-loja' }), null, 'loja que não existe');
  assert.deepEqual(f.back.rpc('store_menu', { slug: SLUG }), snap.menu);
});

// ───────────── a página montada ─────────────
test('página única: um arquivo só, sem rede, com o cardápio, sem recurso externo e sem dado pessoal', async () => {
  const html = buildStoreHtml(snap, '01/01/2026, 10:00');
  const script = /<script>\n([\s\S]*)<\/script>/.exec(html)[1];
  assert.doesNotThrow(() => new vm.Script(script), 'o código embutido compila (nenhum nome repetido entre os módulos)');
  assert.ok(!/(src|href)=["']https?:|url\(\s*["']?https?:|@import|\bfetch\(|XMLHttpRequest|WebSocket|<script src|<link /i.test(html), 'nada de fora');
  assert.ok(!/\blocation\./.test(script), 'a navegação não depende do endereço da página (só #nome vale no artefato)');
  assert.ok(html.startsWith('<!DOCTYPE html>') && html.includes('<meta name="claude:search"') && html.includes('data-mode="store"'));
  for (const p of prods) assert.ok(html.includes(p.name), `o cardápio inclui «${p.name}»`);
  for (const c of snap.coupons) assert.ok(html.includes(c.code), `o aviso mostra o cupom ${c.code}`);
  assert.ok(html.includes('Demonstração da vitrine') && html.includes('nada é cobrado'));
  assert.ok(html.includes('createDemoStore') && html.includes('LOJA.mountStore'));
  assert.ok(html.includes('crypto.randomUUID = '), 'tem alternativa para navegador sem randomUUID');
  const uuid = vm.runInNewContext(script.slice(0, script.indexOf('const UI = ')) + ';crypto.randomUUID()', { crypto: { getRandomValues: a => globalThis.crypto.getRandomValues(a) } });
  assert.match(uuid, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/, 'a alternativa gera um uuid v4 válido');
  const { rows } = await d.driver.sql(`select name, phone, email from public.customers`);
  for (const c of rows) for (const k of ['name', 'phone', 'email']) if (c[k] && String(c[k]).length > 5) assert.ok(!html.includes(c[k]), `a página vazou ${k} de cliente`);
});
