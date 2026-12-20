// Regras puras da vitrine do cliente: carrinho, opções, horários, textos e erros. Sem DOM, então os testes rodam no Node.
// O preço mostrado aqui é só uma prévia: quem manda é o banco (store_quote e create_order recalculam tudo).
import { brl } from '../ui.mjs';

// ── cardápio ──
export function indexMenu(menu) {
  const byId = new Map();
  for (const c of menu?.categories ?? []) for (const p of c.products) byId.set(p.id, { ...p, category: c.name, categoryId: c.id });
  return byId;
}

const optionsOf = p => (p.groups ?? []).flatMap(g => g.options.map(o => ({ ...o, groupId: g.id, group: g.name })));

/** Opções marcadas de fábrica (respeitando o máximo de cada grupo). */
export function defaultSelection(p) {
  const out = [];
  for (const g of p.groups ?? []) out.push(...g.options.filter(o => o.default && o.available).slice(0, g.max).map(o => o.id));
  return out;
}

export function groupRule(g) {
  if (g.max === 1) return g.min >= 1 ? 'Escolha 1' : 'Escolha até 1 (opcional)';
  if (g.min >= 1 && g.min === g.max) return `Escolha ${g.max}`;
  if (g.min >= 1) return `Escolha de ${g.min} a ${g.max}`;
  return `Escolha até ${g.max} (opcional)`;
}

/** Confere as escolhas de um produto: devolve o que falta ou sobra, por grupo. */
export function checkChoices(p, selectedIds) {
  const sel = new Set(selectedIds);
  const problems = [];
  for (const g of p.groups ?? []) {
    const n = g.options.filter(o => sel.has(o.id)).length;
    if (n < g.min) problems.push({ groupId: g.id, group: g.name, kind: 'min', missing: g.min - n });
    if (n > g.max) problems.push({ groupId: g.id, group: g.name, kind: 'max', extra: n - g.max });
  }
  for (const id of sel) {
    const o = optionsOf(p).find(x => x.id === id);
    if (!o) problems.push({ kind: 'invalid', id });
    else if (!o.available) problems.push({ kind: 'unavailable', id, name: o.name });
  }
  return { ok: problems.length === 0, problems };
}

export const unitPrice = (p, selectedIds) => {
  const sel = new Set(selectedIds);
  return Number(p.price_cents) + optionsOf(p).filter(o => sel.has(o.id)).reduce((s, o) => s + Number(o.price_delta_cents), 0);
};

/** Menor preço possível: o base mais as opções obrigatórias mais baratas. Serve para o «a partir de». */
export function fromPrice(p) {
  let v = Number(p.price_cents ?? 0);
  for (const g of p.groups ?? []) {
    if (g.min < 1) continue;
    const deltas = g.options.filter(o => o.available).map(o => Number(o.price_delta_cents)).sort((a, b) => a - b);
    v += deltas.slice(0, g.min).reduce((s, x) => s + x, 0);
  }
  return v;
}

// ── carrinho ──
export const lineKey = (productId, optionIds, notes) => `${productId}|${[...optionIds].sort().join(',')}|${(notes ?? '').trim().toLowerCase()}`;

export function addLine(lines, { productId, optionIds = [], notes = '', qty = 1 }) {
  const key = lineKey(productId, optionIds, notes);
  const at = lines.findIndex(l => l.key === key);
  if (at >= 0) return lines.map((l, i) => i === at ? { ...l, qty: Math.min(50, l.qty + qty) } : l);
  return [...lines, { key, productId, optionIds: [...optionIds], notes: (notes ?? '').trim(), qty: Math.min(50, qty) }];
}
export const setQty = (lines, key, qty) => qty <= 0 ? lines.filter(l => l.key !== key) : lines.map(l => l.key === key ? { ...l, qty: Math.min(50, qty) } : l);
export const removeLine = (lines, key) => lines.filter(l => l.key !== key);

/** Junta a linha do carrinho com o cardápio de agora: preço atual, nomes e se ainda dá para pedir. */
export function resolveLine(line, index) {
  const p = index.get(line.productId);
  if (!p) return { ...line, ok: false, reason: 'Não está mais no cardápio', name: 'Item removido', unit: 0, total: 0, optionNames: [] };
  const choices = checkChoices(p, line.optionIds);
  const unit = p.price_cents == null ? 0 : unitPrice(p, line.optionIds);
  let reason = null;
  if (!p.available) reason = 'Indisponível agora';
  else if (!choices.ok) reason = choices.problems.some(x => x.kind === 'unavailable' || x.kind === 'invalid') ? 'Uma opção ficou indisponível' : 'Faltam escolhas';
  const names = optionsOf(p).filter(o => line.optionIds.includes(o.id)).map(o => o.name);
  return { ...line, product: p, name: p.name, ok: reason === null, reason, unit, total: unit * line.qty, optionNames: names };
}

export function summarize(lines, index) {
  const resolved = lines.map(l => resolveLine(l, index));
  return { lines: resolved, count: resolved.reduce((s, l) => s + l.qty, 0), subtotal: resolved.reduce((s, l) => s + l.total, 0), problems: resolved.filter(l => !l.ok) };
}

/** O que vai para create_order / store_quote. */
// «troco para quanto»: aceita 50, 50,00 ou 1.250,50; devolve centavos (ou undefined)
export function parseReais(v) {
  const s = String(v ?? '').trim(); if (!s) return undefined;
  const n = Number(s.includes(',') ? s.replace(/\./g, '').replace(',', '.') : s);
  return Number.isFinite(n) && n > 0 ? Math.round(n * 100) : undefined;
}

export function buildPayload({ branchId, modality, method, customer, address, notes, coupon, lines, consent, checkoutToken, expectedTotal, changeFor }) {
  const p = {
    modality, payment_method: method, branch_id: branchId || undefined,
    change_for_cents: method === 'cash' ? parseReais(changeFor) : undefined,
    customer: { name: (customer?.name ?? '').trim(), phone: (customer?.phone ?? '').trim(), email: (customer?.email ?? '').trim() || undefined },
    items: lines.map(l => ({ product_id: l.productId, quantity: l.qty, options: l.optionIds, notes: l.notes || undefined })),
    notes: (notes ?? '').trim() || undefined,
    coupon_code: (coupon ?? '').trim() ? coupon.trim().toUpperCase() : undefined,
    consent: { whatsapp: !!consent?.whatsapp, marketing: !!consent?.marketing },
    policy_version: 'demo-v0',
    checkout_token: checkoutToken || undefined,
    expected_total_cents: expectedTotal ?? undefined,
  };
  if (modality === 'delivery') {
    p.address = Object.fromEntries(Object.entries({
      street: address?.street?.trim(), number: address?.number?.trim(), complement: address?.complement?.trim(), district: address?.district,
      city: address?.city, state: address?.state, reference: address?.reference?.trim(),
    }).filter(([, v]) => v));
  }
  return p;
}

// ── entrega ──
/** Lista plana de bairros atendidos, com a taxa de cada região. */
export function districtOptions(zones) {
  const out = [];
  for (const z of zones ?? []) for (const d of z.districts) out.push({ district: d, zone: z.name, fee_cents: z.fee_cents, min_order_cents: z.min_order_cents, free_above_cents: z.free_above_cents });
  return out.sort((a, b) => a.district.localeCompare(b.district, 'pt-BR'));
}
export function feeText(d) {
  if (d.free_above_cents != null) return `${brl(d.fee_cents)} · grátis acima de ${brl(d.free_above_cents)}`;
  return Number(d.fee_cents) === 0 ? 'Grátis' : brl(d.fee_cents);
}

// ── telefone ──
export const phoneDigits = v => String(v ?? '').replace(/\D/g, '').replace(/^55(?=\d{10,11}$)/, '').slice(0, 11);
export function maskPhone(v) {
  const d = phoneDigits(v);
  if (d.length <= 2) return d;
  if (d.length <= 6) return `(${d.slice(0, 2)}) ${d.slice(2)}`;
  if (d.length <= 10) return `(${d.slice(0, 2)}) ${d.slice(2, 6)}-${d.slice(6)}`;
  return `(${d.slice(0, 2)}) ${d.slice(2, 7)}-${d.slice(7)}`;
}
export const phoneOk = v => /^\d{10,11}$/.test(phoneDigits(v));

// ── horários ──
const DAY = ['dom', 'seg', 'ter', 'qua', 'qui', 'sex', 'sáb'];
const hm = m => `${String(Math.floor(Math.min(m, 1439) / 60)).padStart(2, '0')}:${String(Math.min(m, 1439) % 60).padStart(2, '0')}`;
/** "Todos os dias, 24 horas" · "seg a sex 11:00–15:00 · sáb 11:00–14:00". */
export function hoursSummary(hours) {
  if (!hours?.length) return '';
  const per = new Map();
  for (const h of hours) {
    const t = h.opens_min === 0 && h.closes_min >= 1440 ? '24 horas' : `${hm(h.opens_min)}–${hm(h.closes_min)}`;
    per.set(h.weekday, [...(per.get(h.weekday) ?? []), t]);
  }
  const days = [1, 2, 3, 4, 5, 6, 0].filter(d => per.has(d)).map(d => ({ d, t: per.get(d).join(' e ') }));
  if (days.length === 7 && days.every(x => x.t === days[0].t)) return `Todos os dias, ${days[0].t}`;
  const groups = [];
  for (const x of days) { const last = groups.at(-1); if (last && last.t === x.t && last.days.at(-1) === (x.d + 6) % 7 && x.d !== 1) last.days.push(x.d); else groups.push({ t: x.t, days: [x.d] }); }
  return groups.map(g => `${g.days.length >= 3 ? `${DAY[g.days[0]]} a ${DAY[g.days.at(-1)]}` : g.days.map(d => DAY[d]).join(' e ')} ${g.t}`).join(' · ');
}

// ── pedido acompanhado pelo cliente ──
export function customerStatus(status, modality) {
  switch (status) {
    case 'pending_confirmation': return 'Aguardando a loja confirmar';
    case 'confirmed': return 'Pedido confirmado';
    case 'preparing': return 'Em preparo';
    case 'ready': return modality === 'delivery' ? 'Pronto, aguardando o entregador' : 'Pronto para retirar';
    case 'out_for_delivery': return 'Saiu para entrega';
    case 'completed': return modality === 'delivery' ? 'Entregue' : 'Retirado';
    case 'cancelled': return 'Cancelado';
    default: return status;
  }
}
export const FINAL = new Set(['completed', 'cancelled']);
/** Etapas da barra de progresso (cancelado não tem barra). */
export function progressSteps(modality) {
  return modality === 'delivery'
    ? [['confirmed', 'Confirmado'], ['preparing', 'Em preparo'], ['out_for_delivery', 'A caminho'], ['completed', 'Entregue']]
    : [['confirmed', 'Confirmado'], ['preparing', 'Em preparo'], ['ready', 'Pronto'], ['completed', 'Retirado']];
}
// Em que etapa da barra o pedido está (-1: ainda nenhuma). Entrega pronta continua em «Em preparo» até o entregador sair.
const POS = {
  pickup: { pending_confirmation: -1, confirmed: 0, preparing: 1, ready: 2, completed: 3 },
  delivery: { pending_confirmation: -1, confirmed: 0, preparing: 1, ready: 1, out_for_delivery: 2, completed: 3 },
};
export const progressIndex = (status, modality) => POS[modality === 'delivery' ? 'delivery' : 'pickup'][status] ?? -1;
export const countdown = ms => { const s = Math.max(0, Math.floor(ms / 1000)); return `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`; };

// ── erros do banco, em linguagem de cliente ──
const COUPON = {
  not_found: 'Esse cupom não existe.', inactive: 'Esse cupom não está mais valendo.', not_started: 'Esse cupom ainda não começou a valer.', expired: 'Esse cupom já venceu.',
  channel: 'Esse cupom não vale para pedidos pela loja online.', first_order_only: 'Esse cupom é só para o primeiro pedido.', exhausted: 'Esse cupom já foi todo usado.',
  customer_limit: 'Você já usou esse cupom o máximo de vezes.', no_eligible_products: 'Esse cupom não vale para os itens do carrinho.', no_discount: 'Esse cupom não dá desconto neste pedido.',
  coupons_not_available: 'Esta loja não aceita cupons.',
};
export function storeError(e) {
  const code = e?.code ?? String(e?.message ?? e); const d = e?.detail ?? {};
  switch (code) {
    case 'store_closed': return 'A loja está fechada agora. Você pode ver o cardápio e pedir quando abrir.';
    case 'store_unavailable': return 'Esta loja não está recebendo pedidos no momento.';
    case 'empty_cart': return 'Seu carrinho está vazio.';
    case 'product_unavailable': return 'Um item do carrinho ficou indisponível. Confira o carrinho e tente de novo.';
    case 'option_unavailable': case 'option_invalid': case 'option_duplicate': return 'Uma das opções escolhidas não está mais disponível. Edite o item e escolha de novo.';
    case 'option_group_min': case 'option_group_max': return 'Confira as escolhas obrigatórias dos itens do carrinho.';
    case 'below_minimum': return `O pedido mínimo da loja é ${brl(d.min_order_cents)}.`;
    case 'delivery_unavailable': return d.reason === 'below_zone_minimum' ? `Para esse bairro o pedido mínimo é ${brl(d.min_order_cents)}.` : 'Ainda não entregamos nesse bairro. Escolha retirada ou outro bairro.';
    case 'modality_not_enabled': return 'Essa forma de receber não está disponível agora.';
    case 'method_not_enabled': return 'Essa forma de pagamento não está disponível agora.';
    case 'payments_not_configured': return 'A loja ainda não definiu como receber o pagamento.';
    case 'invalid_change': return d.total_cents ? `O troco precisa ser para um valor a partir de ${brl(d.total_cents)}.` : 'Confira o valor do troco (só vale para dinheiro).';
    case 'coupon_invalid': return d.reason === 'min_order' ? `Esse cupom vale para pedidos a partir de ${brl(d.min_order_cents)}.` : (COUPON[d.reason] ?? 'Cupom inválido.');
    case 'invalid_phone': return 'Confira o telefone, com DDD.';
    case 'invalid_customer': return 'Informe seu nome e telefone.';
    case 'invalid_email': return 'Confira o e-mail.';
    case 'invalid_address': return 'Preencha o endereço completo (rua e bairro).';
    case 'too_many_pending_orders': return 'Este telefone já tem pedidos aguardando a loja confirmar. Se não foram feitos por você, ligue para a loja: ela faz o seu pedido pelo atendimento.';
    case 'storefront_busy': return 'A loja recebeu muitos pedidos ainda sem confirmação neste momento. Tente de novo em alguns minutos ou ligue para a loja.';
    case 'price_changed': return 'O valor do pedido mudou. Confira o novo total e confirme de novo.';
    case 'invalid_quantity': case 'too_many_items': return 'Quantidade inválida em algum item.';
    case 'invalid_notes': return 'A observação ficou grande demais.';
    case 'cancel_not_allowed': return 'Esse pedido não pode mais ser cancelado por aqui. Fale com a loja.';
    case 'order_not_found': return 'Pedido não encontrado.';
    case 'customer_anonymized': return 'Os dados deste pedido já foram apagados a pedido seu. Não há mais o que ajustar por aqui.';
    case 'too_many_changes': return 'Você mudou isso várias vezes seguidas. Tente de novo daqui a pouco ou fale com a loja.';
    case 'too_many_requests': return 'Você já fez vários pedidos hoje. Aguarde a resposta da loja ou ligue para ela.';
    case 'invalid_note': return 'O texto ficou grande demais (máximo de 500 letras).';
    case 'invalid_type': case 'invalid_purpose': case 'invalid_value': return 'Não foi possível registrar. Atualize a página e tente de novo.';
    default: return 'Não foi possível concluir agora. Tente de novo em instantes.';
  }
}

// ── privacidade (auditoria M5) ──
/** Caixas do fechamento do pedido. Todas nascem DESMARCADAS: consentimento não pode vir pré-marcado. Só vale o que a pessoa escolheu antes. */
export function consentDefaults(me) {
  return { wa: me?.wa === true, mk: me?.mk === true, remember: me?.remember === true };
}
/** Direitos que o cliente pode pedir pela vitrine. A loja confere quem pede e responde. */
export const REQUEST_TYPES = [
  { type: 'access', title: 'Saber quais dados vocês têm de mim', hint: 'A loja confere quem está pedindo e entrega uma cópia dos dados.' },
  { type: 'correction', title: 'Corrigir meus dados', hint: 'Diga o que está errado (nome ou e-mail, por exemplo). O telefone identifica você e não muda por aqui.' },
  { type: 'portability', title: 'Receber uma cópia dos meus dados', hint: 'A loja entrega um arquivo com os seus dados.' },
  { type: 'deletion', title: 'Apagar meus dados', hint: 'Apaga nome, telefone, e-mail e endereços. Os pedidos ficam nas contas da loja, sem identificar você. Não dá para desfazer.' },
];
export const REQUEST_STATUS = { open: 'Recebido', in_progress: 'Em andamento', done: 'Concluído', rejected: 'Recusado' };
export const requestTitle = type => REQUEST_TYPES.find(r => r.type === type)?.title ?? type;
/** Quanto tempo a loja guarda os dados, dito do jeito que o sistema de fato age. */
export function retentionText(months) {
  return Number(months) > 0
    ? `A loja anonimiza os dados de quem fica ${months} meses sem comprar. Você pode pedir a eliminação antes disso, quando quiser.`
    : 'A loja ainda não definiu por quanto tempo guarda os dados. Você pode pedir a eliminação quando quiser.';
}
