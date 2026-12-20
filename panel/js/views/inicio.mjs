// Início: o dia do restaurante num relance.
import { h, setHtml, brl, num, hhmm, isoDay, icon, empty, wire, orderLabel, MOD } from '../ui.mjs';
import { openOrder } from './_order.mjs';

const STAGES = [['pending_confirmation', 'Aguardando confirmação'], ['confirmed', 'Confirmados'], ['preparing', 'Em preparo'], ['ready', 'Prontos'], ['out_for_delivery', 'Em rota']];

export default {
  id: 'inicio', title: 'Início', icon: 'home',
  when: c => c.tenant && c.can('orders.read'),
  async mount(el, ctx, shell) {
    let alive = true;
    const first = (ctx.access.user.name ?? '').split(' ')[0];
    const hour = new Date().getHours();
    setHtml(el, h`<div id="welcome"></div><div id="alerts" class="alertbar"></div><div class="kpis" id="kpis"></div><div class="cols2" id="panels"></div>`);

    async function refresh() {
      const day = isoDay();
      const wantFinance = ctx.can('finance.read');
      const wantReports = ctx.can('reports.read') && ctx.feature('reports');
      const [active, today, alerts, fin, sales, usage] = await Promise.all([
        ctx.select('orders', { columns: 'id,status,display_number,branch_id', where: { status: ['in', STAGES.map(s => s[0])] } }),
        ctx.select('orders', { columns: 'status,total_cents,branch_id', where: { local_date: day } }),
        ctx.rpcBranch('order_alerts'),
        wantFinance ? ctx.rpcBranch('finance_summary', { from: day, to: day }) : null,
        wantReports ? ctx.rpcBranch('sales_report', { from: day, to: day }) : null,
        ctx.canAny('billing.read', 'team.manage') ? ctx.rpc('tenant_plan_usage') : null,
      ]);
      if (!alive) return;
      const inBranch = r => !ctx.branchId || r.branch_id === ctx.branchId;
      const act = active.filter(inBranch), td = today.filter(inBranch);
      const valid = td.filter(o => o.status !== 'cancelled' && o.status !== 'pending_confirmation');
      const revenue = fin ? Number(fin.gross_cents) - Number(fin.refunds_cents) : valid.reduce((s, o) => s + Number(o.total_cents), 0);
      const lateN = alerts.filter(a => a.type === 'late').length;

      const t = ctx.tenant;
      setHtml(el.querySelector('#welcome'), t.status !== 'active' ? h`<div class="welcome"><h2>Vamos abrir as portas?</h2><p>${t.name} ainda não está recebendo pedidos. Complete o cadastro da unidade, dos horários, das regiões de entrega e da conta de pagamento, e ative o restaurante em Configurações.</p>
        <div class="row"><a class="btn primary" href="#/config">Ir para Configurações</a></div></div>` : '');
      setHtml(el.querySelector('#alerts'), alerts.map(a => h`<div class="alert ${a.type === 'late' ? '' : 'warn'}">${icon(a.type === 'late' ? 'alert' : 'clock')}<span class="grow">${a.type === 'late' ? `Pedido #${a.display_number} está atrasado.` : `Pedido #${a.display_number} espera confirmação há mais tempo que o combinado.`}</span><button class="btn sm" data-act="open" data-id="${a.order_id}">Abrir</button></div>`));
      setHtml(el.querySelector('#kpis'), h`
        <div class="kpi"><small>${hour < 12 ? 'Bom dia' : hour < 18 ? 'Boa tarde' : 'Boa noite'}, ${first}</small><b>${num(act.length)}</b><span>pedido(s) em andamento</span></div>
        <div class="kpi"><small>Pedidos de hoje</small><b>${num(valid.length)}</b><span>${td.filter(o => o.status === 'cancelled').length} cancelado(s)</span></div>
        <div class="kpi"><small>${fin ? 'Vendas líquidas de reembolso' : 'Vendas de hoje'}</small><b>${brl(revenue)}</b><span>${fin ? `ticket médio ${brl(fin.average_ticket_cents)}` : 'pedidos pagos'}</span></div>
        <div class="kpi ${lateN ? 'dash-kpi-warn' : ''}"><small>Atrasados</small><b>${lateN}</b><span>passaram do prometido</span></div>`);

      const maxStage = Math.max(1, ...STAGES.map(([s]) => act.filter(o => o.status === s).length));
      const hours = sales?.orders_by_hour ?? [];
      const maxH = Math.max(1, ...hours.map(x => x.orders));
      setHtml(el.querySelector('#panels'), h`
        <section class="panel"><h2>Pedidos por etapa</h2><div class="bars">${STAGES.map(([s, label]) => {
          const n = act.filter(o => o.status === s).length;
          return h`<div class="hbar"><span>${label}</span><span class="t"><i style="width:${(n / maxStage) * 100}%"></i></span><b>${n}</b></div>`;
        })}</div><a class="btn sm" href="#/pedidos">Abrir o quadro de pedidos</a></section>
        ${sales ? h`<section class="panel"><h2>Mais vendidos hoje</h2>${sales.top_products.length ? h`<div class="bars">${sales.top_products.slice(0, 5).map(p => h`<div class="hbar"><span>${p.name}</span><span class="t"><i style="width:${(p.quantity / sales.top_products[0].quantity) * 100}%"></i></span><b>${p.quantity}</b></div>`)}</div>` : empty('Ainda sem vendas hoje.')}</section>` : ''}
        ${hours.length ? h`<section class="panel"><h2>Pedidos por hora</h2><div class="chart" data-max="${maxH}">${hours.map(x => h`<div class="b"><em>${x.orders}</em><i style="height:${(x.orders / maxH) * 100}%"></i></div>`)}</div><div class="xl">${hours.map(x => h`<span>${x.hour}h</span>`)}</div></section>` : ''}
        ${usage ? h`<section class="panel"><h2>Plano ${usage.plan.name}</h2><div class="bars">${Object.entries(usage.limits).map(([k, v]) => h`<div class="hbar"><span>${{ max_users: 'Usuários', max_branches: 'Unidades', max_products: 'Produtos', max_orders_month: 'Pedidos no mês' }[k] ?? k}</span><span class="t"><i style="width:${v.limit ? Math.min(100, (v.used / v.limit) * 100) : 8}%"></i></span><b>${v.used}${v.limit ? ` / ${v.limit}` : ''}</b></div>`)}</div></section>` : ''}`);
      shell.setSub(`${new Date().toLocaleDateString('pt-BR', { weekday: 'long', day: 'numeric', month: 'long' })}`);
    }
    await refresh();
    wire(el, { open: id => openOrder(ctx, id, { onChange: refresh }) });
    return { refresh, destroy() { alive = false; } };
  },
};
