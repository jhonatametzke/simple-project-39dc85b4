// Cozinha: fila de preparo em telas grandes, com o que fazer agora e o que está atrasado.
import { h, setHtml, hhmm, until, MOD, icon, empty, wire, toast, isoDay, num } from '../ui.mjs';
import { openOrder } from './_order.mjs';

const COLS = [['confirmed', 'Para preparar', 'novo'], ['preparing', 'Em preparo', 'preparo'], ['ready', 'Prontos', 'pronto']];
const NEXT = { confirmed: ['preparing', 'Começar'], preparing: ['ready', 'Pronto'] };

export default {
  id: 'cozinha', title: 'Cozinha', icon: 'pot',
  when: c => c.tenant && c.can('kitchen.read'),
  async mount(el, ctx, shell) {
    let alive = true;
    setHtml(el, h`<div class="kpis" id="kpis"></div><div class="board" id="board"><div class="skel"></div></div>`);
    const canUpdate = () => ctx.can('kitchen.update') && !ctx.readOnly;

    const card = q => {
      const next = NEXT[q.status];
      return h`<article class="ticket ${q.late ? 'late' : ''}" data-st="${q.status === 'ready' ? 'pronto' : q.status === 'preparing' ? 'preparo' : 'novo'}" ${ctx.can('orders.read') ? h`data-act="open" data-id="${q.order_id}"` : ''}>
        <div class="tk-h"><span class="tk-num">#${q.display_number}</span><span class="badge">${MOD[q.modality]}</span>${q.late ? h`<span class="late-tag">atrasado</span>` : ''}${q.delay_flagged ? h`<span class="badge warn">avisado</span>` : ''}</div>
        <div class="tk-cli">${q.customer_name ?? 'Cliente'}</div>
        <ul class="tk-items">${q.items.map(i => h`<li><div class="line"><span class="q">${i.quantity}×</span><span class="nm">${i.name}</span></div>
          ${i.options.map(o => h`<div class="more">${o.group}: ${o.name}</div>`)}${i.notes ? h`<div class="obs">${i.notes}</div>` : ''}</li>`)}</ul>
        ${q.notes ? h`<div class="obs">${q.notes}</div>` : ''}
        <div class="tk-f"><span class="pay-line">${q.promised_at ? `Prometido ${hhmm(q.promised_at)} (${until(q.promised_at)})` : ''}</span></div>
        ${next && canUpdate() ? h`<button class="btn primary tk-act" data-act="move" data-id="${q.order_id}" data-to="${next[0]}">${next[1]}${icon('arrow')}</button>` : ''}
        ${q.status === 'preparing' && canUpdate() && !q.delay_flagged ? h`<button class="btn sm tk-act" data-act="delay" data-id="${q.order_id}">${icon('clock')}Vai atrasar</button>` : ''}
      </article>`;
    };

    async function refresh() {
      const day = isoDay();
      const [queue, stats] = await Promise.all([ctx.rpcBranch('kitchen_queue'), ctx.rpcBranch('kitchen_prep_stats', { from: day, to: day }).catch(() => null)]);
      if (!alive) return;
      const keep = el.querySelector('#board')?.scrollLeft ?? 0;
      setHtml(el.querySelector('#board'), COLS.map(([st, name, kind]) => {
        const list = queue.filter(x => x.status === st);
        return h`<section class="col" data-st="${kind}"><div class="col-h"><i></i><h2>${name}</h2><span>${list.length}</span></div>
          ${list.length ? list.map(card) : h`<div class="col-empty">${st === 'confirmed' ? 'Nada esperando.' : 'Nenhum pedido.'}</div>`}</section>`;
      }));
      el.querySelector('#board').scrollLeft = keep;
      setHtml(el.querySelector('#kpis'), h`<div class="kpi"><small>Na fila</small><b>${queue.filter(x => x.status !== 'ready').length}</b><span>para preparar ou em preparo</span></div>
        <div class="kpi ${queue.some(x => x.late) ? 'dash-kpi-warn' : ''}"><small>Atrasados</small><b>${queue.filter(x => x.late).length}</b><span>passaram do prometido</span></div>
        ${stats ? h`<div class="kpi"><small>Preparados hoje</small><b>${num(stats.orders)}</b><span>pedidos</span></div>
        <div class="kpi"><small>Tempo médio de preparo</small><b>${num(stats.avg_minutes)} min</b><span>90% até ${num(stats.p90_minutes)} min</span></div>` : ''}`);
      shell.setSub(queue.length ? `${queue.length} pedido(s) na cozinha` : 'Cozinha livre');
    }
    await refresh();
    wire(el, {
      open: id => openOrder(ctx, id, { onChange: refresh }),
      move: async (id, b) => { await ctx.rpc('transition_order', { order: id, to: b.dataset.to }); await refresh(); },
      delay: async id => { await ctx.rpc('flag_order_delay', { order: id, note: 'Avisado pela cozinha' }); toast('Atendimento avisado do atraso.'); await refresh(); },
    });
    return { refresh, destroy() { alive = false; } };
  },
};
