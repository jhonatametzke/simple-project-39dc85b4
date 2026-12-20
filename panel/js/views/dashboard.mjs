// Dashboard: os números do restaurante (vendas e operação) e, para a administração, os da plataforma.
// Só leitura. Os dados vêm de dashboard_overview e platform_overview (migração 0017), que conferem a permissão no banco.
// Os gráficos são HTML e CSS puros (nada externo): cada um tem dica ao passar o mouse e uma versão em tabela, para quem não enxerga cores.
import { h, raw, setHtml, brl, num, isoDay, dayBr, dayOnly, icon, empty, wire, MOD, CHANNEL, PAY, DELIVERY_STATUS } from '../ui.mjs';

const PERIODS = [[1, 'Hoje'], [7, '7 dias'], [30, '30 dias']];
const STAGES = [['pending_confirmation', 'Aguardando confirmação'], ['confirmed', 'Confirmados'], ['preparing', 'Em preparo'], ['ready', 'Prontos'], ['out_for_delivery', 'Em rota']];
const QUEUES = { messages_stuck: 'Mensagens paradas', unconfirmed_orders_overdue: 'Pedidos sem confirmação da loja',
                 delivery_incidents_open: 'Problemas de entrega abertos' };
const LAST24 = { errors: 'Erros' };
const SUBS = { trialing: 'Em teste', active: 'Em dia', past_due: 'Pagamento pendente', cancelled: 'Cancelada' };
const WEEK = ['dom', 'seg', 'ter', 'qua', 'qui', 'sex', 'sáb'];
const WEEK_LONG = ['domingo', 'segunda-feira', 'terça-feira', 'quarta-feira', 'quinta-feira', 'sexta-feira', 'sábado'];
const WEEK_ORDER = [1, 2, 3, 4, 5, 6, 0];                                       // a semana começa na segunda
const ORDER_ST = { pending_confirmation: 'Aguardando confirmação', confirmed: 'Confirmado', preparing: 'Em preparo', ready: 'Pronto', out_for_delivery: 'Em rota', completed: 'Concluído', cancelled: 'Cancelado' };
const ORDER_BADGE = { completed: 'ok', cancelled: 'bad', pending_confirmation: 'warn' };
const DEL_ORDER = ['awaiting_driver', 'driver_assigned', 'out_for_delivery', 'delivered', 'problem', 'cancelled'];
const DEL_BAR = { problem: 'bad', cancelled: 'muted', awaiting_driver: 'warn' };
const INCIDENT = { customer_absent: 'Cliente ausente', wrong_address: 'Endereço errado', refused: 'Cliente recusou', vehicle: 'Problema no veículo', other: 'Outro' };
const TENANT_ST = { active: 'Ativo', trial: 'Em teste', suspended: 'Suspenso', cancelled: 'Cancelado' };

let period = 7;                         // a escolha vale enquanto o painel estiver aberto
let lastTab = null;

// ── datas ──
const daysAgo = n => { const d = new Date(); d.setDate(d.getDate() - n); return isoDay(d); };
const asDate = s => { const [y, m, d] = dayOnly(s).split('-').map(Number); return new Date(y, m - 1, d); };
const two = n => String(n).padStart(2, '0');
const dayShort = (s, withWeekday) => { const d = asDate(s); return withWeekday ? `${WEEK[d.getDay()]} ${two(d.getDate())}` : `${two(d.getDate())}/${two(d.getMonth() + 1)}`; };
const dayFull = s => `${WEEK[asDate(s).getDay()]}, ${dayBr(s)}`;

// ── números ──
const pct = (a, b) => (Number(b) ? Math.round((Number(a) / Number(b)) * 100) : 0);
const money0 = c => `R$ ${num(Number(c) / 100)}`;                                  // eixo: sem centavos
const mins = m => (m == null ? '–' : Number(m) < 1 ? 'menos de 1 min' : `${num(m)} min`);
/** Quantidade de estoque com a unidade certa: 25110 g vira 25,1 kg. */
const qty = (v, unit) => { v = Number(v); const big = Math.abs(v) >= 1000; return unit === 'g' ? (big ? `${num(v / 1000, 1)} kg` : `${num(v)} g`) : unit === 'ml' ? (big ? `${num(v / 1000, 1)} L` : `${num(v)} ml`) : `${num(v)} un`; };
const niceMax = (v, int) => {
  if (!(v > 0)) return int ? 2 : 1;
  const p = 10 ** Math.floor(Math.log10(v)), f = v / p;
  let m = ([1, 1.2, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10].find(s => f <= s + 1e-9) ?? 10) * p;
  if (int) { m = Math.ceil(m); if (m < 2) m = 2; if (m % 2) m += 1; }
  return m;
};

/** Variação contra o período anterior: seta e sinal (nunca só a cor). `goodUp`: subir é bom? */
function delta(cur, prev, cmp, goodUp = true) {
  if (cur == null) return h`<span class="delta flat">sem vendas no período</span>`;       // ex.: ticket médio de quem não vendeu nada
  cur = Number(cur); prev = Number(prev ?? 0);
  if (!prev) return h`<span class="delta flat">sem vendas ${cmp === 'ontem' ? 'ontem' : 'no período anterior'}${cur ? ' para comparar' : ''}</span>`;
  const p = Math.round(((cur - prev) / prev) * 100);
  if (p === 0) return h`<span class="delta flat">= igual ${cmp === 'ontem' ? 'a ontem' : 'ao período anterior'}</span>`;
  const up = p > 0;
  return h`<span class="delta ${up === goodUp ? 'good' : 'bad'}"><span aria-hidden="true">${up ? '▲' : '▼'}</span> ${up ? '+' : ''}${p}%<span class="vh">${up ? ' a mais' : ' a menos'}</span></span> <small>vs ${cmp}</small>`;
}
const kpi = (label, value, sub, cls = '') => h`<div class="kpi ${cls}"><small>${label}</small><b>${value}</b><span>${sub}</span></div>`;

// ── gráficos ──
/** Colunas verticais. rows: [{ x, v, tip }]. As dicas ficam em `tips` (por gráfico), nunca em atributos. */
function columns(id, tips, rows, { axis, int = false, label, none }) {
  if (!rows.some(r => r.v > 0)) return empty(none);
  const max = niceMax(Math.max(...rows.map(r => r.v)), int);
  const step = Math.max(1, Math.ceil(rows.length / 8));
  tips[id] = rows.map(r => r.tip);
  return h`<div class="vc-wrap" data-chart="${id}"><div class="vchart" role="img" aria-label="${label}">
    <div class="vc-y" aria-hidden="true"><span>${axis(max)}</span><span>${axis(max / 2)}</span><span>${axis(0)}</span></div>
    <div class="vc-plot" aria-hidden="true"><i class="vc-grid" style="bottom:50%"></i><i class="vc-grid" style="bottom:100%"></i>
      ${rows.map((r, i) => h`<div class="vc-col" data-i="${i}"><span class="vc-bar${r.v ? '' : ' zero'}" style="height:${(r.v / max) * 100}%"></span></div>`)}</div>
    <div class="vc-x" aria-hidden="true">${rows.map((r, i) => h`<span>${i % step === 0 ? h`<i class="lg">${r.x}</i><i class="sh">${r.s ?? r.x}</i>` : ''}</span>`)}</div></div>
    <div class="vc-tip" hidden></div></div>`;
}

/** Barras horizontais para comparar categorias. rows: [{ label, v, text?, cls? }]. */
function hbars(rows, max = Math.max(1, ...rows.map(r => r.v))) {
  return h`<div class="bars">${rows.map(r => h`<div class="hbar ${r.cls ?? ''}"><span>${r.label}</span><span class="t"><i style="width:${r.v ? Math.max(2, (r.v / max) * 100) : 0}%"></i></span><b>${r.text ?? num(r.v)}</b></div>`)}</div>`;
}
const share = (obj, names, total) => Object.entries(obj ?? {}).sort((a, b) => b[1] - a[1]).map(([k, n]) => ({ label: names[k] ?? k, v: n, text: `${num(n)} · ${pct(n, total)}%` }));

const tableView = (key, open, summary, head, rows) => h`<details class="dash-table" data-key="${key}" ${open.has(key) ? raw('open') : ''}><summary>${summary}</summary>
  <div class="table-wrap"><table class="table"><thead><tr>${head.map((x, i) => h`<th class="${i ? 'r' : ''}">${x}</th>`)}</tr></thead>
  <tbody>${rows.map(r => h`<tr>${r.map((c, i) => h`<td class="${i ? 'n r' : ''}">${c}</td>`)}</tr>`)}</tbody></table></div></details>`;

/** Faturamento médio por dia da semana (só faz sentido com mais de uma semana). `what`: «Faturamento» ou «Vendas dos restaurantes». */
function weekdayPanel(d, tips, open, what) {
  const rows = WEEK_ORDER.map(dow => {
    const x = d.by_weekday.find(w => w.dow === dow), avg = x.days ? Number(x.revenue_cents) / x.days : 0;
    return { x: WEEK[dow], v: avg, x2: x, dow, avg, tip: h`<b>${WEEK_LONG[dow]}</b><span>${what} médio <b>${brl(avg)}</b> por dia</span><span>${brl(x.revenue_cents)} em ${num(x.days)} dia(s) · ${num(x.orders)} venda(s)</span>` };
  });
  return h`<section class="panel"><h2>Por dia da semana <small>média por dia</small></h2>
    ${columns('weekday', tips, rows, { axis: money0, label: `${what} médio por dia da semana, de ${dayBr(d.period.from)} a ${dayBr(d.period.to)}.`, none: 'Nenhuma venda nesse período.' })}
    ${tableView('weekday', open, 'Ver em tabela', ['Dia da semana', 'Dias no período', 'Vendas', 'Total', 'Média por dia'], rows.map(r => [WEEK_LONG[r.dow], num(r.x2.days), num(r.x2.orders), brl(r.x2.revenue_cents), brl(r.avg)]))}</section>`;
}

/** Do pedido feito até a venda: onde os pedidos se perdem. */
const funnel = t => h`<section class="panel"><h2>Do pedido à venda</h2>
  ${t.placed ? hbars([
    { label: 'Pedidos feitos', v: t.placed, text: num(t.placed) },
    { label: 'Pagos', v: t.paid, text: `${num(t.paid)} · ${pct(t.paid, t.placed)}%` },
    { label: 'Cancelados depois de pagos', v: t.cancelled_after_payment, text: num(t.cancelled_after_payment), cls: 'bad' },
    { label: 'Cancelados sem recebimento', v: t.abandoned, text: num(t.abandoned), cls: 'warn' },
    { label: 'Aguardando confirmação da loja', v: t.unpaid_open, text: num(t.unpaid_open), cls: 'muted' }], t.placed) : empty('Nenhum pedido nesse período.')}
  <p class="hint">Venda é pedido pago e não cancelado. Cancelado depois de pago foi reembolsado.</p></section>`;

/** Entregas do período (o restaurante vê também por entregador; a plataforma, só os totais). */
function deliveriesPanel(dv, { drivers = true } = {}) {
  if (!dv.total) return h`<section class="panel"><h2>Entregas <small>pedidos do período</small></h2>${empty('Nenhuma entrega nesse período.')}</section>`;
  const inc = dv.incidents;
  return h`<section class="panel"><h2>Entregas <small>pedidos do período</small></h2>
    <div class="kpis">
      ${kpi('Entregas', num(dv.total), `${num(dv.delivered)} entregue(s)`)}
      ${kpi('Tempo em rota', mins(dv.avg_route_minutes), 'da saída à entrega')}
      ${kpi('Entregues no prazo', dv.with_promise ? `${pct(dv.on_time, dv.with_promise)}%` : '–', dv.with_promise ? `${num(dv.on_time)} de ${num(dv.with_promise)}` : 'sem entregas concluídas')}
      ${inc ? kpi('Problemas abertos', num(inc.open), inc.total ? `${num(inc.total)} no período` : 'nenhum no período', inc.open ? 'dash-kpi-warn' : '') : ''}
    </div>
    <div class="cols2 wide">
      <div><h3>Situação das entregas</h3>${hbars(DEL_ORDER.filter(k => dv.by_status[k]).map(k => ({ label: DELIVERY_STATUS[k] ?? k, v: dv.by_status[k], cls: DEL_BAR[k] ?? '' })), dv.total)}
        ${inc?.total ? h`<h3>Problemas registrados</h3><div class="row">${Object.entries(inc.by_type).map(([k, n]) => h`<span class="badge bad">${INCIDENT[k] ?? k}: ${num(n)}</span>`)}</div>` : ''}</div>
      ${drivers ? h`<div><h3>Por entregador</h3>${dv.by_driver.length ? h`<div class="table-wrap"><table class="table"><thead><tr><th>Entregador</th><th class="r">Entregas</th><th class="r">Entregues</th><th class="r">Tempo em rota</th></tr></thead>
        <tbody>${dv.by_driver.map(x => h`<tr><td><b>${x.name}</b></td><td class="n r">${num(x.deliveries)}</td><td class="n r">${num(x.delivered)}</td><td class="n r">${mins(x.avg_minutes)}</td></tr>`)}</tbody></table></div>` : empty('Nenhuma entrega com entregador ainda.')}</div>` : ''}
    </div></section>`;
}

export default {
  id: 'dashboard', title: 'Dashboard', icon: 'chart',
  when: c => !!(c.tenant && c.can('reports.read')) || c.isPlatform(),
  async mount(el, ctx, shell) {
    let alive = true, last = '', data = null;
    const tabs = [ctx.tenant && ctx.can('reports.read') ? ['rest', 'Vendas e operação'] : null, ctx.isPlatform() ? ['plat', 'Visão da plataforma'] : null].filter(Boolean);
    let tab = tabs.find(t => t[0] === lastTab)?.[0] ?? tabs[0][0];
    const open = new Set(), tips = {};

    setHtml(el, h`${tabs.length > 1 ? h`<div class="tabs" role="tablist">${tabs.map(([id, label]) => h`<button role="tab" data-act="tab" data-id="${id}" aria-selected="${id === tab}">${label}</button>`)}</div>` : ''}
      <div class="dash-bar"><div class="seg" role="group" aria-label="Período">${PERIODS.map(([d, label]) => h`<button data-act="period" data-id="${d}" aria-pressed="${d === period}">${label}</button>`)}</div><span class="grow"></span><small class="muted" id="range"></small></div>
      <div class="dash" id="dash" aria-live="polite"><div class="skel"></div><div class="skel"></div></div>`);
    const body = () => el.querySelector('#dash');

    const range = () => ({ from: daysAgo(period - 1), to: isoDay() });

    async function fetchData() {
      const r = range();
      if (tab === 'rest') return { tab, d: await ctx.rpcBranch('dashboard_overview', r) };
      const [d, health] = await Promise.all([ctx.db.rpc('platform_overview', r), ctx.db.rpc('platform_health')]);
      const { generated_at, ...rest } = health;                // a hora muda a cada consulta e não deve repintar a tela
      return { tab, d, health: rest };
    }

    // ───────── restaurante ─────────
    function restaurant({ d }) {
      const t = d.totals, p = d.previous, cmp = period === 1 ? 'ontem' : 'período anterior';
      const now = d.now, openNow = Object.entries(now.by_status).filter(([k]) => k !== 'pending_confirmation').reduce((s, [, n]) => s + n, 0);
      const ops = d.operations, cu = d.customers;
      const days = d.by_day.map(x => ({ x: dayShort(x.date, period <= 7), s: two(asDate(x.date).getDate()), v: Number(x.revenue_cents),
        tip: h`<b>${dayFull(x.date)}</b><span>Faturamento <b>${brl(x.revenue_cents)}</b></span><span>${num(x.orders)} venda(s)</span>` }));
      const hours = d.by_hour.map(x => ({ x: `${x.hour}h`, v: x.orders, tip: h`<b>${x.hour}h às ${x.hour + 1}h</b><span>${num(x.orders)} pedido(s)</span>` }));
      const pay = Object.fromEntries(Object.entries(d.by_method).map(([k, v]) => [k, v.orders]));
      const from = d.period.from, to = d.period.to;

      return h`
        <div class="kpis">
          ${kpi('Faturamento', brl(t.revenue_cents), delta(t.revenue_cents, p.revenue_cents, cmp))}
          ${kpi('Vendas', num(t.sales), delta(t.sales, p.sales, cmp))}
          ${kpi('Ticket médio', t.average_ticket_cents == null ? '–' : brl(t.average_ticket_cents), delta(t.average_ticket_cents, p.average_ticket_cents, cmp))}
          ${kpi('Cancelados depois de pagos', num(t.cancelled_after_payment), t.paid ? `${pct(t.cancelled_after_payment, t.paid)}% dos pagos · ${brl(t.refunded_cents)} reembolsados` : 'nenhum pedido pago')}
          ${kpi('Em andamento agora', num(openNow), now.late ? `${num(now.late)} atrasado(s)` : 'nenhum atrasado', now.late ? 'dash-kpi-warn' : '')}
          ${kpi('Clientes', num(cu.unique), `${num(cu.new)} novo(s) · ${num(cu.unique - cu.new)} voltaram`)}
        </div>
        ${period > 1 ? h`<section class="panel"><h2>Faturamento por dia <small>${dayBr(from)} a ${dayBr(to)}</small></h2>
          ${columns('days', tips, days, { axis: money0, label: `Faturamento por dia de ${dayBr(from)} a ${dayBr(to)}: total ${brl(t.revenue_cents)} em ${num(t.sales)} venda(s).`, none: 'Nenhuma venda nesse período.' })}
          ${tableView('days', open, 'Ver em tabela', ['Dia', 'Vendas', 'Faturamento'], d.by_day.map(x => [`${dayFull(x.date)}`, num(x.orders), brl(x.revenue_cents)]))}</section>` : ''}
        <div class="cols2">
          <section class="panel"><h2>Pedidos em andamento <small>agora</small></h2>
            ${hbars(STAGES.map(([k, label]) => ({ label, v: now.by_status[k] ?? 0 })))}
            <div class="row"><a class="btn sm" href="#/pedidos">Abrir o quadro de pedidos</a></div></section>
          <section class="panel"><h2>Mais vendidos</h2>
            ${d.top_products.length ? hbars(d.top_products.map(x => ({ label: x.name, v: x.quantity, text: `${num(x.quantity)} · ${brl(x.revenue_cents)}` })), d.top_products[0].quantity) : empty('Nenhuma venda nesse período.')}</section>
        </div>
        <div class="cols2">
          <section class="panel"><h2>Pedidos por hora do dia</h2>
            ${columns('hours', tips, hours, { axis: v => num(v), int: true, label: `Pedidos por hora do dia, de ${dayBr(from)} a ${dayBr(to)}.`, none: 'Nenhuma venda nesse período.' })}
            ${tableView('hours', open, 'Ver em tabela', ['Hora', 'Pedidos'], d.by_hour.filter(x => x.orders).map(x => [`${x.hour}h`, num(x.orders)]))}</section>
          <section class="panel"><h2>Como os pedidos chegam</h2>
            ${t.sales ? h`<h3>Modalidade</h3>${hbars(share(d.by_modality, MOD, t.sales))}<h3>Canal</h3>${hbars(share(d.by_channel, CHANNEL, t.sales))}<h3>Pagamento</h3>${hbars(share(pay, PAY, t.sales))}` : empty('Nenhuma venda nesse período.')}</section>
        </div>
        <div class="cols2">
          ${funnel(t)}
          <section class="panel"><h2>Cozinha</h2>
            <div class="kpis">
              ${kpi('Tempo até ficar pronto', mins(ops.avg_prep_minutes), 'do pedido confirmado ao pronto')}
              ${kpi('Concluídos no prazo', ops.with_promise ? `${pct(ops.on_time, ops.with_promise)}%` : '–', ops.with_promise ? `${num(ops.on_time)} de ${num(ops.with_promise)}` : 'sem pedidos concluídos')}
            </div>
            <div class="row"><a class="btn sm" href="#/cozinha">Abrir a cozinha</a></div></section>
        </div>
        <div class="cols2">
          <section class="panel"><h2>Financeiro <small>vendas do período</small></h2>
            <div class="kpis">
              ${kpi('Só os itens', brl(Number(t.revenue_cents) - Number(t.delivery_fees_cents)), 'faturamento sem a taxa de entrega')}
              ${kpi('Taxas de entrega', brl(t.delivery_fees_cents), 'já somadas no faturamento')}
              ${kpi('Descontos dados', brl(t.discounts_cents), 'já abatidos do faturamento')}
              ${kpi('Reembolsado', brl(t.refunded_cents), `${num(t.cancelled_after_payment)} pedido(s) cancelado(s) depois de pagos`, t.refunded_cents > 0 ? 'dash-kpi-warn' : '')}
            </div>
            <h3>Recebido por forma de pagamento</h3>
            ${Object.keys(d.by_method).length ? hbars(Object.entries(d.by_method).sort((a, b) => b[1].revenue_cents - a[1].revenue_cents)
              .map(([k, m]) => ({ label: PAY[k] ?? k, v: Number(m.revenue_cents), text: `${brl(m.revenue_cents)} · ${num(m.orders)} pedido(s)` }))) : empty('Nenhuma venda nesse período.')}
            <div class="row"><a class="btn sm" href="#/financeiro">Abrir o financeiro</a></div></section>
          ${period > 7 ? weekdayPanel(d, tips, open, 'Faturamento') : ''}
        </div>
        ${deliveriesPanel(d.deliveries)}
        ${d.stock ? h`<div class="cols2">
          <section class="panel"><h2>Estoque <small>${num(d.stock.items)} item(ns) controlado(s)</small></h2>
            ${d.stock.low ? h`<div class="alert warn">${icon('alert')}<span class="grow"><b>${num(d.stock.low)} item(ns)</b> no mínimo ou abaixo dele:</span></div>
              <ul class="flags">${d.stock.list.map(x => h`<li><span>${x.name}</span><span class="badge bad">${qty(x.quantity, x.unit)} · mínimo ${qty(x.min_quantity, x.unit)}</span></li>`)}</ul>`
              : h`<div class="alert ok">${icon('check')}<span class="grow"><b>Tudo acima do mínimo.</b> Nenhum item precisa de reposição agora.</span></div>`}
            <div class="row"><a class="btn sm" href="#/estoque">Abrir o estoque</a></div></section>
          <section class="panel"><h2>Mais consumidos <small>pelos pedidos do período</small></h2>
            ${d.stock.consumed.length ? hbars(d.stock.consumed.map(x => ({ label: x.name, v: Number(x.quantity), text: qty(x.quantity, x.unit) })), Number(d.stock.consumed[0].quantity)) : empty('Nenhum consumo de estoque nesse período.')}
            <p class="hint">O consumo sai da ficha técnica de cada produto vendido.</p></section>
        </div>` : ''}
        <section class="panel"><h2>Pedidos recentes <small>os ${num(d.recent.length)} mais novos do período</small></h2>
          ${d.recent.length ? h`<div class="table-wrap"><table class="table"><thead><tr><th>Pedido</th><th>Quando</th><th>Como</th><th>Situação</th><th class="r">Total</th></tr></thead>
            <tbody>${d.recent.map(o => h`<tr><td><b>#${o.number}</b></td><td>${dayShort(o.date)} ${o.time}</td><td>${MOD[o.modality] ?? o.modality} · ${CHANNEL[o.channel] ?? o.channel}</td>
              <td><span class="badge ${ORDER_BADGE[o.status] ?? ''}">${ORDER_ST[o.status] ?? o.status}</span></td><td class="n r">${brl(o.total_cents)}</td></tr>`)}</tbody></table></div>
            <div class="row"><a class="btn sm" href="#/pedidos">Abrir o quadro de pedidos</a></div>` : empty('Nenhum pedido nesse período.')}</section>
        <section class="panel"><h2>Cupons <small>${brl(t.discounts_cents)} em descontos no período</small></h2>
          ${d.coupons.length ? h`<div class="table-wrap"><table class="table"><thead><tr><th>Cupom</th><th class="r">Usos</th><th class="r">Desconto dado</th></tr></thead><tbody>${d.coupons.map(c => h`<tr><td><b>${c.code}</b></td><td class="n r">${num(c.uses)}</td><td class="n r">${brl(c.discount_cents)}</td></tr>`)}</tbody></table></div>` : empty('Nenhum cupom usado nesse período.')}</section>`;
    }

    // ───────── plataforma ─────────
    function platform({ d, health }) {
      const t = d.totals, p = d.previous, cmp = period === 1 ? 'ontem' : 'período anterior';
      const tn = d.tenants, active = tn.by_status.active ?? 0, total = Object.values(tn.by_status).reduce((s, n) => s + n, 0);
      const days = d.by_day.map(x => ({ x: dayShort(x.date, period <= 7), s: two(asDate(x.date).getDate()), v: Number(x.revenue_cents),
        tip: h`<b>${dayFull(x.date)}</b><span>Vendas dos restaurantes <b>${brl(x.revenue_cents)}</b></span><span>${num(x.orders)} venda(s) em ${num(x.tenants)} restaurante(s)</span>` }));
      const flags = [...Object.entries(QUEUES).map(([k, label]) => [label, health.queues[k]]), ...Object.entries(LAST24).map(([k, label]) => [`${label} (24 h)`, health.last_24h[k]])].filter(([, n]) => n > 0);
      const pay = d.payments, from = d.period.from, to = d.period.to;
      const pm = d.by_method;

      return h`
        <div class="kpis">
          ${kpi('Restaurantes ativos', num(active), `de ${num(total)} cadastrado(s)`)}
          ${kpi('Venderam no período', num(tn.with_sales), delta(tn.with_sales, tn.with_sales_previous, cmp))}
          ${kpi('Vendas dos restaurantes', brl(t.revenue_cents), delta(t.revenue_cents, p.revenue_cents, cmp))}
          ${kpi('Pedidos pagos', num(t.sales), delta(t.sales, p.sales, cmp))}
          ${kpi('Ticket médio', t.average_ticket_cents == null ? '–' : brl(t.average_ticket_cents), `${num(t.cancelled_after_payment)} cancelado(s) depois de pagos · ${brl(t.refunded_cents)} reembolsados`)}
          ${kpi('Restaurantes novos', num(tn.new), 'cadastrados no período')}
        </div>
        <section class="panel"><h2>Saúde do sistema</h2>
          ${flags.length ? h`<div class="alert warn">${icon('alert')}<span class="grow">${flags.length} item(ns) pedem atenção:</span><a class="btn sm" href="#/plataforma">Ver detalhes</a></div>
            <ul class="flags">${flags.map(([label, n]) => h`<li><span>${label}</span><span class="badge bad">${num(n)}</span></li>`)}</ul>`
            : h`<div class="alert ok">${icon('check')}<span class="grow"><b>Tudo em ordem.</b> Nenhuma fila parada e nenhum erro nas últimas 24 horas.</span><a class="btn sm" href="#/plataforma">Ver detalhes</a></div>`}
          <p class="hint">${num(health.last_24h.orders_created)} pedido(s) criado(s) nas últimas 24 horas.</p></section>
        ${period > 1 ? h`<section class="panel"><h2>Vendas dos restaurantes por dia <small>${dayBr(from)} a ${dayBr(to)}</small></h2>
          ${columns('days', tips, days, { axis: money0, label: `Vendas dos restaurantes por dia de ${dayBr(from)} a ${dayBr(to)}: total ${brl(t.revenue_cents)} em ${num(t.sales)} venda(s).`, none: 'Nenhuma venda nesse período.' })}
          ${tableView('days', open, 'Ver em tabela', ['Dia', 'Restaurantes', 'Vendas', 'Valor'], d.by_day.map(x => [dayFull(x.date), num(x.tenants), num(x.orders), brl(x.revenue_cents)]))}
          <p class="hint">É o valor que os restaurantes venderam aos clientes deles, não a receita da MarmitaFlow.</p></section>` : ''}
        <div class="cols2">
          <section class="panel"><h2>Restaurantes que mais venderam</h2>
            ${d.top_tenants.length ? hbars(d.top_tenants.map(x => ({ label: x.name, v: Number(x.revenue_cents), text: `${brl(x.revenue_cents)} · ${num(x.orders)} pedido(s)` }))) : empty('Nenhuma venda nesse período.')}</section>
          <section class="panel"><h2>Planos e assinaturas</h2>
            ${d.plans.length ? hbars(d.plans.map(x => ({ label: x.name, v: x.tenants, text: `${num(x.tenants)} restaurante(s)` })), Math.max(total, 1)) : empty('Nenhum plano em uso.')}
            <div class="row">${Object.entries(d.subscriptions).map(([k, n]) => h`<span class="badge ${k === 'active' ? 'ok' : k === 'past_due' ? 'bad' : 'warn'}">${SUBS[k] ?? k}: ${num(n)}</span>`)}</div></section>
        </div>
        <div class="cols2">
          <section class="panel"><h2>Pagamentos <small>criados no período</small></h2>
            ${pay.created ? hbars([
              { label: 'Pedidos com pagamento a receber', v: pay.created, text: num(pay.created) },
              { label: 'Recebimentos registrados', v: pay.approved, text: `${num(pay.approved)} · ${pct(pay.approved, pay.created)}%` }], pay.created) : empty('Nenhum pagamento nesse período.')}</section>
          <section class="panel"><h2>Como os pedidos chegam</h2>
            ${t.sales ? h`<h3>Modalidade</h3>${hbars(share(d.by_modality, MOD, t.sales))}<h3>Canal</h3>${hbars(share(d.by_channel, CHANNEL, t.sales))}<h3>Pagamento</h3>${hbars(share(pm, PAY, Object.values(pm).reduce((s, n) => s + n, 0)))}` : empty('Nenhuma venda nesse período.')}</section>
        </div>
        <div class="cols2">
          ${funnel(t)}
          ${period > 7 ? weekdayPanel(d, tips, open, 'Vendas dos restaurantes') : ''}
        </div>
        ${deliveriesPanel(d.deliveries, { drivers: false })}
        <section class="panel"><h2>Todos os restaurantes <small>${num(d.tenants_list.length)} cadastrado(s)</small></h2>
          ${d.tenants_list.length ? h`<div class="table-wrap"><table class="table"><thead><tr><th>Restaurante</th><th>Situação</th><th>Plano</th><th class="r">Pedidos pagos</th><th class="r">Vendas</th><th>Cadastro</th></tr></thead>
            <tbody>${d.tenants_list.map(x => h`<tr><td><b>${x.name}</b></td>
              <td><span class="badge ${x.status === 'active' ? 'ok' : 'warn'}">${TENANT_ST[x.status] ?? x.status}</span></td>
              <td>${x.plan ?? '–'}${x.subscription ? h` <span class="badge ${x.subscription === 'active' ? 'ok' : x.subscription === 'past_due' ? 'bad' : 'warn'}">${SUBS[x.subscription] ?? x.subscription}</span>` : ''}</td>
              <td class="n r">${num(x.orders)}</td><td class="n r">${brl(x.revenue_cents)}</td><td>${dayBr(x.since)}</td></tr>`)}</tbody></table></div>` : empty('Nenhum restaurante cadastrado.')}
          <p class="hint">Vendas e pedidos são os do período escolhido.</p></section>
        <p class="hint">A administração vê só totais: nenhum dado pessoal de cliente aparece aqui.</p>`;
    }

    function paint() {
      if (!data || !alive) return;
      for (const k of Object.keys(tips)) delete tips[k];
      setHtml(body(), data.tab === 'rest' ? restaurant(data) : platform(data));
      const r = data.d.period;
      el.querySelector('#range').textContent = r.days === 1 ? `Hoje, ${dayBr(r.to)}` : `${dayBr(r.from)} a ${dayBr(r.to)}`;
      shell.setSub(data.tab === 'rest' ? (ctx.tenant?.name ?? '') : 'Todos os restaurantes');
    }

    async function refresh() {
      const next = await fetchData();
      if (!alive) return;
      const key = JSON.stringify(next);
      if (key === last) return;
      last = key; data = next; paint();
    }
    await refresh();

    // ── interação: dica ao passar o mouse (ou tocar) numa coluna, e lembrar quais tabelas estão abertas ──
    const hideTips = () => el.querySelectorAll('.vc-tip').forEach(t => { t.hidden = true; });
    el.addEventListener('pointerover', e => {
      const col = e.target.closest?.('.vc-col'), wrap = col?.closest('.vc-wrap');
      if (!col || !wrap) { hideTips(); return; }
      const tip = wrap.querySelector('.vc-tip'), content = tips[wrap.dataset.chart]?.[Number(col.dataset.i)];
      if (!tip || !content) return;
      setHtml(tip, content); tip.hidden = false;
      // a dica fica ao lado da coluna (para o lado com mais espaço), sem cobrir a barra
      const w = wrap.getBoundingClientRect(), c = col.getBoundingClientRect(), cx = c.left - w.left + c.width / 2, right = cx < w.width / 2;
      tip.style.left = `${right ? cx + Math.min(c.width / 2, 19) + 8 : cx - Math.min(c.width / 2, 19) - 8}px`;
      tip.style.transform = right ? 'none' : 'translateX(-100%)';
    });
    el.addEventListener('pointerleave', hideTips);
    el.addEventListener('toggle', e => { const k = e.target.dataset?.key; if (k) { if (e.target.open) open.add(k); else open.delete(k); } }, true);

    async function reload() { last = ''; await refresh(); }
    wire(el, {
      period: async id => {
        period = Number(id);
        el.querySelectorAll('[data-act="period"]').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.id === id)));
        await reload();
      },
      tab: async id => {
        tab = lastTab = id;
        el.querySelectorAll('[data-act="tab"]').forEach(b => b.setAttribute('aria-selected', String(b.dataset.id === id)));
        setHtml(body(), h`<div class="skel"></div><div class="skel"></div>`);
        await reload();
      },
    });
    return { refresh, destroy() { alive = false; } };
  },
};
