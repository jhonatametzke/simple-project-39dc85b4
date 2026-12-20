// Financeiro: resumo do período, vendas, conferência do razão e fechamento de caixa.
import { h, raw, setHtml, brl, num, dmy, dmyhm, dayBr, dayOnly, isoDay, icon, empty, wire, toast, openDialog, confirmBox, field, badge, cents, MOD, CHANNEL, PAY } from '../ui.mjs';

const addDays = (d, n) => { const x = new Date(`${d}T12:00:00`); x.setDate(x.getDate() + n); return isoDay(x); };

export default {
  id: 'financeiro', title: 'Financeiro', icon: 'cash',
  when: c => c.tenant && c.canAny('finance.read', 'reports.read'),
  async mount(el, ctx, shell) {
    let alive = true;
    const tabs = [['resumo', 'Resumo', 'finance.read'], ['vendas', 'Vendas', 'reports.read'], ['caixa', 'Caixa', 'finance.read'], ['conferencia', 'Conferência', 'finance.read']].filter(t => ctx.can(t[2]));
    let tab = tabs[0][0], from = isoDay(), to = isoDay();
    setHtml(el, h`<div class="tabs" role="tablist">${tabs.map(([k, l], i) => h`<button role="tab" data-tab="${k}" aria-selected="${String(i === 0)}">${l}</button>`)}</div>
      <div class="toolbar" id="period"><div class="chips"><button class="chip" data-p="0">Hoje</button><button class="chip" data-p="6">7 dias</button><button class="chip" data-p="29">30 dias</button></div>
        <label class="field" style="grid-auto-flow:column;align-items:center;gap:8px"><span class="muted">De</span><input type="date" id="from" style="width:auto"></label><label class="field" style="grid-auto-flow:column;align-items:center;gap:8px"><span class="muted">até</span><input type="date" id="to" style="width:auto"></label></div>
      <div id="body"><div class="skel"></div></div>`);
    const body = () => el.querySelector('#body');
    const syncPeriod = () => { el.querySelector('#from').value = from; el.querySelector('#to').value = to; el.querySelector('#period').hidden = tab === 'caixa' || tab === 'conferencia'; };

    async function paintResumo() {
      const s = await ctx.rpcBranch('finance_summary', { from, to });
      const days = s.by_day ?? []; const maxNet = Math.max(1, ...days.map(d => Math.abs(Number(d.net_cents))));
      setHtml(body(), h`<div class="kpis"><div class="kpi"><small>Vendas brutas</small><b>${brl(s.gross_cents)}</b><span>${s.orders} pedido(s)</span></div><div class="kpi"><small>Reembolsos</small><b>${brl(s.refunds_cents)}</b></div>
        <div class="kpi"><small>Líquido</small><b>${brl(s.net_cents)}</b><span>ticket médio ${brl(s.average_ticket_cents)}</span></div></div>
        ${days.length ? h`<section class="panel"><h2>Líquido por dia</h2><div class="chart" data-max="${brl(maxNet)}">${days.map(d => h`<div class="b ${dayOnly(d.date) === isoDay() ? 'today' : ''}"><em>${brl(d.net_cents).replace(/\s/g, '')}</em><i style="height:${Math.max(2, (Number(d.net_cents) / maxNet) * 100)}%"></i></div>`)}</div><div class="xl">${days.map(d => h`<span>${dayBr(d.date).slice(0, 5)}</span>`)}</div></section>` : empty('Sem movimento nesse período.')}
        ${Object.keys(s.by_method ?? {}).length ? h`<section class="panel"><h2>Por forma de pagamento</h2><div class="table-wrap"><table class="table"><thead><tr><th>Forma</th><th class="r">Bruto</th><th class="r">Taxas</th><th class="r">Reembolsos</th></tr></thead><tbody>
          ${Object.entries(s.by_method).map(([m, v]) => h`<tr><td>${PAY[m] ?? m}</td><td class="r n">${brl(v.gross_cents)}</td><td class="r n">${brl(v.fees_cents)}</td><td class="r n">${brl(v.refunds_cents)}</td></tr>`)}</tbody></table></div></section>` : ''}`);
    }
    async function paintVendas() {
      const r = await ctx.rpcBranch('sales_report', { from, to });
      const top = r.top_products ?? []; const hours = r.orders_by_hour ?? []; const maxH = Math.max(1, ...hours.map(x => x.orders));
      setHtml(body(), h`<div class="kpis"><div class="kpi"><small>Faturamento</small><b>${brl(r.revenue_cents)}</b><span>${r.completed_orders} concluído(s)</span></div><div class="kpi"><small>Ticket médio</small><b>${brl(r.average_ticket_cents)}</b></div>
        <div class="kpi"><small>Descontos</small><b>${brl(r.discounts_cents)}</b></div><div class="kpi"><small>Taxas de entrega</small><b>${brl(r.delivery_fees_cents)}</b></div><div class="kpi"><small>Cancelados</small><b>${r.cancelled_orders}</b></div></div>
        <div class="cols2"><section class="panel"><h2>Mais vendidos</h2>${top.length ? h`<div class="bars">${top.map(p => h`<div class="hbar"><span>${p.name}</span><span class="t"><i style="width:${(p.quantity / top[0].quantity) * 100}%"></i></span><b>${p.quantity} · ${brl(p.revenue_cents)}</b></div>`)}</div>` : empty('Sem vendas nesse período.')}</section>
          <section class="panel"><h2>Como vendeu</h2><div class="bars">${Object.entries(r.by_modality ?? {}).map(([k, n]) => h`<div class="hbar"><span>${MOD[k] ?? k}</span><span class="t"><i style="width:${(n / Math.max(1, r.completed_orders)) * 100}%"></i></span><b>${n}</b></div>`)}
          ${Object.entries(r.by_channel ?? {}).map(([k, n]) => h`<div class="hbar"><span>${CHANNEL[k] ?? k}</span><span class="t"><i style="width:${(n / Math.max(1, r.completed_orders)) * 100}%"></i></span><b>${n}</b></div>`)}</div></section></div>
        ${hours.length ? h`<section class="panel"><h2>Pedidos por hora</h2><div class="chart" data-max="${maxH}">${hours.map(x => h`<div class="b"><em>${x.orders}</em><i style="height:${(x.orders / maxH) * 100}%"></i></div>`)}</div><div class="xl">${hours.map(x => h`<span>${x.hour}h</span>`)}</div></section>` : ''}`);
    }
    async function paintCaixa() {
      const branch = ctx.writeBranchId;
      const [open, closings] = await Promise.all([ctx.rpc('open_cash', { branch }), ctx.select('cash_closings', { order: [['closed_at', 'desc']], limit: 15 })]);
      setHtml(body(), h`<section class="panel"><div class="head"><h2>Caixa aberto</h2><span class="grow"></span><span class="muted">${open.since ? `desde ${dmyhm(open.since)}` : 'desde o início'}</span></div>
        <div class="kpis"><div class="kpi"><small>Vendas</small><b>${brl(open.gross_cents)}</b><span>${open.entries} lançamento(s)</span></div><div class="kpi"><small>Reembolsos</small><b>${brl(open.refunds_cents)}</b></div><div class="kpi"><small>Taxas</small><b>${brl(open.fees_cents)}</b></div>
          <div class="kpi"><small>Ajustes</small><b>${brl(open.adjustments_cents)}</b></div><div class="kpi"><small>Líquido a fechar</small><b>${brl(open.net_cents)}</b></div></div>
        ${ctx.can('finance.manage') && !ctx.readOnly ? h`<div class="row"><button class="btn primary" data-act="close">Fechar o caixa</button><button class="btn" data-act="adjust">Lançar ajuste</button></div>` : ''}</section>
        <section class="panel"><h2>Fechamentos anteriores</h2>${closings.length ? h`<div class="table-wrap"><table class="table"><thead><tr><th>Fechado em</th><th class="r">Pedidos</th><th class="r">Bruto</th><th class="r hide-sm">Reembolsos</th><th class="r">Líquido</th><th class="hide-sm">Observação</th></tr></thead><tbody>
          ${closings.map(c => h`<tr><td class="n">${dmyhm(c.closed_at)}</td><td class="r n">${c.orders_count}</td><td class="r n">${brl(c.gross_cents)}</td><td class="r n hide-sm">${brl(c.refunds_cents)}</td><td class="r n"><b>${brl(c.net_cents)}</b></td><td class="hide-sm">${c.notes ?? ''}</td></tr>`)}</tbody></table></div>` : empty('Nenhum fechamento ainda.')}</section>`);
    }
    async function paintConferencia() {
      const r = await ctx.rpc('finance_reconciliation');
      setHtml(body(), h`<section class="panel"><div class="head"><h2>Conferência do razão</h2><span class="grow"></span>${r.ok ? badge('Tudo bate', 'ok') : badge('Há diferenças', 'bad')}</div>
        <p class="muted">Compara os recebimentos registrados pela loja com o que está lançado no financeiro. Tudo precisa bater, centavo por centavo.</p>
        <dl class="kv"><dt>Pagamentos</dt><dd class="num">${brl(r.payments_total_cents)} · lançado ${brl(r.ledger_sales_cents)}</dd><dt>Reembolsos</dt><dd class="num">${brl(r.refunds_total_cents)} · lançado ${brl(r.ledger_refunds_cents)}</dd><dt>Taxas</dt><dd class="num">${brl(r.fees_total_cents)} · lançado ${brl(r.ledger_fees_cents)}</dd>
        <dt>Pagamento sem venda</dt><dd class="num">${r.payments_without_sale}</dd><dt>Reembolso sem lançamento</dt><dd class="num">${r.refunds_without_entry}</dd></dl></section>`);
    }
    const paint = async () => { if (!alive) return; syncPeriod(); const fn = { resumo: paintResumo, vendas: paintVendas, caixa: paintCaixa, conferencia: paintConferencia }[tab]; try { await fn(); } catch (e) { setHtml(body(), empty(e.code === 'plan_feature_unavailable' ? 'Este relatório não faz parte do plano atual.' : (e.code === 'forbidden' ? 'Você não tem permissão para ver isso.' : `Não foi possível carregar (${e.code ?? e.message}).`))); } shell.setSub(tab === 'caixa' || tab === 'conferencia' ? '' : from === to ? dayBr(from) : `${dayBr(from)} a ${dayBr(to)}`); };
    await paint();

    el.querySelector('.tabs').addEventListener('click', async e => { const b = e.target.closest('[data-tab]'); if (!b) return; tab = b.dataset.tab; el.querySelectorAll('.tabs button').forEach(x => x.setAttribute('aria-selected', String(x === b))); await paint(); });
    el.querySelector('#period').addEventListener('click', async e => { const b = e.target.closest('[data-p]'); if (!b) return; to = isoDay(); from = addDays(to, -Number(b.dataset.p)); await paint(); });
    el.querySelector('#from').addEventListener('change', async e => { if (e.target.value) { from = e.target.value; if (from > to) to = from; await paint(); } });
    el.querySelector('#to').addEventListener('change', async e => { if (e.target.value) { to = e.target.value; if (to < from) from = to; await paint(); } });
    wire(el, {
      close: async () => {
        const r = await openDialog({ title: 'Fechar o caixa', size: 'sm', submit: 'Fechar caixa', body: h`<p class="muted">Isso encerra o período aberto e guarda o fechamento. Os próximos lançamentos entram num caixa novo.</p>${field('Observação (opcional)', h`<input name="notes" maxlength="200">`)}`,
          onSubmit: async f => { await ctx.rpc('close_cash', { branch: ctx.writeBranchId, notes: f.notes?.trim() || null }); toast('Caixa fechado.'); return true; } });
        if (r) await paint();
      },
      adjust: async () => {
        const r = await openDialog({ title: 'Lançar ajuste', size: 'sm', submit: 'Lançar', body: h`${field('Valor (R$)', h`<input name="v" inputmode="decimal" placeholder="Use - para tirar. Ex.: -10,00">`)}${field('Motivo (obrigatório)', h`<input name="reason" maxlength="200">`)}`,
          onSubmit: async f => { const neg = String(f.v).trim().startsWith('-'); const v = cents(String(f.v).replace('-', '')); await ctx.rpc('add_ledger_adjustment', { branch: ctx.writeBranchId, amount_cents: neg ? -v : v, reason: f.reason.trim() }); toast('Ajuste lançado.'); return true; } });
        if (r) await paint();
      },
    });
    return { refresh: () => tab === 'caixa' ? null : null, destroy() { alive = false; } };
  },
};
