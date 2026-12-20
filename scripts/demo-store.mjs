// «Banco» de brinquedo da vitrine para a página única de demonstração (sem servidor e sem o banco de verdade).
// Imita as funções públicas que a vitrine chama: store_info, store_menu, store_zones, store_quote, create_order, track_order e customer_cancel_order.
// O cardápio, as regiões de entrega e os cupons vêm de uma foto do banco de demonstração (`snap`); preço, taxa e cupom são recalculados aqui
// com as mesmas regras (o teste compara com o banco de verdade). O andamento do pedido é acelerado, para dar para assistir.
// `C` são as regras puras da vitrine (panel/js/loja/cart.mjs), recebidas por parâmetro para o mesmo código servir no Node e na página.

// segundos depois do pagamento aprovado em que cada etapa começa
export const DEMO_STEPS = {
  delivery: [['confirmed', 0], ['preparing', 12], ['ready', 40], ['out_for_delivery', 55], ['completed', 90]],
  pickup: [['confirmed', 0], ['preparing', 12], ['ready', 40], ['completed', 75]],
};
const CONFIRM_AFTER_MS = 8000;                              // na demonstração a «loja» confirma sozinha depois disso (na loja de verdade, quem confirma é a equipe)
const CANCEL_OK = new Set(['pending_confirmation', 'confirmed']);

export function createDemoStore({ snap, C, now = () => Date.now(), uuid = () => globalThis.crypto.randomUUID(), storage = null }) {
  const { info, menu, zones, coupons } = snap;
  const index = C.indexMenu(menu);
  const err = (code, detail) => Object.assign(new Error(code), { code, detail: detail ?? {} });
  const KEY = `mf-demo-store:${snap.slug}`;

  // ── estado (guardado no aparelho quando dá) ──
  let state = { seq: snap.next_number ?? 100, orders: [] };
  try { const s = JSON.parse(storage?.getItem(KEY)); if (s?.orders) state = s; } catch { /* começa do zero */ }
  const persist = () => { try { storage?.setItem(KEY, JSON.stringify(state)); } catch { /* sem espaço: segue sem guardar */ } };
  const iso = ms => new Date(ms).toISOString();

  // ── cotação: preço, taxa de entrega e cupom, sempre recalculados aqui ──
  function quote(slug, p) {
    if (slug !== snap.slug) throw err('store_not_found');
    if (info.paused || !info.modalities.length) throw err('store_unavailable');
    if (!info.open) throw err('store_closed');
    if (!['delivery', 'pickup'].includes(p.modality)) throw err('invalid_modality');
    if (!info.modalities.includes(p.modality)) throw err('modality_not_enabled');
    if (!info.payment_methods.length) throw err('payments_not_configured');
    if (!info.payment_methods.includes(p.payment_method)) throw err('method_not_enabled');
    const items = p.items ?? [];
    if (!items.length) throw err('empty_cart');

    let subtotal = 0; const lines = [];
    for (const it of items) {
      const q = it.quantity;
      if (!Number.isInteger(q) || q < 1 || q > 50) throw err('invalid_quantity');
      if (it.notes && String(it.notes).length > 200) throw err('invalid_notes');
      const prod = index.get(it.product_id);
      if (!prod) throw err('product_unavailable', { reason: 'product_not_found' });
      if (!prod.available) throw err('product_unavailable', { reason: 'product_unavailable' });
      const chosen = it.options ?? [];
      if (new Set(chosen).size !== chosen.length) throw err('option_duplicate');
      const all = (prod.groups ?? []).flatMap(g => g.options.map(o => ({ ...o, group: g })));
      for (const id of chosen) {
        const o = all.find(x => x.id === id);
        if (!o) throw err('option_invalid');
        if (!o.available) throw err('option_unavailable');
      }
      for (const g of prod.groups ?? []) {
        const n = g.options.filter(o => chosen.includes(o.id)).length;
        if (n < g.min) throw err('option_group_min');
        if (n > g.max) throw err('option_group_max');
      }
      const unit = C.unitPrice(prod, chosen);
      subtotal += unit * q;
      lines.push({ name: prod.name, notes: it.notes ?? null, options: all.filter(o => chosen.includes(o.id)).map(o => o.name), quantity: q, line_total_cents: unit * q });
    }
    if (subtotal < Number(info.min_order_cents ?? 0)) throw err('below_minimum', { min_order_cents: info.min_order_cents });

    let fee = 0;
    if (p.modality === 'delivery') {
      const a = p.address ?? {};
      if (!a.street || !a.district) throw err('invalid_address', { field: a.street ? 'district' : 'street' });
      const z = zones.find(x => x.districts.includes(a.district));
      if (!z) throw err('delivery_unavailable', { reason: 'district_not_served' });
      if (subtotal < Number(z.min_order_cents)) throw err('delivery_unavailable', { reason: 'below_zone_minimum', min_order_cents: z.min_order_cents });
      fee = z.free_above_cents != null && subtotal >= Number(z.free_above_cents) ? 0 : Number(z.fee_cents);
    }

    let discount = 0, code = null;
    if (p.coupon_code) {
      const c = coupons.find(x => x.code === String(p.coupon_code).trim().toUpperCase());
      const bad = reason => err('coupon_invalid', { reason, min_order_cents: c?.min_order_cents });
      if (!c) throw bad('not_found');
      const t = now();
      if (c.starts_at && t < Date.parse(c.starts_at)) throw bad('not_started');
      if (c.ends_at && t > Date.parse(c.ends_at)) throw bad('expired');
      if (!(c.channels ?? []).includes('storefront')) throw bad('channel');
      if (subtotal < Number(c.min_order_cents)) throw bad('min_order');
      if (c.first_order_only) {
        const phone = C.phoneDigits(p.customer?.phone);
        if (phone && state.orders.some(o => o.phone === phone && reached(o, t).length > 0)) throw bad('first_order_only');
      }
      discount = c.kind === 'percent' ? Math.round(subtotal * Number(c.value) / 100) : Number(c.value);
      if (c.max_discount_cents != null) discount = Math.min(discount, Number(c.max_discount_cents));
      discount = Math.min(discount, subtotal);
      if (discount <= 0) throw bad('no_discount');
      code = c.code;
    }
    return { quote: { coupon_code: code, total_cents: subtotal - discount + fee, discount_cents: discount, subtotal_cents: subtotal, delivery_fee_cents: fee }, lines };
  }

  // ── andamento: sai do tempo desde a confirmação da loja (`paidAt` guarda o instante da confirmação), sem relógio rodando ──
  const stepsOf = o => DEMO_STEPS[o.modality === 'delivery' ? 'delivery' : 'pickup'];
  function reached(o, t) {
    if (!o.paidAt) return [];
    return stepsOf(o).filter(([, s]) => o.paidAt + s * 1000 <= t && (!o.cancelledAt || o.paidAt + s * 1000 <= o.cancelledAt));
  }
  function statusOf(o, t) {
    if (o.cancelledAt && o.cancelledAt <= t) return 'cancelled';
    return reached(o, t).at(-1)?.[0] ?? 'pending_confirmation';
  }
  const view = (o, t = now()) => {
    const status = statusOf(o, t);
    const payStatus = o.cancelledAt ? 'cancelled' : 'pending';                  // na demonstração nada é recebido: o pagamento é na entrega ou na retirada
    const timeline = [{ at: iso(o.createdAt), status: 'pending_confirmation' }, ...reached(o, t).map(([s, secs]) => ({ at: iso(o.paidAt + secs * 1000), status: s }))];
    if (status === 'cancelled') timeline.push({ at: iso(o.cancelledAt), status: 'cancelled' });
    const promisedMin = Number(info.prep_time_min) + (o.modality === 'delivery' ? Number(info.delivery_time_min) : 0);
    return {
      items: o.items, store: { name: info.name, slug: snap.slug, phone: info.contact_phone }, number: o.number,
      refund: null,
      status, payment: { method: o.method, status: payStatus, amount_cents: o.total, change_for_cents: o.change ?? null }, modality: o.modality, timeline,
      created_at: iso(o.createdAt), promised_at: reached(o, t).length ? iso(o.paidAt + promisedMin * 60000) : null, total_cents: o.total, cancel_allowed: CANCEL_OK.has(status),
      discount_cents: o.discount, subtotal_cents: o.subtotal, delivery_fee_cents: o.fee,
      delay: null,                                   // a cozinha não existe na vitrine de demonstração: ninguém avisa atraso (no banco de verdade, vem da cozinha)
    };
  };
  const byToken = tok => state.orders.find(o => o.token === tok);

  // ── as funções públicas ──
  const rpc = {
    store_info: ({ slug }) => (slug === snap.slug ? structuredClone(info) : null),
    store_menu: ({ slug }) => (slug === snap.slug ? structuredClone(menu) : null),
    store_zones: ({ slug }) => (slug === snap.slug ? structuredClone(zones) : null),
    store_quote: ({ slug, in: p }) => quote(slug, p).quote,
    create_order: ({ slug, in: p }) => {
      const phone = C.phoneDigits(p.customer?.phone);
      if (String(p.customer?.name ?? '').trim().length < 2) throw err('invalid_customer');
      if (!/^\d{10,11}$/.test(phone)) throw err('invalid_phone');
      if (p.customer?.email && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(p.customer.email)) throw err('invalid_email');
      if (p.notes && String(p.notes).length > 500) throw err('invalid_notes');
      const again = p.checkout_token && state.orders.find(o => o.checkoutToken === p.checkout_token);
      if (again) return { ...created(again), idempotent_replay: true };
      if (state.orders.filter(o => o.phone === phone && statusOf(o, now()) === 'pending_confirmation').length >= 3) throw err('too_many_pending_orders');
      const { quote: q, lines } = quote(slug, p);
      if (p.expected_total_cents != null && Number(p.expected_total_cents) !== q.total_cents) throw err('price_changed', { total_cents: q.total_cents });
      const t = now();
      const o = {
        id: uuid(), token: (uuid() + uuid()).replace(/-/g, ''), number: ++state.seq, checkoutToken: p.checkout_token ?? null, modality: p.modality, method: p.payment_method,
        items: lines, subtotal: q.subtotal_cents, discount: q.discount_cents, fee: q.delivery_fee_cents, total: q.total_cents, coupon: q.coupon_code, phone,
        createdAt: t, change: p.change_for_cents ?? null, paidAt: t + CONFIRM_AFTER_MS, cancelledAt: null, payId: uuid(), reference: `MF-${uuid().replace(/-/g, '').slice(0, 20).toUpperCase()}`,
      };
      state.orders.push(o); persist();
      return { ...created(o), idempotent_replay: false };
    },
    track_order: ({ public_token }) => { const o = byToken(public_token); return o ? view(o) : null; },
    customer_cancel_order: ({ public_token }) => {
      const o = byToken(public_token); if (!o) throw err('order_not_found');
      const t = now();
      if (!CANCEL_OK.has(statusOf(o, t))) throw err('cancel_not_allowed');
      o.cancelledAt = t;
      persist();
      return { refund_cents: 0 };
    },
  };
  const created = o => ({
    status: 'pending_confirmation', payment: { id: o.payId, method: o.method, status: 'pending', reference: o.reference, amount_cents: o.total, change_for_cents: o.change ?? null },
    order_id: o.id, total_cents: o.total, public_token: o.token, discount_cents: o.discount, display_number: o.number, subtotal_cents: o.subtotal, delivery_fee_cents: o.fee,
  });

  return {
    /** Chama uma função pública pelo nome, como o `db.rpc` do painel. */
    rpc: (name, args = {}) => { const fn = rpc[name]; if (!fn) throw err('unknown_function', { name }); return fn(args); },
    /** Só para teste: os pedidos guardados. */
    _orders: () => state.orders,
  };
}
