// Vitrine do cliente: cardápio, sacola, checkout e acompanhamento do pedido, falando com o banco como visitante (papel anon).
// O visitante só chama as funções públicas (store_info, store_menu, store_zones, store_quote, create_order, track_order, customer_cancel_order,
// privacy_notice, my_privacy, my_set_consent, my_open_request);
// o preço, o cupom, a taxa e o horário são sempre decididos pelo banco. Não há pagamento online: o cliente escolhe como vai pagar
// (dinheiro, maquininha ou Pix direto para a loja), paga na entrega ou na retirada, e a loja confirma o pedido e registra o recebimento.
import { h, raw, setHtml, brl, icon, toast, hhmm, phoneFmt } from '../ui.mjs';
import * as C from './cart.mjs';

const MOD = { delivery: 'Entrega', pickup: 'Retirada na loja' };
const PAYN = { cash: ['Dinheiro', 'na entrega ou retirada'], pix: ['Pix', 'direto para a loja'], credit_card: ['Cartão de crédito', 'na maquininha'], debit_card: ['Cartão de débito', 'na maquininha'] };
const norm = s => String(s ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
const addrLine = b => b ? `${[b.street, b.number].filter(Boolean).join(', ')}${b.district ? ` — ${b.district}` : ''}${b.city ? `, ${b.city}${b.state ? `/${b.state}` : ''}` : ''}` : '';

// ── ilustração do produto (não há fotos neste ambiente) ──
const PALETTES = [['#fdf0d5', '#e08a2e', '#7a4b1e', '#5aa24a'], ['#e6f2dc', '#5aa24a', '#c4572b', '#e0b13a'], ['#f8e3df', '#c4572b', '#8a5a2b', '#e0b13a'], ['#e3ecf7', '#4b7fc0', '#e08a2e', '#5aa24a']];
const hash = s => [...String(s)].reduce((a, c) => (a * 31 + c.charCodeAt(0)) >>> 0, 7);
function art(p) {
  const [bg, a, b, c] = PALETTES[hash(p.id) % PALETTES.length];
  const kind = /bebida|suco|refri|agua|drink/.test(norm(p.category)) ? 'drink' : /sobremesa|doce/.test(norm(p.category)) ? 'sweet' : 'meal';
  const body = kind === 'drink'
    ? `<rect x="40" y="14" width="20" height="12" rx="3" fill="#d7dbde"/><path d="M38 28h24l4 10v46a6 6 0 0 1-6 6H40a6 6 0 0 1-6-6V38Z" fill="${a}"/><rect x="36" y="52" width="28" height="18" rx="4" fill="#fff" opacity=".85"/>`
    : kind === 'sweet'
      ? `<ellipse cx="50" cy="74" rx="34" ry="8" fill="#fff" stroke="#c9ced2" stroke-width="2"/><path d="M22 68c0-20 12-34 28-34s28 14 28 34Z" fill="${b}"/><circle cx="50" cy="30" r="6" fill="${a}"/>`
      : `<rect x="12" y="34" width="76" height="46" rx="9" fill="#fff" stroke="#c9ced2" stroke-width="2"/><rect x="17" y="39" width="35" height="36" rx="6" fill="${a}"/><rect x="55" y="39" width="28" height="16" rx="5" fill="${c}"/><rect x="55" y="58" width="28" height="17" rx="5" fill="${b}"/>`;
  return raw(`<svg viewBox="0 0 100 100" aria-hidden="true" focusable="false"><rect width="100" height="100" fill="${bg}"/>${body}</svg>`);
}

export async function mountStore(root, { api, driver, slug }) {
  const db = api.anon();
  const k = n => `mf-loja:${slug}:${n}`;
  const load = (n, d) => { try { return JSON.parse(localStorage.getItem(k(n))) ?? d; } catch { return d; } };
  const save = (n, v) => { try { localStorage.setItem(k(n), JSON.stringify(v)); } catch { /* sem espaço: segue sem guardar */ } };

  const S = {
    info: null, menu: null, index: new Map(), zones: [], branchId: null,
    lines: load('cart', []), me: load('me', {}), orders: load('orders', []),
    q: '', co: null, checkoutToken: crypto.randomUUID(), route: null,
  };
  const timers = new Set(); const stops = [];
  const every = (fn, ms) => { const t = setInterval(fn, ms); timers.add(t); return t; };
  const clearTimers = () => { timers.forEach(clearInterval); timers.clear(); };
  const home = `#/loja/${slug}`;
  const $ = sel => root.querySelector(sel);
  const dialogs = () => root.querySelectorAll('dialog[open]');

  // ── janelas (folha que sobe de baixo no celular) ──
  function sheet(inner, onClose) {
    const dlg = document.createElement('dialog'); dlg.className = 'sheet';
    setHtml(dlg, inner); root.append(dlg);
    dlg.addEventListener('click', e => { if (e.target === dlg) dlg.close(); });
    dlg.addEventListener('close', () => { dlg.remove(); if (!dialogs().length) document.body.style.overflow = ''; onClose?.(); });
    document.body.style.overflow = 'hidden';
    dlg.showModal();
    return dlg;
  }
  const closeBtn = h`<button type="button" class="btn icon" data-close aria-label="Fechar">${icon('x')}</button>`;
  const closeAll = () => dialogs().forEach(d => d.close());

  // ── dados ──
  async function loadStore() {
    S.info = await db.rpc('store_info', { slug });
    if (!S.info) { S.menu = null; return; }
    S.menu = await db.rpc('store_menu', { slug });
    S.index = C.indexMenu(S.menu);
    S.branchId = S.menu?.branch_id ?? S.info.branches?.[0]?.id ?? null;
    S.zones = S.info.modalities.includes('delivery') ? (await db.rpc('store_zones', { slug, branch: S.branchId })) ?? [] : [];
  }
  const canOrder = () => !!S.info && S.info.open && !S.info.paused && S.info.modalities.length > 0;
  const closedWhy = () => !S.info ? '' : !S.info.modalities.length ? 'A loja não está recebendo pedidos pelo site no momento.' : S.info.paused ? 'A loja pausou os pedidos por enquanto.' : !S.info.open ? `A loja está fechada agora.${C.hoursSummary(S.info.hours) ? ` Horário: ${C.hoursSummary(S.info.hours)}.` : ''} Você pode montar a sacola e pedir quando abrir.` : '';
  const saveCart = () => save('cart', S.lines);
  const branch = () => S.info?.branches?.find(b => b.id === S.branchId) ?? S.info?.branches?.[0];

  // ── estrutura fixa da página ──
  function shell() {
    setHtml(root, h`
      <header class="top"><div class="top-in">
        <svg class="logo" viewBox="0 0 40 40" aria-hidden="true"><rect x="3" y="8" width="34" height="9" rx="3" fill="var(--accent)"/><path d="M6 17h28l-3 17a3 3 0 0 1-3 2.5H12a3 3 0 0 1-3-2.5Z" fill="var(--ink)"/><path d="M12 24h16" stroke="var(--surface)" stroke-width="2" stroke-linecap="round"/></svg>
        <div class="sf-who"><b id="sf-name">Carregando…</b><span class="meta" id="sf-meta"></span></div>
        <a class="btn" href="${home}/pedidos" id="sf-orders"><span class="sf-long">Meus </span>pedidos<i class="dot" id="sf-orders-n" hidden></i></a>
      </div></header>
      <div id="sf-notice" class="notice" role="status" hidden></div>
      <div id="sf-main"><div class="page"><div class="sf-skel"></div><div class="sf-skel"></div></div></div>
      <button type="button" class="cartbar" data-act="cart" id="sf-cartbar" hidden></button>`);
  }

  function paintTop() {
    $('#sf-name').textContent = S.info?.name ?? 'Loja não encontrada';
    setHtml($('#sf-meta'), S.info ? h`<span>${S.info.modalities.map(m => MOD[m]?.split(' ')[0]).join(' e ') || 'Cardápio'}</span><em class="pill ${canOrder() ? '' : 'off'}">${canOrder() ? 'Aberto agora' : S.info.paused ? 'Pausado' : 'Fechado'}</em>` : '');
    $('#sf-orders').hidden = !S.info;
    const n = $('#sf-orders-n'); n.hidden = !S.orders.length; n.textContent = String(S.orders.length);
    const nt = $('#sf-notice'); const why = closedWhy(); nt.hidden = !why || S.route?.page === 'notfound'; nt.textContent = why;
    document.title = S.info ? `${S.info.name} · Pedidos online` : 'Loja não encontrada';
  }

  // ═════════════ cardápio ═════════════
  function paintMenuPage() {
    const i = S.info;
    setHtml($('#sf-main'), h`<div class="wrap">
      <div class="col-menu">
        <section class="hero" aria-labelledby="hero-t">
          <p class="kicker">Peça sem cadastro</p>
          <h1 id="hero-t">${i.name}</h1>
          ${i.description ? h`<p>${i.description}</p>` : ''}
          <ul class="hero-tags">
            ${i.modalities.map(m => h`<li>${MOD[m]}</li>`)}
            <li>Pagamento online</li>
            ${C.hoursSummary(i.hours) ? h`<li>${C.hoursSummary(i.hours)}</li>` : ''}
          </ul>
        </section>
        <div class="sf-search">${icon('search')}<input id="sf-q" type="search" placeholder="Buscar no cardápio" aria-label="Buscar no cardápio" autocomplete="off" value="${S.q}"></div>
        <nav id="sf-chips" class="sf-chips" aria-label="Categorias"></nav>
        <div id="sf-menu"></div>
        <footer class="foot">
          <p>Modo demonstração: nenhum pagamento é cobrado de verdade e os pedidos ficam só neste computador.</p>
          ${branch() ? h`<p>${branch().name}: ${addrLine(branch())}</p>` : ''}
          ${i.contact_phone ? h`<p>Telefone da loja: <a href="tel:${i.contact_phone}">${phoneFmt(i.contact_phone)}</a></p>` : ''}
          <a href="${home}/privacidade">Privacidade e seus dados</a>
          <a href="#/">Abrir o painel do restaurante</a>
        </footer>
      </div>
      <aside class="col-cart" id="sf-aside" aria-label="Seu pedido"></aside>
    </div>`);
    paintMenu(); paintCart();
  }

  function paintMenu() {
    const q = norm(S.q);
    const cats = (S.menu?.categories ?? []).map(c => ({ ...c, products: c.products.filter(p => !q || norm(`${p.name} ${p.description ?? ''}`).includes(q)) })).filter(c => c.products.length);
    setHtml($('#sf-chips'), cats.length > 1 ? cats.map(c => h`<button type="button" class="sf-chip" data-act="cat" data-id="${c.id}">${c.name}</button>`) : '');
    setHtml($('#sf-menu'), cats.length ? cats.map(c => h`<section class="cat" id="cat-${c.id}"><h2>${c.name}</h2><div class="items">${c.products.map(p => itemCard({ ...p, category: c.name }))}</div></section>`)
      : h`<div class="sf-empty"><p>${q ? 'Nada no cardápio com esse nome.' : 'O cardápio ainda está vazio.'}</p></div>`);
  }

  function itemCard(p) {
    const off = !p.available;
    const from = !off && C.fromPrice(p) > Number(p.price_cents);
    const reason = p.unavailable_reason === 'no_price' ? 'Sem preço' : /stock|esgot/.test(p.unavailable_reason ?? '') ? 'Esgotado' : 'Indisponível agora';
    return h`<article class="item ${off ? 'off' : ''}" ${off ? '' : raw(`data-act="open" data-id="${p.id}" role="button" tabindex="0"`)} aria-label="${p.name}">
      <div class="item-t"><h3>${p.name}</h3>${p.description ? h`<p>${p.description}</p>` : ''}
        <div class="item-f">${p.price_cents == null ? '' : h`<span class="sf-price">${from ? h`<small>a partir de</small>` : ''}${brl(from ? C.fromPrice(p) : p.price_cents)}</span>`}
          ${p.featured ? h`<span class="sf-tag star">Destaque</span>` : ''}${off ? h`<span class="sf-tag warn">${reason}</span>` : ''}</div></div>
      <div class="thumb">${art(p)}${off ? '' : h`<button type="button" class="add" data-act="quick" data-id="${p.id}" aria-label="Adicionar ${p.name}">${icon('plus')}</button>`}</div>
    </article>`;
  }

  // ═════════════ sacola ═════════════
  function cartInner() {
    const sm = C.summarize(S.lines, S.index);
    if (!sm.lines.length) return h`<div class="sf-empty"><p>Sua sacola está vazia. Toque no + de um item para começar.</p></div>`;
    const min = Number(S.info.min_order_cents ?? 0);
    const below = min > sm.subtotal;
    return h`
      <div class="cl">${sm.lines.map(l => h`<div class="cl-i">
        <div><b>${l.name}</b>${l.optionNames.length ? h`<small>${l.optionNames.join(', ')}</small>` : ''}${l.notes ? h`<small>Obs.: ${l.notes}</small>` : ''}${l.ok ? '' : h`<small class="bad">${l.reason}</small>`}</div>
        <div class="v">${l.ok ? brl(l.total) : ''}</div>
        <div class="ctl">
          <div class="sf-stepper"><button type="button" data-act="dec" data-id="${l.key}" aria-label="Menos um ${l.name}">${icon('minus')}</button><output aria-label="Quantidade">${l.qty}</output><button type="button" data-act="inc" data-id="${l.key}" aria-label="Mais um ${l.name}">${icon('plus')}</button></div>
          ${l.product && l.ok && (l.product.groups?.length || true) ? h`<button type="button" class="link" data-act="edit" data-id="${l.key}">Editar</button>` : ''}
          <button type="button" class="link bad" data-act="del" data-id="${l.key}">Remover</button>
        </div></div>`)}</div>
      ${sm.problems.length ? h`<div class="alert bad">${icon('alert')}<span>Alguns itens não podem ser pedidos agora. <button type="button" class="link" data-act="clean">Remover esses itens</button></span></div>` : ''}
      <div class="sum"><div class="line"><span>Subtotal</span><span class="lead"></span><span class="v">${brl(sm.subtotal)}</span></div>
        <small class="hint">Taxa de entrega e cupom entram no próximo passo.</small></div>
      ${below ? h`<div class="alert">${icon('alert')}<span>Pedido mínimo da loja: ${brl(min)}. Faltam ${brl(min - sm.subtotal)}.</span></div>` : ''}
      <button type="button" class="btn accent block" data-act="checkout" ${!canOrder() || below || sm.problems.length ? 'disabled' : ''}>${canOrder() ? 'Finalizar pedido' : S.info.paused ? 'Pedidos pausados' : 'Loja fechada'}</button>`;
  }

  function paintCart() {
    const sm = C.summarize(S.lines, S.index);
    const aside = $('#sf-aside'); if (aside) setHtml(aside, h`<section class="sf-cart"><h2>Seu pedido</h2>${cartInner()}</section>`);
    const sheetBody = $('#sf-cartsheet'); if (sheetBody) { if (!sm.lines.length) closeAll(); else setHtml(sheetBody, cartInner()); }
    const bar = $('#sf-cartbar');
    bar.hidden = !sm.lines.length || S.route?.page !== 'menu';
    if (!bar.hidden) setHtml(bar, h`<span><span class="n">${sm.count}</span> &nbsp;Ver sacola</span><span class="v">${brl(sm.subtotal)}</span>`);
    const n = $('#sf-orders-n'); if (n) { n.hidden = !S.orders.length; n.textContent = String(S.orders.length); }
  }

  const bump = (key, qty) => { S.lines = C.setQty(S.lines, key, qty); saveCart(); paintCart(); };

  // ═════════════ produto ═════════════
  function openProduct(p, edit) {
    let sel = edit ? [...edit.optionIds] : C.defaultSelection(p);
    let qty = edit?.qty ?? 1;
    const pr = { ...p };
    const dlg = sheet(h`<div class="sh-h"><h2>${edit ? 'Editar item' : 'Adicionar ao pedido'}</h2>${closeBtn}</div>
      <div class="sh-b"><div class="sh-art"><div class="thumb">${art(pr)}</div><div><h2>${p.name}</h2>${p.description ? h`<p>${p.description}</p>` : ''}</div></div>
        <div id="pg-groups" class="sf-stack"></div>
        <div class="field"><label for="pg-notes">Observação (opcional)</label><textarea id="pg-notes" maxlength="200" placeholder="Ex.: sem cebola">${edit?.notes ?? ''}</textarea><span class="counter" id="pg-count"></span></div></div>
      <div class="sh-f" id="pg-foot"></div>`);
    const paint = () => {
      const res = C.checkChoices(p, sel);
      setHtml(dlg.querySelector('#pg-groups'), (p.groups ?? []).map(g => {
        const n = g.options.filter(o => sel.includes(o.id)).length;
        const radio = g.max === 1;
        return h`<fieldset class="grp" data-g="${g.id}"><div class="sf-grp-h"><h3>${g.name}</h3>${g.min >= 1 ? h`<span class="req ${n >= g.min ? 'ok' : ''}">Obrigatório</span>` : h`<span class="opt-tag">Opcional</span>`}${radio && g.min === 0 && n ? h`<button type="button" class="link" data-clear="${g.id}">Limpar</button>` : ''}</div>
          <p class="rule">${C.groupRule(g)}${g.max > 1 ? ` · ${n} de ${g.max}` : ''}</p>
          ${g.options.map(o => {
            const on = sel.includes(o.id); const dis = !o.available || (!radio && !on && n >= g.max);
            return h`<label class="opt ${radio ? '' : 'chk'} ${dis ? 'dis' : ''}"><input type="${radio ? 'radio' : 'checkbox'}" name="g-${g.id}" value="${o.id}" data-g="${g.id}" ${on ? raw('checked') : ''} ${dis ? raw('disabled') : ''}>
              <span class="mk"></span><span class="on">${o.name}${o.available ? '' : h` <span class="esg">Esgotado</span>`}</span>${Number(o.price_delta_cents) ? h`<span class="ov">+ ${brl(o.price_delta_cents)}</span>` : ''}</label>`;
          })}</fieldset>`;
      }));
      const missing = res.problems.filter(x => x.kind === 'min').map(x => x.group);
      const total = C.unitPrice(p, sel) * qty;
      setHtml(dlg.querySelector('#pg-foot'), h`<div class="sf-stepper"><button type="button" data-q="-1" aria-label="Menos um">${icon('minus')}</button><output aria-label="Quantidade">${qty}</output><button type="button" data-q="1" aria-label="Mais um">${icon('plus')}</button></div>
        <button type="button" class="btn accent" data-ok ${res.ok ? '' : 'disabled'}>${res.ok ? `${edit ? 'Salvar' : 'Adicionar'} · ${brl(total)}` : `Falta escolher: ${missing[0] ?? 'opções'}`}</button>`);
    };
    const notes = dlg.querySelector('#pg-notes'); const count = dlg.querySelector('#pg-count');
    const cnt = () => { count.textContent = `${notes.value.length}/200`; }; notes.addEventListener('input', cnt); cnt();
    dlg.addEventListener('change', e => {
      const el = e.target; if (!el.dataset.g) return;
      const g = p.groups.find(x => x.id === el.dataset.g); const ids = g.options.map(o => o.id);
      if (g.max === 1) sel = [...sel.filter(id => !ids.includes(id)), el.value];
      else sel = el.checked ? [...sel, el.value] : sel.filter(id => id !== el.value);
      paint();
    });
    dlg.addEventListener('click', e => {
      if (e.target.closest('[data-close]')) return dlg.close();
      const clr = e.target.closest('[data-clear]');
      if (clr) { const g = p.groups.find(x => x.id === clr.dataset.clear); sel = sel.filter(id => !g.options.some(o => o.id === id)); return paint(); }
      const dq = e.target.closest('[data-q]'); if (dq) { qty = Math.max(1, Math.min(50, qty + Number(dq.dataset.q))); return paint(); }
      if (e.target.closest('[data-ok]')) {
        if (!C.checkChoices(p, sel).ok) return;
        if (edit) S.lines = C.removeLine(S.lines, edit.key);
        S.lines = C.addLine(S.lines, { productId: p.id, optionIds: sel, notes: notes.value, qty });
        saveCart(); paintCart(); dlg.close(); toast(edit ? 'Item atualizado' : `${p.name} na sacola`);
      }
    });
    paint();
  }

  const openCart = () => sheet(h`<div class="sh-h"><h2>Seu pedido</h2>${closeBtn}</div><div class="sh-b" id="sf-cartsheet">${cartInner()}</div>`).addEventListener('click', e => { if (e.target.closest('[data-close]')) e.currentTarget.close(); });

  // ═════════════ checkout ═════════════
  function initCheckout() {
    const me = S.me ?? {};
    const mods = S.info.modalities, pays = S.info.payment_methods;
    S.co = {
      modality: mods.includes(me.modality) ? me.modality : mods[0], method: pays.includes(me.method) ? me.method : pays[0],
      name: me.name ?? '', phone: me.phone ?? '', email: me.email ?? '', remember: C.consentDefaults(me).remember,
      district: me.district ?? '', street: me.street ?? '', number: me.number ?? '', complement: me.complement ?? '', reference: me.reference ?? '',
      notes: '', change: '', couponInput: '', coupon: '', couponMsg: '', wa: C.consentDefaults(me).wa, mk: C.consentDefaults(me).mk,
      quote: null, qErr: { district: '', general: '' }, qSeq: 0,
    };
  }

  const payload = (withToken) => {
    const f = S.co; const b = branch();
    return C.buildPayload({
      branchId: S.branchId, modality: f.modality, method: f.method, customer: { name: f.name, phone: f.phone, email: f.email },
      address: { street: f.street || (withToken ? '' : 'a informar'), number: f.number, complement: f.complement, district: f.district, city: b?.city, state: b?.state, reference: f.reference },
      notes: f.notes, changeFor: withToken ? f.change : '', coupon: f.coupon, lines: S.lines, consent: { whatsapp: f.wa, marketing: f.mk },
      checkoutToken: withToken ? S.checkoutToken : undefined, expectedTotal: withToken ? S.co.quote?.total_cents : undefined,
    });
  };

  let qTimer = null;
  const scheduleQuote = () => { clearTimeout(qTimer); qTimer = setTimeout(runQuote, 250); };
  async function runQuote() {
    const f = S.co; if (!f || !$('#co-sum')) return;
    const seq = ++f.qSeq; const sm = C.summarize(S.lines, S.index);
    f.qErr = { district: '', general: '' };
    const done = () => { if (seq === f.qSeq) paintSummary(); };
    if (!S.info.payment_methods.length) { f.quote = null; f.qErr.general = C.storeError({ code: 'payments_not_configured' }); return done(); }
    if (f.modality === 'delivery' && !f.district) { f.quote = null; return done(); }
    const ask = async p => db.rpc('store_quote', { slug, in: p });
    try {
      let q;
      try { q = await ask(payload(false)); }
      catch (e) {
        if (e.code !== 'coupon_invalid' || !f.coupon) throw e;
        f.couponMsg = C.storeError(e); f.coupon = ''; f.couponInput = '';
        q = await ask(payload(false));
      }
      if (seq !== f.qSeq) return;
      f.quote = q;
    } catch (e) {
      if (seq !== f.qSeq) return;
      f.quote = null;
      if (e.code === 'delivery_unavailable') f.qErr.district = C.storeError(e); else f.qErr.general = C.storeError(e);
      if (!['delivery_unavailable', 'below_minimum', 'store_closed', 'store_unavailable', 'payments_not_configured'].includes(e.code)) console.warn('cotação:', e.code, e.detail);
    }
    done();
  }

  function paintSummary() {
    const f = S.co; const el = $('#co-sum'); if (!el) return;
    const sm = C.summarize(S.lines, S.index); const q = f.quote;
    const dist = $('#co-dist-msg'); if (dist) dist.textContent = f.qErr.district;
    const cm = $('#co-coupon-msg'); if (cm) { cm.className = f.coupon && q?.coupon_code ? 'ok-line' : 'err'; cm.textContent = f.coupon && q?.coupon_code ? `Cupom ${q.coupon_code} aplicado.` : f.couponMsg; }
    const ci = $('#co-coupon'); if (ci) { ci.value = f.coupon || f.couponInput; ci.disabled = !!f.coupon; }
    const cb = $('#co-coupon-btn'); if (cb) { cb.textContent = f.coupon ? 'Remover' : 'Aplicar'; cb.dataset.act = f.coupon ? 'coupon-off' : 'coupon-on'; }
    const eta = S.info.prep_time_min + (f.modality === 'delivery' ? S.info.delivery_time_min : 0);
    setHtml(el, h`<div class="sum">
      <div class="line"><span>Subtotal</span><span class="lead"></span><span class="v">${brl(q?.subtotal_cents ?? sm.subtotal)}</span></div>
      ${q && Number(q.discount_cents) ? h`<div class="line disc"><span>Desconto (${q.coupon_code})</span><span class="lead"></span><span class="v">− ${brl(q.discount_cents)}</span></div>` : ''}
      ${f.modality === 'delivery' ? h`<div class="line"><span>Entrega</span><span class="lead"></span><span class="v">${q ? (Number(q.delivery_fee_cents) ? brl(q.delivery_fee_cents) : 'Grátis') : '–'}</span></div>` : ''}
      <div class="line tot"><span>Total</span><span class="lead"></span><span class="v">${q ? brl(q.total_cents) : '–'}</span></div>
      <small class="hint">Previsão: cerca de ${eta} minutos depois que a loja confirmar o pedido.</small></div>
      ${f.qErr.general ? h`<div class="alert bad">${icon('alert')}<span>${f.qErr.general}</span></div>` : ''}`);
    const ok = $('#co-submit'); if (ok) { ok.disabled = !canOrder(); setHtml(ok, q ? `Fazer pedido · ${brl(q.total_cents)}` : 'Fazer pedido'); }
  }

  function openCheckout() {
    if (!canOrder()) return toast(closedWhy() || 'A loja não está recebendo pedidos agora.', 'err');
    closeAll();
    if (!S.co) initCheckout();
    const f = S.co, i = S.info, b = branch();
    const dlg = sheet(h`<div class="sh-h"><h2>Finalizar pedido</h2>${closeBtn}</div>
      <form class="sh-b" id="co-form" novalidate autocomplete="on">
        <fieldset class="sec"><legend>Como você quer receber?</legend>
          <div class="seg" id="co-mod">${i.modalities.map(m => h`<button type="button" data-act="mod" data-id="${m}" aria-pressed="${f.modality === m}">${MOD[m]}<small>${m === 'delivery' ? `~${i.prep_time_min + i.delivery_time_min} min` : `~${i.prep_time_min} min`}</small></button>`)}</div></fieldset>
        <fieldset class="sec" id="co-addr" ${f.modality === 'delivery' ? '' : 'hidden'}><legend>Endereço de entrega</legend>
          <p class="hint">Entregamos em ${b?.city ?? 'nossa cidade'}${b?.state ? `/${b.state}` : ''}. Escolha o bairro para ver a taxa.</p>
          <div class="field" data-f="district"><label for="co-district">Bairro</label><select id="co-district" name="district" autocomplete="off"><option value="">Escolha o bairro</option>${C.districtOptions(S.zones).map(d => h`<option value="${d.district}" ${d.district === f.district ? raw('selected') : ''}>${d.district} · ${C.feeText(d)}</option>`)}</select><span class="err" id="co-dist-msg"></span></div>
          <div class="row2 rua"><div class="field" data-f="street"><label for="co-street">Rua</label><input id="co-street" name="street" value="${f.street}" autocomplete="address-line1" maxlength="120"><span class="err" data-err></span></div><div class="field"><label for="co-number">Número</label><input id="co-number" name="number" value="${f.number}" inputmode="numeric" maxlength="12"></div></div>
          <div class="row2"><div class="field"><label for="co-complement">Complemento</label><input id="co-complement" name="complement" value="${f.complement}" maxlength="60"></div><div class="field"><label for="co-reference">Ponto de referência</label><input id="co-reference" name="reference" value="${f.reference}" maxlength="100"></div></div></fieldset>
        <fieldset class="sec" id="co-pick" ${f.modality === 'pickup' ? '' : 'hidden'}><legend>Retirada</legend><p>${b ? addrLine(b) : 'Endereço da loja'}</p></fieldset>
        <fieldset class="sec"><legend>Seus dados</legend>
          <div class="field" data-f="name"><label for="co-name">Nome</label><input id="co-name" name="name" value="${f.name}" autocomplete="name" maxlength="120"><span class="err" data-err></span></div>
          <div class="field" data-f="phone"><label for="co-phone">WhatsApp ou telefone, com DDD</label><input id="co-phone" name="phone" value="${f.phone}" inputmode="tel" autocomplete="tel" maxlength="16" placeholder="(41) 99999-0000"><span class="err" data-err></span></div>
          <div class="field" data-f="email"><label for="co-email">E-mail (opcional)</label><input id="co-email" name="email" type="email" value="${f.email}" autocomplete="email" maxlength="160"><span class="err" data-err></span></div></fieldset>
        <fieldset class="sec"><legend>Como vai pagar?</legend>
          ${i.payment_methods.length ? h`<div class="seg ${i.payment_methods.length > 2 ? 'three' : ''}" id="co-pay">${i.payment_methods.map(m => h`<button type="button" data-act="pay" data-id="${m}" aria-pressed="${f.method === m}">${PAYN[m]?.[0] ?? m}<small>${PAYN[m]?.[1] ?? ''}</small></button>`)}</div>
            ${f.method === 'cash' ? h`<div class="field"><label for="co-change">Precisa de troco? Para quanto (opcional)</label><input id="co-change" name="change" inputmode="decimal" value="${f.change}" placeholder="Ex.: 50,00" maxlength="12"></div>` : ''}
            <p class="hint">Você paga na ${f.modality === 'delivery' ? 'entrega' : 'retirada'}, direto à loja. Nada é cobrado pelo site. A loja confirma o pedido antes de começar o preparo.</p>` : h`<div class="alert bad">${icon('alert')}<span>A loja ainda não definiu como receber o pagamento.</span></div>`}</fieldset>
        <fieldset class="sec"><legend>Cupom</legend>
          <div class="coupon"><div class="field"><input id="co-coupon" name="coupon" value="${f.coupon || f.couponInput}" placeholder="Tem um cupom?" autocomplete="off" autocapitalize="characters" maxlength="30" aria-label="Código do cupom" ${f.coupon ? raw('disabled') : ''}><span id="co-coupon-msg"></span></div>
          <button type="button" class="btn" id="co-coupon-btn" data-act="${f.coupon ? 'coupon-off' : 'coupon-on'}">${f.coupon ? 'Remover' : 'Aplicar'}</button></div></fieldset>
        <div class="field"><label for="co-notes">Observações do pedido (opcional)</label><textarea id="co-notes" name="notes" maxlength="500" placeholder="Ex.: tocar a campainha duas vezes">${f.notes}</textarea></div>
        <div id="co-sum"></div>
        <fieldset class="sec"><legend>Avisos e privacidade</legend>
          <label class="sf-check"><input type="checkbox" name="wa" ${f.wa ? raw('checked') : ''}><span>Quero receber o andamento deste pedido por WhatsApp (opcional).</span></label>
          <label class="sf-check"><input type="checkbox" name="mk" ${f.mk ? raw('checked') : ''}><span>Aceito receber promoções desta loja (opcional; você retira quando quiser).</span></label>
          <label class="sf-check"><input type="checkbox" name="remember" ${f.remember ? raw('checked') : ''}><span>Lembrar meus dados neste aparelho para o próximo pedido.</span></label>
          <p class="hint">Usamos seu nome, telefone e endereço para fazer, entregar e cobrar este pedido. Você acompanha o pedido sem marcar nada acima.</p>
          <button type="button" class="btn sm" data-act="privacy-notice">Ler o aviso de privacidade</button></fieldset>
        <p class="err" id="co-err" role="alert"></p>
      </form>
      <div class="sh-f"><button type="button" class="btn" data-close>Voltar</button><button type="button" class="btn accent" id="co-submit" data-act="place" disabled>Fazer pedido</button></div>`,
    () => { clearTimeout(qTimer); });
    dlg.querySelector('#co-form').addEventListener('submit', e => e.preventDefault());
    dlg.addEventListener('click', e => { if (e.target.closest('[data-close]')) dlg.close(); });
    paintSummary(); runQuote();
  }

  // campos do checkout (delegado na raiz: as janelas ficam dentro dela)
  function onField(e) {
    const el = e.target; const f = S.co; if (!f || !el.closest('#co-form')) return;
    const n = el.name; if (!n) return;
    if (n === 'phone') el.value = C.maskPhone(el.value);
    if (el.type === 'checkbox') f[n] = el.checked; else if (n === 'coupon') f.couponInput = el.value.toUpperCase(); else f[n] = el.value;
    el.closest('.field')?.classList.remove('bad'); el.closest('.field')?.querySelector('[data-err]')?.replaceChildren();
    if (n === 'district') { f.qErr.district = ''; scheduleQuote(); }
  }

  function validate() {
    const f = S.co; let first = null;
    const bad = (field, msg) => { const w = $(`#co-form [data-f="${field}"]`); w?.classList.add('bad'); const er = w?.querySelector('[data-err],.err'); if (er) er.textContent = msg; first ??= w?.querySelector('input,select'); };
    if (f.name.trim().length < 2) bad('name', 'Informe seu nome.');
    if (!C.phoneOk(f.phone)) bad('phone', 'Confira o telefone, com DDD.');
    if (f.email.trim() && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(f.email.trim())) bad('email', 'Confira o e-mail.');
    if (f.modality === 'delivery') { if (!f.district) bad('district', 'Escolha o bairro.'); if (!f.street.trim()) bad('street', 'Informe a rua.'); }
    first?.focus();
    return !first;
  }

  async function place(btn) {
    const f = S.co; $('#co-err').textContent = '';
    if (!validate()) return;
    if (!f.quote) await runQuote();
    if (!f.quote) { $('#co-err').textContent = f.qErr.district || f.qErr.general || 'Confira os dados do pedido antes de continuar.'; return; }
    let r;
    btn.disabled = true;
    try { r = await db.rpc('create_order', { slug, in: payload(true) }); }
    catch (e) {
      btn.disabled = false;
      if (e.code === 'price_changed') { await runQuote(); $('#co-err').textContent = C.storeError(e); return; }
      $('#co-err').textContent = C.storeError(e);
      if (['product_unavailable', 'option_unavailable', 'option_invalid', 'store_closed'].includes(e.code)) { await loadStore(); paintTop(); paintCart(); }
      return;
    }
    S.orders = [{ token: r.public_token, number: r.display_number, total: r.total_cents, at: new Date().toISOString(), modality: f.modality }, ...S.orders.filter(o => o.token !== r.public_token)].slice(0, 20);
    save('orders', S.orders);
    S.me = f.remember ? { name: f.name, phone: f.phone, email: f.email, district: f.district, street: f.street, number: f.number, complement: f.complement, reference: f.reference, modality: f.modality, method: f.method, wa: f.wa, mk: f.mk, remember: true } : { remember: false };
    save('me', S.me);
    S.lines = []; saveCart(); S.checkoutToken = crypto.randomUUID(); S.co = null;
    closeAll(); paintCart();
    location.hash = `${home}/pedido/${r.public_token}`;
  }

  // ═════════════ acompanhamento ═════════════
  const stClass = s => s === 'cancelled' ? 'bad' : s === 'pending_confirmation' ? 'warn' : s === 'completed' ? 'ok' : s === 'out_for_delivery' || s === 'ready' ? 'ok' : '';
  function trackHint(t) {
    switch (t.status) {
      case 'pending_confirmation': return 'Recebemos o seu pedido. A loja vai confirmar em breve (ela pode ligar para você). O pagamento é feito na entrega ou na retirada.';
      case 'confirmed': return t.promised_at ? `${t.delay ? 'Previsão original' : 'Previsão'}: ${hhmm(t.promised_at)}.` : 'A loja recebeu o seu pedido.';
      case 'preparing': return t.promised_at ? `Estamos preparando. ${t.delay ? 'Previsão original' : 'Previsão'}: ${hhmm(t.promised_at)}.` : 'Estamos preparando o seu pedido.';
      case 'ready': return t.modality === 'delivery' ? 'Pronto! Falta o entregador sair.' : 'Pronto! Pode vir retirar.';
      case 'out_for_delivery': return 'O entregador está a caminho.';
      case 'completed': return t.modality === 'delivery' ? 'Pedido entregue. Bom apetite!' : 'Pedido retirado. Bom apetite!';
      case 'cancelled': return 'Este pedido foi cancelado.';
      default: return '';
    }
  }

  const headline = t => ({ pending_confirmation: 'Aguardando a loja confirmar', confirmed: 'Pedido confirmado', preparing: 'Estamos preparando', out_for_delivery: 'Está a caminho!' }[t.status]
    ?? (t.status === 'ready' ? (t.modality === 'delivery' ? 'Pronto, quase saindo' : 'Pronto para retirar') : C.customerStatus(t.status, t.modality)));
  let lastTrack = '', cd = null;
  async function showTrack(token, first = false) {
    let t;
    try { t = await db.rpc('track_order', { public_token: token }); }
    catch (e) { if (first && S.route?.token === token) setHtml($('#sf-main'), h`<div class="page"><a class="btn back" href="${home}">${icon('left')}Voltar ao cardápio</a><div class="sf-empty"><p>${C.storeError(e)}</p></div></div>`); return; }
    if (S.route?.page !== 'track' || S.route.token !== token) return;                 // a pessoa já saiu desta tela
    if (!t) { if (first) setHtml($('#sf-main'), h`<div class="page"><a class="btn back" href="${home}">${icon('left')}Voltar ao cardápio</a><div class="sf-empty"><p>Não encontramos esse pedido. Confira o link.</p></div></div>`); return; }
    const sig = JSON.stringify(t); if (sig === lastTrack && !first) return;
    lastTrack = sig;
    const pending = t.status === 'pending_confirmation';
    const idx = C.progressIndex(t.status, t.modality);
    const steps = C.progressSteps(t.modality);
    const b = branch();
    const refund = t.refund;
    setHtml($('#sf-main'), h`<div class="page">
      <a class="btn back" href="${home}">${icon('left')}Voltar ao cardápio</a>
      <section class="sf-panel" aria-live="polite">
        <div class="ord-h"><span class="sf-num">#${String(t.number).padStart(3, '0')}</span><span>${MOD[t.modality] ?? t.modality}</span><span class="st ${stClass(t.status)}">${C.customerStatus(t.status, t.modality)}</span></div>
        ${t.status === 'cancelled' ? h`<div class="center"><div class="ok-ic bad">${icon('x')}</div><h2>Pedido cancelado</h2></div>`
          : t.status === 'completed' ? h`<div class="center"><div class="ok-ic">${icon('check')}</div><h2>${C.customerStatus(t.status, t.modality)}</h2></div>`
          : h`<h2>${headline(t)}</h2>`}
        <p class="muted">${trackHint(t)}</p>
        ${t.delay ? h`<div class="alert" id="sf-delay" role="status">${icon('clock')}<span>Estamos com um pequeno atraso no preparo do seu pedido. A cozinha já está cuidando dele. Aviso das ${hhmm(t.delay.flagged_at)}.${t.store?.phone ? ' Se preferir, ligue para a loja.' : ''}</span></div>` : ''}
        ${t.status !== 'cancelled' && !pending ? h`<div class="track" aria-label="Etapas do pedido">${steps.map(([, label], n) => h`<div class="${n <= idx ? 'on' : ''}">${label}</div>`)}</div>` : ''}
        ${refund ? h`<div class="alert info">${icon('alert')}<span>Devolução${refund.amount_cents ? ` de ${brl(refund.amount_cents)}` : ''} registrada pela loja.</span></div>` : ''}
      </section>
      ${t.payment && t.payment.status === 'pending' && t.status !== 'cancelled' ? h`<section class="sf-panel"><h2>Pagamento na ${t.modality === 'delivery' ? 'entrega' : 'retirada'}</h2><p>${PAYN[t.payment.method]?.[0] ?? t.payment.method}: <b>${brl(t.payment.amount_cents)}</b>${t.payment.change_for_cents ? ` · troco para ${brl(t.payment.change_for_cents)}` : ''}</p><p class="hint">Nada é cobrado pelo site: você paga direto à loja.</p></section>` : ''}
      <section class="sf-panel"><h2>Itens</h2>
        <div class="cl">${t.items.map(l => h`<div class="cl-i"><div><b>${l.quantity}× ${l.name}</b>${l.options?.length ? h`<small>${l.options.map(o => o.name ?? o).join(', ')}</small>` : ''}${l.notes ? h`<small>Obs.: ${l.notes}</small>` : ''}</div><div class="v">${brl(l.line_total_cents)}</div></div>`)}</div>
        <div class="sum"><div class="line"><span>Subtotal</span><span class="lead"></span><span class="v">${brl(t.subtotal_cents)}</span></div>
          ${Number(t.discount_cents) ? h`<div class="line disc"><span>Desconto</span><span class="lead"></span><span class="v">− ${brl(t.discount_cents)}</span></div>` : ''}
          ${t.modality === 'delivery' ? h`<div class="line"><span>Entrega</span><span class="lead"></span><span class="v">${Number(t.delivery_fee_cents) ? brl(t.delivery_fee_cents) : 'Grátis'}</span></div>` : ''}
          <div class="line tot"><span>Total</span><span class="lead"></span><span class="v">${brl(t.total_cents)}</span></div></div>
        ${t.payment ? h`<p class="hint">Pagamento: ${PAYN[t.payment.method]?.[0] ?? t.payment.method} · ${{ pending: 'a pagar na entrega ou retirada', approved: 'recebido', cancelled: 'cancelado', refunded: 'devolvido', partially_refunded: 'devolvido em parte' }[t.payment.status] ?? t.payment.status}</p>` : ''}
        ${t.modality === 'pickup' && b ? h`<p class="hint">Retire em: ${addrLine(b)}</p>` : ''}</section>
      <section class="sf-panel"><h2>Andamento</h2><div class="tl">${[...t.timeline].reverse().map(x => h`<div><span>${hhmm(x.at)}</span><b>${C.customerStatus(x.status, t.modality)}</b></div>`)}</div></section>
      <a class="btn" href="${home}/pedido/${token}/privacidade">Meus dados e privacidade</a>
      <div class="row2">
        ${t.store?.phone ? h`<a class="btn" href="tel:${t.store.phone}">${icon('phone')}Ligar para a loja</a>` : '<span></span>'}
        ${t.cancel_allowed ? h`<button type="button" class="btn danger" data-act="cancel-order" data-id="${token}">Cancelar pedido</button>` : '<span></span>'}
      </div></div>`);
    document.title = `Pedido #${t.number} · ${t.store?.name ?? ''}`;
  }

  const token = () => S.route?.token ?? '';

  async function cancelOrder(tok) {
    const dlg = sheet(h`<div class="sh-h"><h2>Cancelar o pedido?</h2>${closeBtn}</div><div class="sh-b"><p>Você ainda não pagou nada: é só confirmar o cancelamento.</p>
      <div class="field"><label for="cx-why">Motivo (opcional)</label><input id="cx-why" maxlength="200"></div><p class="err" id="cx-err" role="alert"></p></div>
      <div class="sh-f"><button type="button" class="btn" data-close>Manter o pedido</button><button type="button" class="btn danger" data-go>Cancelar pedido</button></div>`);
    dlg.addEventListener('click', async e => {
      if (e.target.closest('[data-close]')) return dlg.close();
      const go = e.target.closest('[data-go]'); if (!go) return;
      go.disabled = true;
      try {
        const r = await db.rpc('customer_cancel_order', { public_token: tok, reason: dlg.querySelector('#cx-why').value.trim() || undefined });
        dlg.close(); toast(Number(r?.refund_cents) ? 'Pedido cancelado. O reembolso foi solicitado.' : 'Pedido cancelado.'); await showTrack(tok);
      } catch (ex) { dlg.querySelector('#cx-err').textContent = C.storeError(ex); go.disabled = false; }
    });
  }

  // ═════════════ meus pedidos ═════════════
  async function showOrders() {
    setHtml($('#sf-main'), h`<div class="page"><a class="btn back" href="${home}">${icon('left')}Voltar ao cardápio</a><h2>Meus pedidos</h2><div class="orders" id="sf-orders-list"><div class="sf-skel"></div></div></div>`);
    if (!S.orders.length) return setHtml($('#sf-orders-list'), h`<div class="sf-empty"><p>Você ainda não fez pedidos neste aparelho.</p></div>`);
    const rows = await Promise.all(S.orders.slice(0, 10).map(async o => ({ o, t: await db.rpc('track_order', { public_token: o.token }).catch(() => null) })));
    if (S.route?.page !== 'orders') return;
    setHtml($('#sf-orders-list'), rows.map(({ o, t }) => h`<a class="ord" href="${home}/pedido/${o.token}"><div class="ord-h"><span class="sf-num">#${String(o.number).padStart(3, '0')}</span><span class="st ${t ? stClass(t.status) : ''}">${t ? C.customerStatus(t.status, t.modality) : 'Não encontrado'}</span></div><small>${new Date(o.at).toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' })} · ${brl(t?.total_cents ?? o.total)}</small></a>`));
  }

  // ═════════════ privacidade e direitos do titular (auditoria M5) ═════════════
  // O cliente chega aqui pelo link do pedido (o token prova que ele tem o link, não quem ele é): por isso a vitrine só ABRE os pedidos
  // de acesso, correção, eliminação e portabilidade; quem confere e responde é a loja.
  const dmy = d => d ? new Date(d).toLocaleDateString('pt-BR') : '';
  const backLink = h`<a class="btn back" href="${home}">${icon('left')}Voltar ao cardápio</a>`;
  async function noticeData() { if (!S.notice) S.notice = await db.rpc('privacy_notice', { slug }); return S.notice; }
  function noticeHtml(n) {
    const b = branch(); const quem = n.legal_name && n.legal_name !== n.name ? `${n.legal_name} (${n.name})` : n.name;
    return h`<div class="notice">
      <h3>Quem responde pelos seus dados</h3>
      <p><b>${quem}</b> decide para que usa os seus dados. O MarmitaFlow é a plataforma que guarda e processa os dados em nome da loja.</p>
      <p class="hint">${b ? `${b.name}: ${addrLine(b)}. ` : ''}${n.phone ? h`Telefone: <a href="tel:${n.phone}">${phoneFmt(n.phone)}</a>.` : ''}</p>
      <h3>Quais dados</h3>
      <p>Nome e telefone (obrigatórios), e-mail (se você informar), endereço de entrega, o que você pediu e a forma de pagamento escolhida. A loja não recebe dados de cartão pelo site: o pagamento é feito direto com ela, na entrega ou na retirada.</p>
      <h3>Para quê</h3>
      <p>Para fazer, entregar e cobrar o seu pedido. Os avisos do andamento por WhatsApp e as promoções só chegam se você marcar essas opções, e você retira quando quiser.</p>
      <h3>Por quanto tempo</h3>
      <p>${C.retentionText(n.retention_months)}</p>
      <h3>Seus direitos</h3>
      <p>Você pode saber quais dados a loja tem, corrigi-los, receber uma cópia, apagá-los e retirar os avisos. Abra o seu pedido e use «Meus dados e privacidade», ou ligue para a loja.</p>
      <p class="hint">Versão ${n.policy_version}. Texto de demonstração: precisa de revisão jurídica antes de valer para uma loja de verdade.</p></div>`;
  }
  async function openNotice() {
    let n = null; try { n = await noticeData(); } catch { /* mostra o aviso de erro abaixo */ }
    if (!n) return toast('Não foi possível abrir o aviso agora.', 'err');
    sheet(h`<div class="sh-h"><h2>Aviso de privacidade</h2>${closeBtn}</div><div class="sh-b">${noticeHtml(n)}</div>`).addEventListener('click', e => { if (e.target.closest('[data-close]')) e.currentTarget.close(); });
  }
  async function showNotice() {
    let n = null; try { n = await noticeData(); } catch { /* idem */ }
    if (S.route?.page !== 'notice') return;
    setHtml($('#sf-main'), h`<div class="page">${backLink}
      <section class="sf-panel"><h2>Aviso de privacidade</h2>${n ? noticeHtml(n) : h`<p>Não foi possível carregar o aviso agora.</p>`}</section>
      <p class="hint">Já fez um pedido? Abra-o em <a href="${home}/pedidos">Meus pedidos</a> e use «Meus dados e privacidade» para parar os avisos ou pedir os seus dados.</p></div>`);
  }
  async function showPrivacy(token) {
    let p;
    try { p = await db.rpc('my_privacy', { public_token: token }); }
    catch (e) { if (S.route?.page === 'privacy') setHtml($('#sf-main'), h`<div class="page">${backLink}<div class="sf-empty"><p>${C.storeError(e)}</p></div></div>`); return; }
    if (S.route?.page !== 'privacy' || S.route.token !== token) return;
    const avisos = [['whatsapp', 'Andamento do pedido por WhatsApp'], ['marketing', 'Promoções da loja']];
    const fone = p.store?.phone;
    setHtml($('#sf-main'), h`<div class="page">
      <a class="btn back" href="${home}/pedido/${token}">${icon('left')}Voltar ao pedido</a>
      <section class="sf-panel"><h2>Meus dados e privacidade</h2>
        <p class="muted">${p.store?.name ?? ''}${p.phone_hint ? ` · telefone cadastrado ${p.phone_hint}` : ''}</p>
        ${p.anonymized ? h`<div class="alert info">${icon('alert')}<span>Os dados deste cadastro foram apagados a pedido. Os pedidos ficam nas contas da loja, sem identificar você.</span></div>` : ''}</section>
      ${p.anonymized ? '' : h`<section class="sf-panel"><h2>Avisos</h2>
        <div class="cl">${avisos.map(([k, titulo]) => { const c = p.consents?.[k] ?? {}; return h`<div class="cl-i"><div><b>${titulo}</b><small>${c.active ? `Ativo desde ${dmy(c.at)}` : c.at ? `Desativado em ${dmy(c.at)}` : 'Desativado'}</small></div>
          <button type="button" class="btn sm" data-act="consent" data-id="${k}:${c.active ? 'off' : 'on'}">${c.active ? 'Parar de receber' : 'Receber'}</button></div>`; })}</div>
        <p class="hint">Sem estes avisos você continua acompanhando o pedido por esta página.</p></section>
      <section class="sf-panel"><h2>Meus direitos</h2>
        <p class="muted">A loja confere quem está pedindo antes de entregar ou apagar dados, e responde pelo telefone cadastrado.</p>
        <div class="cl">${C.REQUEST_TYPES.map(r => h`<div class="cl-i"><div><b>${r.title}</b><small>${r.hint}</small></div><button type="button" class="btn sm" data-act="ask" data-id="${r.type}">Pedir</button></div>`)}</div>
        ${p.requests?.length ? h`<h3>Meus pedidos à loja</h3>
          <div class="cl">${p.requests.map(r => h`<div class="cl-i"><div><b>${C.requestTitle(r.type)}</b><small>feito em ${dmy(r.opened_at)}${r.closed_at ? ` · fechado em ${dmy(r.closed_at)}` : ''}</small></div><span class="v">${C.REQUEST_STATUS[r.status] ?? r.status}</span></div>`)}</div>
          ${p.requests.some(r => r.status === 'rejected') ? h`<p class="hint">Se um pedido foi recusado, ligue para a loja para saber o motivo.</p>` : ''}` : ''}</section>`}
      <section class="sf-panel"><h2>Neste aparelho</h2>
        <p class="muted">Apaga deste aparelho o nome, o telefone e o endereço lembrados e a lista «Meus pedidos». Este pedido continua acessível por este link.</p>
        <button type="button" class="btn" data-act="forget-me">Esquecer meus dados neste aparelho</button></section>
      <section class="sf-panel"><h2>Aviso de privacidade</h2>
        <div class="row2"><button type="button" class="btn" data-act="privacy-notice">Ler o aviso</button>${fone ? h`<a class="btn" href="tel:${fone}">${icon('phone')}Ligar para a loja</a>` : '<span></span>'}</div></section></div>`);
    document.title = `Meus dados · ${p.store?.name ?? ''}`;
  }
  async function setConsent(v) {
    const [purpose, to] = v.split(':');
    await db.rpc('my_set_consent', { public_token: token(), purpose, granted: to === 'on' });
    toast(to === 'on' ? 'Pronto: você vai receber.' : 'Pronto: você não vai mais receber.');
    await showPrivacy(token());
  }
  function openAsk(type) {
    const r = C.REQUEST_TYPES.find(x => x.type === type); if (!r) return;
    const apagar = type === 'deletion';
    const dlg = sheet(h`<div class="sh-h"><h2>${r.title}</h2>${closeBtn}</div><div class="sh-b"><p>${r.hint}</p>
      <div class="field"><label for="rq-note">${type === 'correction' ? 'O que precisa ser corrigido?' : 'Quer acrescentar algo? (opcional)'}</label><textarea id="rq-note" maxlength="500"></textarea></div>
      <p class="err" id="rq-err" role="alert"></p></div>
      <div class="sh-f"><button type="button" class="btn" data-close>Voltar</button><button type="button" class="btn ${apagar ? 'danger' : 'accent'}" data-go>${apagar ? 'Pedir para apagar' : 'Enviar pedido'}</button></div>`);
    dlg.addEventListener('click', async e => {
      if (e.target.closest('[data-close]')) return dlg.close();
      const go = e.target.closest('[data-go]'); if (!go) return;
      go.disabled = true;
      try {
        const res = await db.rpc('my_open_request', { public_token: token(), type, note: dlg.querySelector('#rq-note').value.trim() || undefined });
        dlg.close(); toast(res?.already_open ? 'Você já tem um pedido igual em andamento.' : 'Pedido enviado. A loja vai responder.'); await showPrivacy(token());
      } catch (ex) { dlg.querySelector('#rq-err').textContent = C.storeError(ex); go.disabled = false; }
    });
  }

  // ═════════════ rotas ═════════════
  function parse() {
    const parts = location.hash.replace(/^#\/?/, '').split('/').filter(Boolean).slice(2);   // depois de «loja/<slug>»
    if (parts[0] === 'pedido' && parts[1] && parts[2] === 'privacidade') return { page: 'privacy', token: parts[1] };
    if (parts[0] === 'pedido' && parts[1]) return { page: 'track', token: parts[1] };
    if (parts[0] === 'privacidade') return { page: 'notice' };
    if (parts[0] === 'pedidos') return { page: 'orders' };
    return { page: 'menu' };
  }
  async function navigate() {
    clearTimers(); lastTrack = ''; closeAll();
    S.route = S.info ? parse() : { page: 'notfound' };
    paintTop();
    window.scrollTo({ top: 0 });
    if (S.route.page === 'notfound') {
      setHtml($('#sf-main'), h`<div class="page"><div class="sf-empty"><h2>Loja não encontrada</h2><p>O endereço <b>${slug}</b> não existe ou a loja não está recebendo pedidos.</p><a class="btn" href="#/">Abrir o painel do restaurante</a></div></div>`);
    } else if (S.route.page === 'track') {
      await showTrack(S.route.token, true);
      every(() => { if (!document.hidden && !dialogs().length) showTrack(S.route.token); }, 4000);
    } else if (S.route.page === 'privacy') await showPrivacy(S.route.token);
    else if (S.route.page === 'notice') await showNotice();
    else if (S.route.page === 'orders') await showOrders();
    else {
      paintMenuPage();
      every(async () => { if (document.hidden || dialogs().length) return; try { const before = JSON.stringify(S.menu) + JSON.stringify(S.info); await loadStore(); if (before !== JSON.stringify(S.menu) + JSON.stringify(S.info)) { paintTop(); paintMenu(); paintCart(); } } catch { /* tenta na próxima */ } }, 20000);
    }
    paintCart();
  }

  // ── eventos ──
  const handlers = {
    open: id => { const p = S.index.get(id); if (p?.available) openProduct(p); },
    quick: id => {
      const p = S.index.get(id); if (!p?.available) return;
      if (p.groups?.length) return openProduct(p);
      S.lines = C.addLine(S.lines, { productId: id }); saveCart(); paintCart(); toast(`${p.name} na sacola`);
    },
    cat: id => $(`#cat-${id}`)?.scrollIntoView({ behavior: 'smooth', block: 'start' }),
    cart: () => openCart(),
    inc: key => { const l = S.lines.find(x => x.key === key); if (l) bump(key, l.qty + 1); },
    dec: key => { const l = S.lines.find(x => x.key === key); if (l) bump(key, l.qty - 1); },
    del: key => { S.lines = C.removeLine(S.lines, key); saveCart(); paintCart(); },
    edit: key => { const l = S.lines.find(x => x.key === key); const p = l && S.index.get(l.productId); if (p) { closeAll(); openProduct(p, l); } },
    clean: () => { const bad = new Set(C.summarize(S.lines, S.index).problems.map(l => l.key)); S.lines = S.lines.filter(l => !bad.has(l.key)); saveCart(); paintCart(); },
    checkout: () => openCheckout(),
    mod: id => { S.co.modality = id; S.co.qErr.district = ''; document.querySelectorAll('#co-mod button').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.id === id))); $('#co-addr').hidden = id !== 'delivery'; $('#co-pick').hidden = id !== 'pickup'; scheduleQuote(); },
    pay: id => { S.co.method = id; document.querySelectorAll('#co-pay button').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.id === id))); scheduleQuote(); },
    'coupon-on': () => { const v = S.co.couponInput.trim(); S.co.couponMsg = ''; if (!v) { S.co.couponMsg = 'Digite o código do cupom.'; return paintSummary(); } S.co.coupon = v; return runQuote(); },
    'coupon-off': () => { S.co.coupon = ''; S.co.couponInput = ''; S.co.couponMsg = ''; return runQuote(); },
    place: (id, el) => place(el),
    'cancel-order': id => cancelOrder(id),
    'privacy-notice': () => openNotice(),
    consent: v => setConsent(v),
    ask: type => openAsk(type),
    'forget-me': () => { S.me = { remember: false }; S.orders = []; save('me', S.me); save('orders', S.orders); toast('Pronto: este aparelho esqueceu os seus dados.'); },
  };
  const onClick = async e => {
    const el = e.target.closest('[data-act]'); if (!el || !root.contains(el)) return;
    const fn = handlers[el.dataset.act]; if (!fn) return;
    if (el.disabled) return;
    try { await fn(el.dataset.id, el, e); } catch (ex) { toast(C.storeError(ex), 'err'); if (!ex?.code) console.error(ex); }
  };
  const onKey = e => { if ((e.key === 'Enter' || e.key === ' ') && e.target.matches?.('.item[data-act="open"]')) { e.preventDefault(); handlers.open(e.target.dataset.id); } };
  const onSearch = e => { if (e.target.id === 'sf-q') { S.q = e.target.value; paintMenu(); } };
  const onVisible = () => { if (!document.hidden && S.route?.page === 'track') showTrack(S.route.token); };
  root.addEventListener('click', onClick); root.addEventListener('keydown', onKey);
  root.addEventListener('input', onSearch); root.addEventListener('input', onField); root.addEventListener('change', onField);
  document.addEventListener('visibilitychange', onVisible);
  stops.push(() => { root.removeEventListener('click', onClick); root.removeEventListener('keydown', onKey); root.removeEventListener('input', onSearch); root.removeEventListener('input', onField); root.removeEventListener('change', onField); document.removeEventListener('visibilitychange', onVisible); });

  // ── subida ──
  root.hidden = false; shell();
  try { await loadStore(); } catch (e) { console.error('vitrine:', e); S.info = null; }
  await navigate();
  return {
    slug, navigate,
    destroy() { clearTimers(); clearTimeout(qTimer); stops.forEach(f => f()); closeAll(); document.body.style.overflow = ''; setHtml(root, ''); root.hidden = true; },
  };
}
