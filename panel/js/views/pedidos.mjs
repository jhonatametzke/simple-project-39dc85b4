// Pedidos: quadro de comandas por etapa + lista dos finalizados do dia.
import { h, raw, setHtml, brl, hhmm, until, MOD, CHANNEL, orderLabel, stClass, icon, empty, wire, toast, isoDay, dayBr, dayOnly, debounce } from '../ui.mjs';
import { openOrder, newOrderDialog } from './_order.mjs';

const COLS = [
  ['pending_confirmation', 'Aguardando confirmação', 'novo'], ['confirmed', 'Confirmados', 'novo'],
  ['preparing', 'Em preparo', 'preparo'], ['ready', 'Prontos', 'pronto'], ['out_for_delivery', 'Em rota', 'rota'],
];
const QUICK = {
  paid: ['confirmed', 'Confirmar', 'orders.confirm'], confirmed: ['preparing', 'Preparar', 'kitchen.update'], preparing: ['ready', 'Pronto', 'kitchen.update'],
};

export default {
  id: 'pedidos', title: 'Pedidos', icon: 'receipt',
  when: c => c.tenant && c.can('orders.read'),
  async mount(el, ctx, shell) {
    let day = isoDay(), q = '', mod = '', alive = true, late = new Set();
    setHtml(el, h`<div class="toolbar">
        <div class="search"><svg class="ic"><use href="#i-search"/></svg><input id="q" placeholder="Buscar por número, cliente ou telefone" aria-label="Buscar pedido"></div>
        <div class="chips" id="mods"><button class="chip" aria-pressed="true" data-mod="">Todos</button>${Object.entries(MOD).map(([k, v]) => h`<button class="chip" aria-pressed="false" data-mod="${k}">${v}</button>`)}</div>
      </div>
      <div id="alerts" class="alertbar"></div>
      <div class="board" id="board"><div class="skel"></div></div>
      <div class="head"><h2>Finalizados</h2>
        <div class="datenav"><button class="btn icon sm" data-act="prev" aria-label="Dia anterior">${icon('left')}</button><label class="datepick btn sm"><span id="daylbl"></span><input type="date" id="day" aria-label="Escolher dia"></label><button class="btn icon sm" data-act="next" aria-label="Próximo dia">${icon('right')}</button></div></div>
      <div id="done"></div>`);

    const match = o => {
      if (mod && o.modality !== mod) return false;
      if (!q) return true;
      const t = q.toLowerCase(); const c = o.customer_snapshot ?? {};
      return String(o.display_number) === t.replace('#', '') || (c.name ?? '').toLowerCase().includes(t) || String(c.phone ?? '').includes(t.replace(/\D/g, '') || '\u0000');
    };

    const ticket = (o, items) => {
      const c = o.customer_snapshot ?? {}; const lines = items.filter(i => i.order_id === o.id);
      const quick = QUICK[o.status]; const canQuick = quick && ctx.can(quick[2]) && !ctx.readOnly;
      const needDriver = o.status === 'ready' && o.modality === 'delivery' && ctx.can('deliveries.assign');
      const doneBtn = o.status === 'ready' && o.modality !== 'delivery' && ctx.can('orders.update');
      return h`<article class="ticket ${late.has(o.id) ? 'late' : ''}" data-st="${stClass(o.status)}" data-act="open" data-id="${o.id}" tabindex="0" role="button" aria-label="Pedido ${o.display_number}, ${c.name ?? ''}">
        <div class="tk-h"><span class="tk-num">#${o.display_number}</span><span class="tk-hora">${hhmm(o.created_at)}</span><span class="badge">${MOD[o.modality]}</span>${late.has(o.id) ? h`<span class="late-tag">atrasado</span>` : ''}</div>
        <div class="tk-cli">${c.name ?? 'Cliente'}</div>
        <ul class="tk-items">${lines.slice(0, 3).map(i => h`<li class="line"><span class="q">${i.quantity}×</span><span class="nm">${i.name_snapshot}</span></li>`)}</ul>
        ${lines.length > 3 ? h`<div class="more">+ ${lines.length - 3} item(ns)</div>` : ''}
        <div class="dash"></div>
        <div class="tk-f"><span class="pay-line">${CHANNEL[o.channel] ?? ''}${o.promised_at && !['pending_confirmation'].includes(o.status) ? ` · ${until(o.promised_at)}` : ''}</span><span class="total">${brl(o.total_cents)}</span></div>
        ${canQuick ? h`<button class="btn sm primary tk-act" data-act="quick" data-id="${o.id}" data-to="${quick[0]}">${quick[1]}${icon('arrow')}</button>` : ''}
        ${needDriver ? h`<button class="btn sm primary tk-act" data-act="open" data-id="${o.id}">Escolher entregador${icon('arrow')}</button>` : ''}
        ${doneBtn ? h`<button class="btn sm primary tk-act" data-act="quick" data-id="${o.id}" data-to="completed">${o.modality === 'dine_in' ? 'Servido' : 'Retirado'}${icon('arrow')}</button>` : ''}
      </article>`;
    };

    async function load() {
      const active = COLS.map(c => c[0]);
      const [orders, alerts] = await Promise.all([
        ctx.select('orders', { where: { status: ['in', active] }, order: [['created_at']] }),
        ctx.rpcBranch('order_alerts'),
      ]);
      late = new Set(alerts.filter(a => a.type === 'late').map(a => a.order_id));
      const items = orders.length ? await ctx.select('order_items', { where: { order_id: ['in', orders.map(o => o.id)] } }) : [];
      const finished = await ctx.select('orders', { where: { status: ['in', ['completed', 'cancelled']], local_date: day }, order: [['created_at', 'desc']] });
      return { orders: orders.filter(o => !ctx.branchId || o.branch_id === ctx.branchId), items, alerts, finished: finished.filter(o => !ctx.branchId || o.branch_id === ctx.branchId) };
    }

    function paint(d) {
      if (!alive) return;
      const mine = d.orders.filter(match);
      const keepLeft = el.querySelector('#board')?.scrollLeft ?? 0;
      setHtml(el.querySelector('#board'), COLS.map(([st, name, kind]) => {
        const list = mine.filter(o => o.status === st);
        return h`<section class="col" data-st="${kind}" aria-label="${name}"><div class="col-h"><i></i><h2>${name}</h2><span>${list.length}</span></div>
          ${list.length ? list.map(o => ticket(o, d.items)) : h`<div class="col-empty">Nenhum pedido</div>`}</section>`;
      }));
      el.querySelector('#board').scrollLeft = keepLeft;
      setHtml(el.querySelector('#alerts'), d.alerts.filter(a => a.type === 'accept_overdue').map(a => h`<div class="alert">${icon('clock')}<span class="grow">Pedido #${a.display_number} está esperando confirmação há mais tempo que o combinado.</span><button class="btn sm" data-act="open" data-id="${a.order_id}">Abrir</button></div>`));
      el.querySelector('#daylbl').textContent = day === isoDay() ? 'Hoje' : dayBr(day);
      el.querySelector('#day').value = day;
      const fin = d.finished.filter(match);
      setHtml(el.querySelector('#done'), fin.length ? h`<div class="table-wrap"><table class="table"><thead><tr><th>Pedido</th><th>Cliente</th><th class="hide-sm">Como</th><th>Situação</th><th class="r">Total</th></tr></thead><tbody>
        ${fin.map(o => h`<tr data-act="open" data-id="${o.id}"><td class="n">#${o.display_number} <span class="mono-sm">${hhmm(o.created_at)}</span></td><td>${o.customer_snapshot?.name ?? '–'}</td><td class="hide-sm">${MOD[o.modality]}</td>
          <td><span class="badge st" data-st="${stClass(o.status)}">${orderLabel(o.status, o.modality)}</span></td><td class="r n">${brl(o.total_cents)}</td></tr>`)}</tbody></table></div>` : empty(day === isoDay() ? 'Nenhum pedido finalizado hoje ainda.' : 'Nenhum pedido finalizado nesse dia.'));
      shell.setSub(`${d.orders.length} em andamento · ${d.finished.length} finalizado(s) ${day === isoDay() ? 'hoje' : 'em ' + dayBr(day)}`);
    }

    let last;
    const refresh = async () => { last = await load(); paint(last); };
    await refresh();

    if (ctx.can('orders.create') && !ctx.readOnly) shell.setActions(h`<button class="btn accent novo" data-act="new">${icon('plus')}Novo pedido</button>`, { new: () => newOrderDialog(ctx, { onCreated: refresh }) });

    wire(el, {
      open: id => openOrder(ctx, id, { onChange: refresh }),
      quick: async (id, btn) => { await ctx.rpc('transition_order', { order: id, to: btn.dataset.to }); toast('Pedido atualizado.'); await refresh(); },
      prev: async () => { const d = new Date(`${day}T12:00:00`); d.setDate(d.getDate() - 1); day = isoDay(d); await refresh(); },
      next: async () => { const d = new Date(`${day}T12:00:00`); d.setDate(d.getDate() + 1); if (isoDay(d) <= isoDay()) { day = isoDay(d); await refresh(); } },
    });
    el.addEventListener('keydown', e => { if ((e.key === 'Enter' || e.key === ' ') && e.target.matches('.ticket')) { e.preventDefault(); e.target.click(); } });
    el.querySelector('#q').addEventListener('input', debounce(e => { q = e.target.value.trim(); if (last) paint(last); }, 150));
    el.querySelector('#day').addEventListener('change', async e => { if (e.target.value) { day = e.target.value; await refresh(); } });
    el.querySelector('#mods').addEventListener('click', e => {
      const b = e.target.closest('[data-mod]'); if (!b) return; mod = b.dataset.mod;
      el.querySelectorAll('#mods .chip').forEach(x => x.setAttribute('aria-pressed', String(x === b))); if (last) paint(last);
    });
    return { refresh, destroy() { alive = false; } };
  },
};
