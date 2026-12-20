// Utilidades de interface: HTML seguro, formatação, janelas, avisos e tradução dos erros do banco.

// ── HTML seguro: tudo que entra em ${} é escapado, a não ser que venha de outro h`` ou de raw() ──
class Safe { constructor(s) { this.s = s; } toString() { return this.s; } }
export const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
export const raw = s => new Safe(String(s ?? ''));
const part = v => v instanceof Safe ? v.s : Array.isArray(v) ? v.map(part).join('') : v === false || v === null || v === undefined ? '' : esc(v);
export const h = (strings, ...vals) => new Safe(strings.reduce((out, s, i) => out + s + (i < vals.length ? part(vals[i]) : ''), ''));
export const setHtml = (el, v) => { el.innerHTML = part(v); };   // aceita h``, listas de h`` e texto puro (que é escapado)

// ── formatação ──
const brlFmt = new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' });
export const brl = cents => brlFmt.format(Number(cents ?? 0) / 100);
export const num = (v, d = 0) => new Intl.NumberFormat('pt-BR', { maximumFractionDigits: d }).format(Number(v ?? 0));
const toDate = v => v instanceof Date ? v : new Date(v);
export const hhmm = v => v ? toDate(v).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' }) : '–';
export const dmy = v => v ? toDate(v).toLocaleDateString('pt-BR') : '–';
export const dmyhm = v => v ? `${dmy(v)} ${hhmm(v)}` : '–';
export const isoDay = (d = new Date()) => { const x = toDate(d); return `${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, '0')}-${String(x.getDate()).padStart(2, '0')}`; };
export const dayOnly = v => v instanceof Date ? v.toISOString().slice(0, 10) : String(v).slice(0, 10);   // colunas date vêm como meia-noite UTC
export const dayBr = v => { const [y, m, d] = dayOnly(v).split('-'); return `${d}/${m}/${y}`; };
export function ago(v) {
  const s = Math.max(0, Math.round((Date.now() - toDate(v).getTime()) / 1000));
  if (s < 60) return 'agora'; const m = Math.floor(s / 60); if (m < 60) return `há ${m} min`;
  const hr = Math.floor(m / 60); return hr < 24 ? `há ${hr} h` : `há ${Math.floor(hr / 24)} d`;
}
export const until = v => { const m = Math.round((toDate(v).getTime() - Date.now()) / 60000); return m <= 0 ? `${-m} min de atraso` : `em ${m} min`; };
export const phoneFmt = p => { const d = String(p ?? '').replace(/\D/g, '').replace(/^55(?=\d{10,11}$)/, ''); return d.length === 11 ? `(${d.slice(0, 2)}) ${d.slice(2, 7)}-${d.slice(7)}` : d.length === 10 ? `(${d.slice(0, 2)}) ${d.slice(2, 6)}-${d.slice(6)}` : (p ?? '–'); };
export const cents = v => Math.round(Number(String(v).replace(/\./g, '').replace(',', '.')) * 100);      // "12,50" → 1250
export const reais = c => (Number(c) / 100).toFixed(2).replace('.', ',');

// ── pedidos: rótulos e cores por etapa ──
export const MOD = { delivery: 'Entrega', pickup: 'Retirada', dine_in: 'No local' };
export const CHANNEL = { storefront: 'Loja online', whatsapp: 'WhatsApp', counter: 'Balcão' };
export const PAY = { cash: 'Dinheiro', pix: 'Pix (direto para a loja)', credit_card: 'Cartão de crédito (na maquininha)', debit_card: 'Cartão de débito (na maquininha)' };
export function orderLabel(status, modality) {
  switch (status) {
    case 'pending_confirmation': return 'Aguardando a loja confirmar';
    case 'confirmed': return 'Confirmado';
    case 'preparing': return 'Em preparo';
    case 'ready': return modality === 'delivery' ? 'Pronto para entrega' : modality === 'dine_in' ? 'Pronto para servir' : 'Pronto para retirada';
    case 'out_for_delivery': return 'Saiu para entrega';
    case 'completed': return modality === 'delivery' ? 'Entregue' : modality === 'dine_in' ? 'Servido' : 'Retirado';
    case 'cancelled': return 'Cancelado';
    default: return status;
  }
}
export const stClass = status => ({ pending_confirmation: 'novo', confirmed: 'novo', preparing: 'preparo', ready: 'pronto', out_for_delivery: 'rota', completed: 'entregue', cancelled: 'cancelado' }[status] ?? 'entregue');
export const DELIVERY_STATUS = { awaiting_driver: 'Aguardando entregador', driver_assigned: 'Entregador atribuído', out_for_delivery: 'Em rota', delivered: 'Entregue', problem: 'Com problema', cancelled: 'Cancelada' };
export const PROBLEM = { customer_absent: 'Cliente ausente', wrong_address: 'Endereço errado', refused: 'Cliente recusou', vehicle: 'Problema com o veículo', other: 'Outro' };
export const RESOLUTION = { retry: 'Tentar de novo (o mesmo entregador)', reassign: 'Passar para outro entregador', cancelled: 'Cancelar o pedido' };
export const ROLE_NAME = { owner: 'Proprietário', manager: 'Gerente', attendant: 'Atendente', kitchen: 'Cozinha', driver: 'Entregador', finance: 'Financeiro' };

// ── erros do banco em português ──
const ERRORS = {
  forbidden: 'Você não tem permissão para isso.', unauthenticated: 'Entre novamente para continuar.', not_found: 'Não encontrado.',
  invalid_transition: 'Esse pedido não pode ir para essa etapa agora.', reason_required: 'Informe o motivo.', order_not_found: 'Pedido não encontrado.',
  store_closed: 'A loja está fechada agora.', store_unavailable: 'A loja não está aceitando pedidos.', empty_cart: 'Adicione ao menos um item.',
  product_unavailable: 'Um dos produtos está indisponível.', option_group_min: 'Faltam escolhas obrigatórias em algum produto.', option_group_max: 'Há escolhas demais em algum produto.',
  below_minimum: 'O pedido está abaixo do mínimo da loja.', delivery_unavailable: 'Não entregamos nesse bairro.', modality_not_enabled: 'Essa modalidade está desligada.',
  method_not_enabled: 'Essa forma de pagamento está desligada.', price_changed: 'O preço mudou. Confira o novo total.', invalid_phone: 'Telefone inválido.', invalid_email: 'E-mail inválido.',
  invalid_customer: 'Informe o nome e o telefone do cliente.', invalid_address: 'Endereço incompleto.', coupon_invalid: 'Cupom inválido.', too_many_pending_orders: 'Esse cliente já tem pedidos demais aguardando confirmação da loja.',
  cancel_not_allowed: 'Esse pedido não pode mais ser cancelado.', cancel_via_delivery: 'Pedido em rota: cancele pela entrega, resolvendo o problema.', full_refund_required: 'Pedido já confirmado: a devolução, se houver, é sempre total.',
  invalid_partial_amount: 'Valor parcial inválido.', refund_exceeds_paid: 'A devolução passa do valor recebido.', payment_not_refundable: 'Só dá para devolver um pagamento que já foi recebido.', payment_not_registrable: 'O recebimento só pode ser registrado depois que a loja confirmar o pedido.', payment_already_registered: 'O recebimento desse pedido já foi registrado.', invalid_change: 'O troco precisa ser para um valor igual ou maior que o total, e só vale para dinheiro.',
  refund_not_failed: 'Só reembolsos que falharam podem ser tentados de novo.', driver_inactive: 'Esse entregador está inativo.', driver_not_found: 'Entregador não encontrado.',
  delivery_not_found: 'Entrega não encontrada.', invalid_delivery_transition: 'Essa entrega não pode ir para essa etapa agora.', no_open_problem: 'Essa entrega não tem problema em aberto.',
  incident_required: 'Registre o problema antes.', invalid_resolution: 'Escolha como resolver.', plan_feature_unavailable: 'Esse recurso não faz parte do plano atual.',
  plan_limit_products: 'Limite de produtos do plano atingido.', plan_limit_users: 'Limite de usuários do plano atingido.', plan_limit_branches: 'Limite de unidades do plano atingido.',
  zone_district_overlap: 'Esse bairro já está em outra região ativa.', item_not_found: 'Insumo não encontrado.', invalid_quantity: 'Quantidade inválida.', invalid_kind: 'Tipo de movimento inválido.',
  invalid_cost: 'Custo inválido.', coupon_in_use: 'Cupom já usado: só dá para encerrar ou ajustar o limite.', coupon_code_immutable: 'O código do cupom não muda.', max_uses_below_used: 'O limite não pode ficar abaixo dos usos já feitos.',
  last_owner: 'A loja precisa ter ao menos um proprietário ativo.', role_not_found: 'Papel não encontrado.', user_not_found: 'Usuário não encontrado.', member_not_found: 'Membro não encontrado.',
  customer_anonymized: 'Esse cliente já foi anonimizado.', customer_not_found: 'Cliente não encontrado.', request_not_found: 'Pedido do titular não encontrado.', note_required: 'Explique o motivo da recusa.', price_history_locked: 'O histórico de preços não pode ser alterado: para mudar o preço, defina um novo.', use_anonymize: 'Pedido de eliminação só se conclui anonimizando o cliente.', request_closed: 'Esse pedido do titular já foi encerrado.', invalid_note: 'O texto ficou grande demais.', request_type_mismatch: 'Esse pedido do titular é de outro tipo.',
  invalid_period: 'Período inválido.', nothing_to_close: 'Não há movimento novo para fechar.', branch_address_required: 'Preencha o endereço da unidade antes de ativar.',
  slug_taken: 'Esse endereço de loja já existe.', invalid_data: 'Algum campo está inválido. Confira os valores.', template_invalid_placeholder: 'O texto usa um campo desconhecido entre {{ }}.',
  message_not_pending: 'Essa mensagem já foi tratada.', invalid_phone_number: 'Telefone inválido.', invalid_mode: 'Modo inválido.', payments_not_configured: 'A loja ainda não tem conta de pagamento.',
  too_many_tenants: 'Limite de restaurantes por usuário atingido.', not_platform_admin: 'Só o administrador da plataforma pode fazer isso.', invalid_plan_key: 'Chave de plano inválida.',
  unknown_limit: 'Limite desconhecido.', invalid_limit: 'Valor de limite inválido.', unknown_feature: 'Recurso desconhecido.', invalid_feature: 'Valor de recurso inválido.',
  invalid_credentials: 'E-mail ou senha incorretos.', too_many_attempts: 'Muitas tentativas erradas. Aguarde alguns minutos.', wrong_password: 'A senha atual não confere.',
  password_too_short: 'A senha precisa ter ao menos 8 caracteres.', password_too_long: 'A senha pode ter no máximo 72 caracteres.',
  password_too_weak: 'Essa senha é fácil de adivinhar (ou é igual ao seu e-mail). Escolha outra.', password_unchanged: 'A nova senha precisa ser diferente da atual.',
  password_mismatch: 'As duas senhas novas são diferentes.', session_expired: 'Sua sessão venceu. Entre de novo.',
};
export function errMsg(e) {
  const code = e?.code ?? String(e?.message ?? e);
  if (ERRORS[code]) return ERRORS[code];
  return `Não foi possível concluir (${String(code).slice(0, 120)}).`;
}

// ── avisos e janelas ──
export function toast(msg, kind = 'ok') {
  const box = document.getElementById('toasts');
  const t = document.createElement('div'); t.className = 'toast'; t.dataset.kind = kind; t.textContent = msg; t.setAttribute('role', 'status');
  box.append(t); setTimeout(() => t.remove(), kind === 'err' ? 6000 : 3200);
}

/** Abre uma janela. `body` é h``; os botões com data-close fecham. Devolve uma Promise com o resultado de onSubmit (ou null se fechou). */
export function openDialog({ title, body, submit = 'Salvar', cancel = 'Cancelar', danger = false, size = '', onSubmit, footerExtra, hideFooter = false, onOpen }) {
  return new Promise(resolve => {
    const dlg = document.createElement('dialog'); dlg.className = `dlg ${size}`;
    setHtml(dlg, h`<form method="dialog" novalidate>
      <div class="dlg-h"><h2>${title}</h2><button type="button" class="btn icon" data-close aria-label="Fechar"><svg class="ic"><use href="#i-x"/></svg></button></div>
      <div class="dlg-b">${body}</div>
      ${hideFooter ? '' : h`<div class="dlg-f"><span class="err" data-err role="alert"></span>${footerExtra ?? ''}
        ${cancel ? h`<button type="button" class="btn" data-close>${cancel}</button>` : ''}
        ${onSubmit ? h`<button type="submit" class="btn ${danger ? 'danger' : 'primary'}" data-submit>${submit}</button>` : ''}</div>`}
    </form>`);
    document.body.append(dlg);
    let done = false;
    const finish = v => { if (done) return; done = true; if (dlg.open) dlg.close(); dlg.remove(); resolve(v); };
    dlg.addEventListener('close', () => finish(null));
    dlg.addEventListener('click', e => { if (e.target.closest('[data-close]')) finish(null); });
    const form = dlg.querySelector('form');
    form.addEventListener('submit', async e => {
      e.preventDefault();
      if (!onSubmit) return;
      const btn = dlg.querySelector('[data-submit]'); const err = dlg.querySelector('[data-err]');
      err.textContent = ''; btn.disabled = true;
      try {
        const r = await onSubmit(formData(form), dlg);
        if (r !== false) finish(r ?? true);
      } catch (ex) { err.textContent = errMsg(ex); }
      finally { btn.disabled = false; }
    });
    dlg.showModal();
    dlg.querySelector('input:not([type=hidden]),select,textarea')?.focus();
    dlg.__finish = finish;
    onOpen?.(dlg, finish);
  });
}
export const closeDialogs = () => document.querySelectorAll('dialog.dlg').forEach(d => d.__finish?.(null));

export function formData(form) {
  const out = {};
  for (const el of form.elements) {
    if (!el.name) continue;
    if (el.type === 'checkbox') out[el.name] = el.checked;
    else if (el.type === 'radio') { if (el.checked) out[el.name] = el.value; }
    else if (el.type === 'select-multiple') out[el.name] = [...el.selectedOptions].map(o => o.value);
    else out[el.name] = el.value;
  }
  return out;
}

export async function confirmBox(message, { title = 'Confirmar', ok = 'Confirmar', danger = false } = {}) {
  const r = await openDialog({ title, size: 'sm', body: h`<p>${message}</p>`, submit: ok, danger, onSubmit: () => true });
  return r === true;
}

/** Liga ações por data-act em um elemento: <button data-act="x" data-id="1"> chama handlers.x(id, elemento, evento). */
export function wire(root, handlers) {
  root.addEventListener('click', async e => {
    const el = e.target.closest('[data-act]');
    if (!el || !root.contains(el)) return;
    const fn = handlers[el.dataset.act];
    if (!fn) return;
    if (el.tagName === 'A') e.preventDefault();
    if (el.disabled) return;
    el.disabled = true;
    try { await fn(el.dataset.id, el, e); }
    catch (ex) { toast(errMsg(ex), 'err'); if (!(ex?.code || ex?.message)) console.error(ex); }
    finally { el.disabled = false; }
  });
}

export const icon = (name, cls = '') => raw(`<svg class="ic ${cls}" aria-hidden="true"><use href="#i-${name}"/></svg>`);
export const badge = (text, kind = '') => h`<span class="badge ${kind}">${text}</span>`;
export const empty = (text, action = '') => h`<div class="empty"><p>${text}</p>${action}</div>`;
export const field = (label, control, hint = '') => h`<div class="field"><label>${label}</label>${control}${hint ? h`<span class="hint">${hint}</span>` : ''}</div>`;
export const options = (list, selected) => list.map(([v, l]) => h`<option value="${v}" ${String(v) === String(selected) ? raw('selected') : ''}>${l}</option>`);
export const debounce = (fn, ms = 250) => { let t; return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); }; };
