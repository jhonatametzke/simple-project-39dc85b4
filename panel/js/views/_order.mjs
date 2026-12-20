// Peças compartilhadas pelas telas de pedido: detalhe do pedido, ações, cancelamento, entregador e problema de entrega.
import { h, raw, setHtml, brl, hhmm, dmyhm, phoneFmt, MOD, CHANNEL, PAY, orderLabel, stClass, DELIVERY_STATUS, PROBLEM, RESOLUTION,
         openDialog, confirmBox, wire, toast, errMsg, badge, field, options, icon, reais, cents, empty } from '../ui.mjs';

export const addressLine = a => !a ? '' : [`${a.street ?? ''}${a.number ? ', ' + a.number : ''}`, a.complement, a.district, a.city && `${a.city}${a.state ? '/' + a.state : ''}`].filter(Boolean).join(' · ');

const NEXT = {
  pending_confirmation: { to: 'confirmed', label: 'Confirmar pedido', perm: 'orders.confirm' },
  confirmed: { to: 'preparing', label: 'Começar a preparar', perm: 'kitchen.update' },
  preparing: { to: 'ready', label: 'Marcar como pronto', perm: 'kitchen.update' },
};
const DONE_LABEL = { pickup: 'Entregue ao cliente (retirada)', dine_in: 'Servido ao cliente' };

export async function loadOrder(ctx, id) {
  const [o] = await ctx.select('orders', { where: { id } });
  if (!o) return null;
  const [items, pays, refunds, hist, notes, dels, cancel] = await Promise.all([
    ctx.select('order_items', { where: { order_id: id } }),
    ctx.select('payments', { where: { order_id: id }, order: [['created_at']] }),
    ctx.select('refunds', { where: { order_id: id }, order: [['created_at']] }),
    ctx.select('order_status_history', { where: { order_id: id }, order: [['created_at']] }),
    ctx.can('orders.read') ? ctx.select('order_notes', { where: { order_id: id }, order: [['created_at']] }) : [],
    o.modality === 'delivery' && ctx.canAny('deliveries.read', 'deliveries.operate') ? ctx.select('deliveries', { where: { order_id: id } }) : [],
    ctx.select('order_cancellations', { where: { order_id: id } }),
  ]);
  const optRows = items.length ? await ctx.select('order_item_options', { where: { order_item_id: ['in', items.map(i => i.id)] } }) : [];
  const delivery = dels[0] ?? null;
  let driver = null;
  if (delivery?.driver_id) driver = (await ctx.select('delivery_drivers', { where: { id: delivery.driver_id } }))[0] ?? null;
  return { o, items: items.map(i => ({ ...i, options: optRows.filter(x => x.order_item_id === i.id) })), pays, refunds, hist, notes, delivery, driver, cancel: cancel[0] ?? null };
}

const who = t => ({ user: 'equipe', customer: 'cliente', system: 'sistema', provider: 'pagamento' }[t] ?? t);

// O link do cliente não vem junto com o pedido: quem tem o link também cancela e reembolsa (rota do cliente). Só quem opera pedidos
// (orders.update) pode pedi-lo, e cada pedido fica na auditoria (função order_customer_link). Por isso só se busca ao clicar.
function renderBody(ctx, d, settings) {
  const { o, items, pays, refunds, hist, notes, delivery, driver } = d;
  const cust = o.customer_snapshot ?? {};
  const pay = pays[pays.length - 1];
  const canLink = ctx.can('orders.update');
  return h`
    <div class="stline"><span class="badge st" data-st="${stClass(o.status)}">${orderLabel(o.status, o.modality)}</span>
      <span class="badge">${MOD[o.modality] ?? o.modality}</span><span class="badge">${CHANNEL[o.channel] ?? o.channel}</span>
      <span class="mono-sm">criado às ${hhmm(o.created_at)}${o.promised_at && !['completed', 'cancelled'].includes(o.status) ? ` · prometido para ${hhmm(o.promised_at)}` : ''}</span></div>

    ${canLink && o.status === 'pending_confirmation' ? h`<div class="alert info">${icon('phone')}<span class="grow">Aguardando a loja confirmar. Fale com o cliente se precisar (telefone ou WhatsApp) e confirme o pedido aqui. O link serve para ele acompanhar.</span>
      <button type="button" class="btn sm" data-act="copy-link">${icon('copy')}Copiar link</button></div>` : ''}

    ${canLink ? h`<div class="row"><button type="button" class="btn sm" data-act="open-link">${icon('store')}Ver como o cliente vê</button><span class="mono-sm">abre a vitrine deste computador</span></div>` : ''}

    <div class="cols2">
      <section class="stack"><h3>Cliente</h3>
        <dl class="kv"><dt>Nome</dt><dd>${cust.name ?? '–'}</dd><dt>Telefone</dt><dd>${phoneFmt(cust.phone)}</dd>${cust.email ? h`<dt>E-mail</dt><dd>${cust.email}</dd>` : ''}
        ${cust.masked ? h`<dt>Contato</dt><dd><small class="muted">Oculto para o seu papel: só nome, final do telefone e região.</small></dd>` : ''}
        ${o.modality === 'delivery' ? h`<dt>Endereço</dt><dd>${addressLine(o.address_snapshot) || '–'}${o.address_snapshot?.zone ? h`<br><small class="muted">Região: ${o.address_snapshot.zone}</small>` : ''}</dd>` : ''}
        ${delivery ? h`<dt>Entrega</dt><dd>${DELIVERY_STATUS[delivery.status] ?? delivery.status}${driver ? ` · ${driver.name}` : ' · sem entregador'}</dd>` : ''}</dl>
      </section>
      <section class="stack"><h3>Pagamento</h3>
        ${pay ? h`<dl class="kv"><dt>Forma</dt><dd>${PAY[pay.method] ?? pay.method}</dd><dt>Situação</dt><dd>${{ pending: 'A receber na entrega/retirada', approved: 'Recebido', cancelled: 'Cancelado', refunded: 'Devolvido', partially_refunded: 'Devolvido em parte' }[pay.status] ?? pay.status}</dd>
          <dt>Valor</dt><dd class="num">${brl(pay.amount_cents)}</dd>${pay.change_for_cents ? h`<dt>Troco para</dt><dd class="num">${brl(pay.change_for_cents)} <small class="muted">(levar ${brl(pay.change_for_cents - pay.amount_cents)} de troco)</small></dd>` : ''}${Number(pay.refunded_cents) ? h`<dt>Devolvido</dt><dd class="num">${brl(pay.refunded_cents)}</dd>` : ''}</dl>` : h`<p class="muted">Sem pagamento registrado.</p>`}
        ${refunds.map(r => h`<div class="alert ${r.status === 'failed' ? '' : 'info'}">${icon('repeat')}<span class="grow">Devolução de ${brl(r.amount_cents)} registrada${r.reason ? `: ${r.reason}` : ''}</span></div>`)}
        ${pay?.status === 'pending' && ['confirmed', 'preparing', 'ready', 'out_for_delivery', 'completed'].includes(o.status) && ctx.can('payments.register') ? h`<div class="row"><button type="button" class="btn primary sm" data-act="receive">Registrar recebimento</button></div>` : ''}
        ${pay && ['approved', 'partially_refunded'].includes(pay.status) && ctx.can('payments.refund') ? h`<div class="row"><button type="button" class="btn sm" data-act="refund">Registrar devolução</button></div>` : ''}
      </section>
    </div>

    <section class="stack"><h3>Itens</h3>
      <ul class="tk-items">${items.map(i => h`<li><div class="line"><span class="q">${i.quantity}×</span><span class="nm">${i.name_snapshot}</span><span class="lead"></span><span class="v">${brl(i.line_total_cents)}</span></div>
        ${i.options.map(x => h`<div class="more">${x.group_name_snapshot}: ${x.option_name_snapshot}${x.price_delta_cents ? ` (+${brl(x.price_delta_cents)})` : ''}</div>`)}
        ${i.notes ? h`<div class="obs">${i.notes}</div>` : ''}</li>`)}</ul>
      <div class="sumrows"><div><span>Itens</span><span>${brl(o.subtotal_cents)}</span></div>
        ${Number(o.discount_cents) ? h`<div><span>Desconto</span><span>− ${brl(o.discount_cents)}</span></div>` : ''}
        ${Number(o.delivery_fee_cents) ? h`<div><span>Entrega</span><span>${brl(o.delivery_fee_cents)}</span></div>` : ''}
        <div class="t"><span>Total</span><span>${brl(o.total_cents)}</span></div></div>
    </section>

    ${d.cancel ? h`<div class="alert">${icon('x')}<span class="grow">Cancelado: ${d.cancel.reason_text || d.cancel.reason_code || 'sem motivo informado'}. Reembolso: ${{ full: 'total', partial: 'parcial', none: 'nenhum' }[d.cancel.refund_policy_applied] ?? d.cancel.refund_policy_applied}.</span></div>` : ''}

    <section class="stack"><h3>Histórico</h3>
      <div class="timeline">${hist.map(x => h`<div class="tl"><span class="mono-sm">${hhmm(x.created_at)}</span><span>${orderLabel(x.to_status, o.modality)} <small>· ${who(x.actor_type)}${x.reason ? ` · ${x.reason}` : ''}</small></span></div>`)}</div>
    </section>

    ${ctx.can('orders.read') ? h`<section class="stack"><h3>Notas internas</h3>
      ${notes.length ? notes.map(n => h`<div class="obs">${n.body} <small class="muted">· ${hhmm(n.created_at)}</small></div>`) : h`<p class="muted">Nenhuma nota.</p>`}
      ${ctx.can('orders.notes') && !['completed', 'cancelled'].includes(o.status) ? h`<div class="row"><input id="note-body" placeholder="Escreva uma nota para a equipe" maxlength="300" style="flex:1;min-width:200px"><button type="button" class="btn sm" data-act="note">Salvar nota</button></div>` : ''}
    </section>` : ''}

    <div class="row" id="order-actions">${actions(ctx, d)}</div>`;
}

function actions(ctx, d) {
  const { o, delivery } = d; const out = [];
  const nx = NEXT[o.status];
  if (nx && ctx.can(nx.perm)) out.push(h`<button type="button" class="btn primary" data-act="move" data-id="${nx.to}">${nx.label}</button>`);
  if (o.status === 'ready' && o.modality !== 'delivery' && ctx.can('orders.update')) out.push(h`<button type="button" class="btn primary" data-act="move" data-id="completed">${DONE_LABEL[o.modality]}</button>`);
  if (o.status === 'ready' && o.modality === 'delivery' && delivery) {
    if (!delivery.driver_id && ctx.can('deliveries.assign')) out.push(h`<button type="button" class="btn primary" data-act="assign">Escolher entregador</button>`);
    if (delivery.driver_id && ctx.can('deliveries.operate')) out.push(h`<button type="button" class="btn primary" data-act="depart">Saiu para entrega</button>`);
    if (delivery.driver_id && ctx.can('deliveries.assign')) out.push(h`<button type="button" class="btn" data-act="unassign">Trocar entregador</button>`);
  }
  if (o.status === 'out_for_delivery' && delivery && ctx.can('deliveries.operate')) {
    out.push(h`<button type="button" class="btn primary" data-act="complete">Entregue ao cliente</button>`);
    out.push(h`<button type="button" class="btn" data-act="problem">Registrar problema</button>`);
  }
  const cancelPerm = ['preparing', 'ready'].includes(o.status) ? 'orders.cancel_late' : 'orders.cancel';
  if (['pending_confirmation', 'confirmed', 'preparing', 'ready'].includes(o.status) && ctx.can(cancelPerm)) out.push(h`<button type="button" class="btn danger" data-act="cancel">Cancelar pedido</button>`);
  return out;
}

/** A loja registra que recebeu (dinheiro, maquininha ou Pix direto na conta dela). Nada é cobrado pelo sistema. */
export function receiveDialog(ctx, d) {
  const o = d.o; const pay = d.pays[d.pays.length - 1];
  return openDialog({
    title: `Registrar recebimento do pedido #${o.display_number}`, size: 'sm', submit: 'Registrar recebimento',
    body: h`<p>Valor a receber: <b class="num">${brl(pay.amount_cents)}</b>${pay.change_for_cents ? h` · o cliente pediu troco para ${brl(pay.change_for_cents)}` : ''}</p>
      ${field('Como o cliente pagou', h`<select name="method">${Object.entries(PAY).map(([k, v]) => h`<option value="${k}" ${k === pay.method ? 'selected' : ''}>${v}</option>`)}</select>`)}
      ${field('Observação (opcional)', h`<input name="note" maxlength="200">`)}`,
    onSubmit: async f => { await ctx.rpc('register_payment', { order: o.id, method: f.method, note: f.note?.trim() || null }); toast('Recebimento registrado.'); return true; },
  });
}

/** Devolução manual: a loja devolveu o dinheiro ao cliente e anota aqui; sai do caixa. */
export function refundDialog(ctx, d) {
  const o = d.o; const pay = d.pays[d.pays.length - 1]; const left = Number(pay.amount_cents) - Number(pay.refunded_cents);
  return openDialog({
    title: `Registrar devolução do pedido #${o.display_number}`, size: 'sm', submit: 'Registrar devolução',
    body: h`<p class="muted">Devolva o dinheiro ao cliente e registre aqui. O valor sai do caixa. Ainda dá para devolver até ${brl(left)}.</p>
      ${field('Valor devolvido (R$)', h`<input name="amount" inputmode="decimal" value="${(left / 100).toFixed(2).replace('.', ',')}">`)}
      ${field('Motivo', h`<input name="reason" maxlength="200" placeholder="Ex.: pedido errado">`)}`,
    onSubmit: async f => {
      const v = cents(f.amount);
      if (!(v > 0) || v > left) throw Object.assign(new Error('refund_exceeds_paid'), { code: 'refund_exceeds_paid' });
      if ((f.reason ?? '').trim().length < 3) throw Object.assign(new Error('reason_required'), { code: 'reason_required' });
      await ctx.rpc('register_refund', { payment: pay.id, amount_cents: v, reason: f.reason.trim() });
      toast('Devolução registrada.'); return true;
    },
  });
}

/** Abre os detalhes do pedido. `onChange` é chamado depois de qualquer ação que muda o pedido. */
export async function openOrder(ctx, orderId, { onChange } = {}) {
  let d = await loadOrder(ctx, orderId);
  if (!d) { toast('Pedido não encontrado.', 'err'); return; }
  const settings = ctx.settings;
  const reload = async () => { d = await loadOrder(ctx, orderId); onChange?.(); return d; };
  let dlgEl;
  const paint = () => {
    dlgEl.querySelector('.dlg-h h2').textContent = `Pedido #${d.o.display_number}`;
    setHtml(dlgEl.querySelector('.dlg-b'), renderBody(ctx, d, settings));
  };
  await openDialog({
    title: `Pedido #${d.o.display_number}`, size: 'lg', cancel: 'Fechar', body: renderBody(ctx, d, settings),
    onOpen: dlg => {
      dlgEl = dlg;
      const act = async fn => { await fn(); await reload(); paint(); };
      wire(dlg, {
        'copy-link': async () => {
          const r = await ctx.rpc('order_customer_link', { order: orderId });
          if (!r?.url) { toast('Defina o endereço público da loja em Configurações para gerar o link.', 'err'); return; }
          try { await navigator.clipboard.writeText(r.url); toast('Link copiado.'); } catch { toast(r.url); }
        },
        'open-link': async () => {
          const r = await ctx.rpc('order_customer_link', { order: orderId });
          dlg.close();                                          // a janela do pedido não pode ficar por cima da vitrine
          const a = document.createElement('a'); a.href = `#/loja/${ctx.tenant.slug}/pedido/${r.token}`;
          document.body.append(a); a.click(); a.remove();      // passa pelo mesmo tratador de links internos do painel
        },
        move: to => act(async () => { await ctx.rpc('transition_order', { order: orderId, to }); toast(`Pedido #${d.o.display_number}: ${orderLabel(to, d.o.modality).toLowerCase()}.`); }),
        note: () => act(async () => { const el = dlg.querySelector('#note-body'); if (!el.value.trim()) return; await ctx.rpc('add_order_note', { order: orderId, body: el.value.trim() }); }),
        receive: async () => { if (await receiveDialog(ctx, d)) { await reload(); paint(); } },
        refund: async () => { if (await refundDialog(ctx, d)) { await reload(); paint(); } },
        cancel: async () => { if (await cancelDialog(ctx, d)) { await reload(); paint(); } },
        assign: async () => { if (await assignDriverDialog(ctx, d.delivery.id)) { await reload(); paint(); } },
        unassign: () => act(async () => { await ctx.rpc('unassign_driver', { delivery: d.delivery.id }); }),
        depart: () => act(() => ctx.rpc('delivery_depart', { delivery: d.delivery.id })),
        complete: () => act(() => ctx.rpc('delivery_complete', { delivery: d.delivery.id })),
        problem: async () => { if (await problemDialog(ctx, d.delivery.id)) { await reload(); paint(); } },
      });
    },
  });
}

export function cancelDialog(ctx, d) {
  const o = d.o; const pay = d.pays[d.pays.length - 1]; const paid = ['approved', 'partially_refunded'].includes(pay?.status);
  const mustFull = paid && o.status === 'confirmed';
  const late = ['preparing', 'ready'].includes(o.status);
  return openDialog({
    title: `Cancelar o pedido #${o.display_number}`, size: 'sm', submit: 'Cancelar pedido', cancel: 'Voltar', danger: true,
    body: h`${field('Motivo', h`<select name="code">${options([['customer_request', 'O cliente pediu'], ['out_of_stock', 'Faltou ingrediente'], ['kitchen_issue', 'Problema na cozinha'], ['delivery_issue', 'Sem como entregar'], ['other', 'Outro motivo']])}</select>`)}
      ${field(late ? 'Explique o motivo (obrigatório)' : 'Observação (opcional)', h`<textarea name="text" rows="2" maxlength="300"></textarea>`)}
      ${paid ? (mustFull ? h`<p class="muted">O recebimento já foi registrado: ao cancelar, a devolução do valor inteiro é registrada. Devolva o dinheiro ao cliente.</p>`
        : field('Devolução ao cliente', h`<select name="policy">${options([['full', 'Devolver tudo'], ['partial', 'Devolver uma parte'], ['none', 'Não devolver']])}</select>`))
        : h`<p class="muted">Nada foi recebido ainda; não há nada a devolver.</p>`}
      ${paid && !mustFull ? field('Valor a devolver (se for uma parte)', h`<input name="partial" inputmode="decimal" placeholder="0,00">`, `Total recebido: ${brl(o.total_cents)}`) : ''}`,
    onSubmit: async f => {
      const policy = mustFull || !paid ? 'full' : f.policy;
      const partial = policy === 'partial' ? cents(f.partial) : null;
      if (policy === 'partial' && !(partial > 0)) throw Object.assign(new Error('invalid_partial_amount'), { code: 'invalid_partial_amount' });
      await ctx.rpc('cancel_order', { order: o.id, reason_code: f.code, reason_text: f.text?.trim() || null, refund_policy: policy, partial_cents: partial });
      toast(`Pedido #${o.display_number} cancelado.`);
      return true;
    },
  });
}

export async function assignDriverDialog(ctx, deliveryId) {
  const drivers = (await ctx.select('delivery_drivers', { where: { is_active: true }, order: [['name']] }));
  if (!drivers.length) { toast('Cadastre um entregador primeiro (tela Entregas).', 'err'); return false; }
  return openDialog({
    title: 'Escolher entregador', size: 'sm', submit: 'Atribuir',
    body: field('Entregador', h`<select name="driver">${options(drivers.map(x => [x.id, x.name + (x.user_id ? '' : ' (sem acesso ao app)')]))}</select>`),
    onSubmit: async f => { await ctx.rpc('assign_driver', { delivery: deliveryId, driver: f.driver }); toast('Entregador atribuído.'); return true; },
  });
}

export function problemDialog(ctx, deliveryId) {
  return openDialog({
    title: 'Registrar problema na entrega', size: 'sm', submit: 'Registrar',
    body: h`${field('O que aconteceu', h`<select name="type">${options(Object.entries(PROBLEM))}</select>`)}${field('Detalhes', h`<textarea name="description" rows="3" maxlength="500" placeholder="Conte o que aconteceu"></textarea>`)}`,
    onSubmit: async f => { await ctx.rpc('report_delivery_problem', { delivery: deliveryId, type: f.type, description: f.description.trim() }); toast('Problema registrado.'); return true; },
  });
}

/** Resolver um problema de entrega: tentar de novo, passar para outro entregador ou cancelar o pedido. */
export function resolveProblemDialog(ctx, delivery, order) {
  return openDialog({
    title: `Resolver o problema do pedido #${order?.display_number ?? ''}`, size: 'sm', submit: 'Resolver',
    body: h`${field('Como resolver', h`<select name="resolution" id="res-sel">${options(Object.entries(RESOLUTION))}</select>`)}
      ${field('Observação', h`<textarea name="note" rows="2" maxlength="300"></textarea>`)}
      <div id="res-cancel" hidden>${field('Devolução ao cliente', h`<select name="policy">${options([['full', 'Devolver tudo'], ['partial', 'Devolver uma parte'], ['none', 'Não devolver']])}</select>`)}
        ${field('Valor a devolver (se for uma parte)', h`<input name="partial" inputmode="decimal" placeholder="0,00">`)}</div>`,
    onOpen: dlg => dlg.querySelector('#res-sel').addEventListener('change', e => { dlg.querySelector('#res-cancel').hidden = e.target.value !== 'cancelled'; }),
    onSubmit: async f => {
      const cancelling = f.resolution === 'cancelled';
      await ctx.rpc('resolve_delivery_problem', { delivery: delivery.id, resolution: f.resolution, note: f.note?.trim() || null,
        refund_policy: cancelling ? f.policy : 'full', partial_cents: cancelling && f.policy === 'partial' ? cents(f.partial) : null });
      toast('Problema resolvido.'); return true;
    },
  });
}

// ───────────── novo pedido (balcão / telefone) ─────────────
export async function newOrderDialog(ctx, { onCreated } = {}) {
  const slug = ctx.tenant.slug; const branch = ctx.writeBranchId;
  const [menu, zones, [br]] = await Promise.all([ctx.db.rpc('store_menu', { slug, branch }), ctx.db.rpc('store_zones', { slug, branch }), ctx.select('branches', { where: { id: branch } })]);
  const settings = ctx.settings;
  const products = menu.categories.flatMap(c => c.products.map(p => ({ ...p, category: c.name })));
  const mods = (settings.modalities_enabled ?? ['pickup', 'delivery']).filter(m => MOD[m]);
  const methods = (settings.payment_methods_enabled ?? ['cash']).filter(m => PAY[m]);
  const cart = []; let query = ''; let fee = 0;
  const lineTotal = l => (l.p.price_cents + l.opts.reduce((s, x) => s + x.delta, 0)) * l.qty;
  const subtotal = () => cart.reduce((s, l) => s + lineTotal(l), 0);

  const paintMenu = dlg => {
    const q = query.trim().toLowerCase();
    const list = products.filter(p => !q || p.name.toLowerCase().includes(q) || p.category.toLowerCase().includes(q));
    setHtml(dlg.querySelector('#np-menu'), list.length ? h`<div class="mscroll">${list.map(p => h`<div class="mrow"><div class="mi"><b>${p.name}</b><small>${p.category}${p.kind === 'customizable' ? ' · monte do seu jeito' : ''}${p.available ? '' : ' · indisponível'}</small></div>
      <div class="row"><span class="num">${brl(p.price_cents)}</span><button type="button" class="btn sm" data-act="add" data-id="${p.id}" ${p.available ? '' : raw('disabled')}>${icon('plus')}Adicionar</button></div></div>`)}</div>` : empty('Nenhum produto encontrado.'));
  };
  const paintCart = dlg => {
    setHtml(dlg.querySelector('#np-cart'), cart.length ? h`<div class="cart">${cart.map((l, i) => h`<div class="crow"><div class="ci"><b>${l.p.name}</b>${l.opts.length ? h`<small>${l.opts.map(x => x.name).join(', ')}</small>` : ''}</div>
      <span class="v">${brl(lineTotal(l))}</span><span class="stepper"><button type="button" data-act="dec" data-id="${i}" aria-label="Menos">−</button><output>${l.qty}</output><button type="button" data-act="inc" data-id="${i}" aria-label="Mais">+</button></span>
      <button type="button" class="btn icon sm" data-act="rm" data-id="${i}" aria-label="Remover">${icon('trash')}</button>
      <input class="iobs" data-note="${i}" placeholder="Observação (ex.: sem cebola)" value="${l.notes}" maxlength="140"></div>`)}</div>` : h`<div class="cart"><div class="empty-hint">Nenhum item ainda. Adicione produtos ao lado.</div></div>`);
    const total = subtotal() + fee;
    dlg.querySelector('.sumline').innerHTML = `${cart.reduce((s, l) => s + l.qty, 0)} item(ns) · ${fee ? `entrega ${brl(fee)} · ` : ''}<b>${brl(total)}</b>`;
  };
  const quote = async dlg => {
    const f = dlg.querySelector('form'); fee = 0;
    const hint = dlg.querySelector('#np-fee');
    if (f.elements.modality.value !== 'delivery') { hint.textContent = ''; paintCart(dlg); return; }
    const district = f.elements.district.value;
    if (!district) { hint.textContent = 'Escolha o bairro.'; paintCart(dlg); return; }
    try {
      const qt = await ctx.db.rpc('store_delivery_quote', { slug, branch, district, subtotal_cents: subtotal() });
      fee = qt.deliverable ? Number(qt.fee_cents) : 0;
      hint.textContent = qt.deliverable ? `Entrega em ${qt.zone}: ${fee ? brl(fee) : 'grátis'}${qt.min_order_cents ? ` · pedido mínimo ${brl(qt.min_order_cents)}` : ''}` : 'Não entregamos nesse bairro.';
    } catch { hint.textContent = 'Não foi possível calcular a entrega.'; }
    paintCart(dlg);
  };
  const pickOptions = p => openDialog({
    title: p.name, size: 'sm', submit: 'Adicionar ao pedido',
    body: h`<div class="opt-groups">${p.groups.map(g => h`<fieldset class="opt-group"><legend>${g.name} <span class="muted">${g.min ? `escolha ${g.min === g.max ? g.min : `de ${g.min} a ${g.max}`}` : `até ${g.max}`}</span></legend>
      ${g.options.filter(x => x.available).map(x => g.max === 1 ? h`<label class="radio-line"><input type="radio" name="g-${g.id}" value="${x.id}" ${x.default ? raw('checked') : ''}><span>${x.name}</span>${x.price_delta_cents ? h`<em>+${brl(x.price_delta_cents)}</em>` : ''}</label>`
        : h`<label class="check-line"><input type="checkbox" name="o-${x.id}" ${x.default ? raw('checked') : ''}><span>${x.name}</span>${x.price_delta_cents ? h`<em>+${brl(x.price_delta_cents)}</em>` : ''}</label>`)}</fieldset>`)}</div>`,
    onSubmit: f => {
      const chosen = [];
      for (const g of p.groups) {
        const ids = g.max === 1 ? (f[`g-${g.id}`] ? [f[`g-${g.id}`]] : []) : g.options.filter(x => f[`o-${x.id}`]).map(x => x.id);
        if (ids.length < g.min) throw Object.assign(new Error('option_group_min'), { code: 'option_group_min' });
        if (ids.length > g.max) throw Object.assign(new Error('option_group_max'), { code: 'option_group_max' });
        for (const id of ids) { const x = g.options.find(y => y.id === id); chosen.push({ id, name: x.name, delta: Number(x.price_delta_cents) }); }
      }
      return chosen;
    },
  });

  const res = await openDialog({
    title: 'Novo pedido', size: 'lg', submit: 'Criar pedido',
    footerExtra: raw('<span class="sumline"></span>'),
    body: h`<div class="split"><section class="stack"><h3>Produtos</h3>
        <div class="search"><svg class="ic"><use href="#i-search"/></svg><input id="np-q" placeholder="Buscar produto" aria-label="Buscar produto"></div><div id="np-menu"></div></section>
      <section class="stack"><h3>Pedido</h3><div id="np-cart"></div>
        <div class="grid2">${field('Cliente', h`<input name="name" maxlength="80" placeholder="Nome" autocomplete="off">`)}${field('Telefone', h`<input name="phone" inputmode="tel" placeholder="(41) 99999-0000" autocomplete="off">`)}</div>
        ${field('Como será', h`<select name="modality">${options(mods.map(m => [m, MOD[m]]))}</select>`)}
        <div id="np-addr" hidden class="stack"><div class="grid2">${field('Bairro', h`<select name="district"><option value="">Escolha…</option>${zones.flatMap(z => z.districts.map(dd => h`<option>${dd}</option>`))}</select>`)}${field('Rua', h`<input name="street" maxlength="120">`)}</div>
          <div class="grid2">${field('Número', h`<input name="number" maxlength="12">`)}${field('Complemento', h`<input name="complement" maxlength="60">`)}</div><span class="hint" id="np-fee"></span></div>
        <div class="grid2">${field('Pagamento', h`<select name="method">${options(methods.map(m => [m, PAY[m]]))}</select>`, 'Pago na entrega ou na retirada.')}${field('Troco para (R$)', h`<input name="change" inputmode="decimal" placeholder="Só dinheiro">`)}${field('Cupom', h`<input name="coupon" placeholder="Opcional" style="text-transform:uppercase" autocomplete="off">`)}</div>
      </section></div>`,
    onOpen: dlg => {
      paintMenu(dlg); paintCart(dlg);
      const form = dlg.querySelector('form');
      dlg.querySelector('#np-q').addEventListener('input', e => { query = e.target.value; paintMenu(dlg); });
      form.elements.modality.addEventListener('change', async () => { dlg.querySelector('#np-addr').hidden = form.elements.modality.value !== 'delivery'; await quote(dlg); });
      form.elements.district.addEventListener('change', () => quote(dlg));
      dlg.addEventListener('input', e => { const n = e.target.dataset?.note; if (n !== undefined) cart[n].notes = e.target.value; });
      const bump = async (i, step) => { cart[i].qty = Math.max(0, cart[i].qty + step); if (!cart[i].qty) cart.splice(i, 1); await quote(dlg); };
      wire(dlg, {
        add: async id => {
          const p = products.find(x => x.id === id); let opts = [];
          if (p.kind === 'customizable' && p.groups.length) { opts = await pickOptions(p); if (!opts) return; }
          const same = cart.find(l => l.p.id === id && l.opts.map(x => x.id).sort().join() === opts.map(x => x.id).sort().join() && !l.notes);
          if (same) same.qty += 1; else cart.push({ p, qty: 1, opts, notes: '' });
          await quote(dlg);
        },
        inc: i => bump(Number(i), 1), dec: i => bump(Number(i), -1), rm: i => bump(Number(i), -999),
      });
    },
    onSubmit: async f => {
      if (!cart.length) throw Object.assign(new Error('empty_cart'), { code: 'empty_cart' });
      const payload = {
        modality: f.modality, customer: { name: f.name.trim(), phone: f.phone.trim() }, payment_method: f.method, change_for_cents: f.method === 'cash' && f.change?.trim() ? cents(f.change) : undefined, branch_id: branch,
        items: cart.map(l => ({ product_id: l.p.id, quantity: l.qty, options: l.opts.map(x => x.id), notes: l.notes.trim() || undefined })),
        coupon_code: f.coupon?.trim() ? f.coupon.trim().toUpperCase() : undefined,
      };
      if (f.modality === 'delivery') payload.address = { street: f.street.trim(), number: f.number.trim(), district: f.district, complement: f.complement.trim() || undefined, city: br?.city ?? 'Curitiba', state: br?.state ?? 'PR' };
      const r = await ctx.rpc('create_order_staff', { channel: 'counter', in: payload });
      return r;
    },
  });
  if (res && res.order_id) { toast(`Pedido #${res.display_number} criado. Falta confirmar para mandar à cozinha.`); onCreated?.(res); await openOrder(ctx, res.order_id, { onChange: onCreated }); }
  return res;
}
