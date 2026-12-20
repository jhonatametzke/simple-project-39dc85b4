// Entregas: fila de entregadores, problemas, e (para o entregador) as corridas dele. Também cadastro de entregadores e regiões.
import { h, raw, setHtml, brl, hhmm, until, phoneFmt, DELIVERY_STATUS, PROBLEM, icon, empty, wire, toast, openDialog, field, options, cents, reais, badge, ago } from '../ui.mjs';
import { addressLine, assignDriverDialog, problemDialog, resolveProblemDialog, openOrder } from './_order.mjs';

export default {
  id: 'entregas', title: 'Entregas', icon: 'truck',
  when: c => c.tenant && c.canAny('deliveries.read', 'deliveries.operate'),
  async mount(el, ctx, shell) {
    let alive = true, tab = 'fila';
    const manage = () => ctx.can('deliveries.read');
    const onlyMine = !manage();
    setHtml(el, h`${onlyMine ? '' : h`<div class="tabs" role="tablist"><button role="tab" data-tab="fila" aria-selected="true">Em andamento</button><button role="tab" data-tab="drivers" aria-selected="false">Entregadores</button><button role="tab" data-tab="zones" aria-selected="false">Regiões e taxas</button></div>`}<div id="body"><div class="skel"></div></div>`);
    const body = () => el.querySelector('#body');

    // ── visão do entregador: só as corridas dele ──
    async function paintMine() {
      const list = await ctx.rpc('my_deliveries');
      setHtml(body(), list.length ? h`<div class="cards">${list.map(d => h`<article class="panel"><div class="head"><span class="tk-num">#${d.order_number}</span><b class="grow">${d.customer_name}</b><span class="badge st" data-st="${d.status === 'out_for_delivery' ? 'rota' : 'pronto'}">${DELIVERY_STATUS[d.status] ?? d.status}</span></div>
        <div class="addr">${addressLine(d.address)}${d.address?.reference ? h`<small>${d.address.reference}</small>` : ''}</div>
        <ul class="tk-items">${d.items.map(i => h`<li class="line"><span class="q">${i.quantity}×</span><span class="nm">${i.name}</span></li>`)}</ul>
        ${d.notes ? h`<div class="obs">${d.notes}</div>` : ''}
        ${d.problem ? h`<div class="alert">${icon('alert')}<span class="grow">Problema registrado: ${PROBLEM[d.problem.type] ?? d.problem.type}</span></div>` : ''}
        <div class="row">${d.customer_phone ? h`<a class="btn sm" href="tel:${d.customer_phone}">${icon('phone')}Ligar</a>` : ''}
          ${d.status === 'driver_assigned' ? h`<button class="btn primary grow" data-act="depart" data-id="${d.delivery_id}">Saí para entregar</button>` : ''}
          ${d.status === 'out_for_delivery' ? h`<button class="btn primary grow" data-act="complete" data-id="${d.delivery_id}">Entreguei</button><button class="btn" data-act="problem" data-id="${d.delivery_id}">Problema</button>` : ''}</div></article>`)}</div>` : empty('Nenhuma entrega para você agora.'));
      shell.setSub(`${list.length} entrega(s) com você`);
    }

    // ── visão da operação ──
    async function paintQueue() {
      const [dels, drivers] = await Promise.all([
        ctx.select('deliveries', { where: { status: ['in', ['awaiting_driver', 'driver_assigned', 'out_for_delivery', 'problem']] }, order: [['created_at']] }),
        ctx.select('delivery_drivers'),
      ]);
      const orders = dels.length ? await ctx.select('orders', { columns: 'id,display_number,customer_snapshot,total_cents,promised_at,status', where: { id: ['in', dels.map(d => d.order_id)] } }) : [];
      const incidents = dels.some(d => d.status === 'problem') ? await ctx.select('delivery_incidents', { where: { delivery_id: ['in', dels.filter(d => d.status === 'problem').map(d => d.id)], resolved_at: null } }) : [];
      const ord = id => orders.find(o => o.id === id) ?? {}; const drv = id => drivers.find(x => x.id === id);
      const inBranch = d => !ctx.branchId || d.branch_id === ctx.branchId;
      const list = dels.filter(inBranch);
      const card = d => {
        const o = ord(d.order_id); const inc = incidents.find(i => i.delivery_id === d.id);
        return h`<article class="panel" data-st="${d.status === 'out_for_delivery' ? 'rota' : d.status === 'problem' ? 'cancelado' : 'pronto'}">
          <div class="head"><span class="tk-num">#${o.display_number}</span><b class="grow">${o.customer_snapshot?.name ?? 'Cliente'}</b><span class="badge st">${DELIVERY_STATUS[d.status]}</span></div>
          <div class="addr">${addressLine(d.address_snapshot)}<small>${o.promised_at ? `Prometido ${hhmm(o.promised_at)} (${until(o.promised_at)})` : ''}${drv(d.driver_id) ? ` · ${drv(d.driver_id).name}` : ''}</small></div>
          ${inc ? h`<div class="alert">${icon('alert')}<span class="grow"><b>${PROBLEM[inc.type] ?? inc.type}.</b> ${inc.description}</span></div>` : ''}
          <div class="row">
            <button class="btn sm" data-act="open" data-id="${d.order_id}">Ver pedido</button>
            ${d.status === 'awaiting_driver' && ctx.can('deliveries.assign') ? h`<button class="btn sm primary" data-act="assign" data-id="${d.id}">Escolher entregador</button>` : ''}
            ${d.status === 'driver_assigned' && ctx.can('deliveries.operate') ? h`<button class="btn sm primary" data-act="depart" data-id="${d.id}">Saiu para entrega</button>` : ''}
            ${d.status === 'driver_assigned' && ctx.can('deliveries.assign') ? h`<button class="btn sm" data-act="unassign" data-id="${d.id}">Trocar entregador</button>` : ''}
            ${d.status === 'out_for_delivery' && ctx.can('deliveries.operate') ? h`<button class="btn sm primary" data-act="complete" data-id="${d.id}">Entregue</button><button class="btn sm" data-act="problem" data-id="${d.id}">Problema</button>` : ''}
            ${d.status === 'problem' && ctx.can('deliveries.assign') ? h`<button class="btn sm primary" data-act="resolve" data-id="${d.id}">Resolver</button>` : ''}</div></article>`;
      };
      const group = (title, st) => { const l = list.filter(d => st.includes(d.status)); return l.length ? h`<div class="grp-h"><h2>${title}</h2><span>${l.length}</span></div><div class="cards">${l.map(card)}</div>` : ''; };
      setHtml(body(), list.length ? h`${group('Com problema', ['problem'])}${group('Aguardando entregador', ['awaiting_driver'])}${group('Entregador a caminho da retirada', ['driver_assigned'])}${group('Em rota', ['out_for_delivery'])}` : empty('Nenhuma entrega em andamento. Elas aparecem aqui quando o pedido fica pronto.'));
      shell.setSub(`${list.length} entrega(s) em andamento`);
    }

    async function paintDrivers() {
      const drivers = await ctx.select('delivery_drivers', { order: [['name']] });
      setHtml(body(), h`<div class="head"><h2>Entregadores</h2><span class="grow"></span>${ctx.can('deliveries.configure') ? h`<button class="btn primary" data-act="new-driver">${icon('plus')}Novo entregador</button>` : ''}</div>
        ${drivers.length ? h`<div class="table-wrap"><table class="table"><thead><tr><th>Nome</th><th>Telefone</th><th class="hide-sm">Acesso ao app</th><th>Situação</th><th></th></tr></thead><tbody>
        ${drivers.map(x => h`<tr><td><b>${x.name}</b>${x.notes ? h`<br><small class="muted">${x.notes}</small>` : ''}</td><td class="n">${phoneFmt(x.phone)}</td><td class="hide-sm">${x.user_id ? 'Sim' : 'Não'}</td><td>${x.is_active ? badge('Ativo', 'ok') : badge('Inativo')}</td>
          <td class="r">${ctx.can('deliveries.configure') ? h`<button class="btn sm" data-act="edit-driver" data-id="${x.id}">Editar</button>` : ''}</td></tr>`)}</tbody></table></div>` : empty('Nenhum entregador cadastrado.')}`);
      shell.setSub(`${drivers.filter(x => x.is_active).length} entregador(es) ativo(s)`);
      el.__drivers = drivers;
    }

    async function paintZones() {
      const [zones, fees] = await Promise.all([ctx.select('delivery_zones', { order: [['name']] }), ctx.select('delivery_fees', { order: [['valid_from', 'desc']] })]);
      const feeOf = z => fees.find(f => f.zone_id === z.id && (!f.valid_to || new Date(f.valid_to) > new Date()));
      setHtml(body(), h`<div class="head"><h2>Regiões e taxas de entrega</h2><span class="grow"></span>${ctx.can('deliveries.configure') ? h`<button class="btn primary" data-act="new-zone">${icon('plus')}Nova região</button>` : ''}</div>
        ${zones.length ? h`<div class="table-wrap"><table class="table"><thead><tr><th>Região</th><th>Bairros</th><th class="r">Taxa</th><th class="r hide-sm">Grátis a partir de</th><th></th></tr></thead><tbody>
        ${zones.map(z => { const f = feeOf(z); return h`<tr><td><b>${z.name}</b> ${z.is_active ? '' : badge('Desligada')}</td><td>${z.districts.join(', ')}</td><td class="r n">${f ? brl(f.fee_cents) : '–'}</td><td class="r n hide-sm">${f?.free_above_cents ? brl(f.free_above_cents) : '–'}</td>
          <td class="r">${ctx.can('deliveries.configure') ? h`<button class="btn sm" data-act="edit-zone" data-id="${z.id}">Editar</button>` : ''}</td></tr>`; })}</tbody></table></div>` : empty('Nenhuma região cadastrada. Sem regiões, a loja não entrega.')}`);
      shell.setSub(`${zones.filter(z => z.is_active).length} região(ões) ativa(s)`);
      el.__zones = zones; el.__fees = fees;
    }

    const paint = () => alive ? (onlyMine ? paintMine() : tab === 'fila' ? paintQueue() : tab === 'drivers' ? paintDrivers() : paintZones()) : null;

    const driverDialog = d => openDialog({
      title: d ? 'Editar entregador' : 'Novo entregador', size: 'sm',
      body: h`${field('Nome', h`<input name="name" value="${d?.name ?? ''}" maxlength="80">`)}${field('Telefone', h`<input name="phone" inputmode="tel" value="${d?.phone ?? ''}" placeholder="(41) 99999-0000">`)}
        ${field('Observações', h`<input name="notes" value="${d?.notes ?? ''}" maxlength="120">`)}${d ? h`<label class="check"><input type="checkbox" name="active" ${d.is_active ? raw('checked') : ''}> Ativo</label>` : ''}`,
      onSubmit: async f => {
        const row = { name: f.name.trim(), phone: f.phone.trim() || null, notes: f.notes.trim() || null };
        if (d) await ctx.update('delivery_drivers', { ...row, is_active: f.active }, { id: d.id }); else await ctx.insert('delivery_drivers', row);
        toast('Entregador salvo.'); return true;
      },
    });
    const zoneDialog = z => {
      const f0 = z ? el.__fees.find(f => f.zone_id === z.id && (!f.valid_to || new Date(f.valid_to) > new Date())) : null;
      return openDialog({
        title: z ? 'Editar região' : 'Nova região', size: 'sm',
        body: h`${field('Nome da região', h`<input name="name" value="${z?.name ?? ''}" maxlength="60">`)}${field('Bairros atendidos', h`<textarea name="districts" rows="3" placeholder="Um por linha ou separados por vírgula">${(z?.districts ?? []).join('\n')}</textarea>`)}
          <div class="grid2">${field('Taxa de entrega (R$)', h`<input name="fee" inputmode="decimal" value="${f0 ? reais(f0.fee_cents) : ''}" placeholder="0,00">`)}${field('Grátis a partir de (R$)', h`<input name="free" inputmode="decimal" value="${f0?.free_above_cents ? reais(f0.free_above_cents) : ''}" placeholder="Opcional">`)}</div>
          ${z ? h`<label class="check"><input type="checkbox" name="active" ${z.is_active ? raw('checked') : ''}> Região ligada</label>` : ''}`,
        onSubmit: async f => {
          const districts = f.districts.split(/[\n,;]+/).map(s => s.trim()).filter(Boolean);
          const branch = ctx.writeBranchId;
          let id = z?.id;
          if (z) await ctx.update('delivery_zones', { name: f.name.trim(), districts, is_active: f.active }, { id });
          else id = (await ctx.insert('delivery_zones', { branch_id: branch, name: f.name.trim(), districts })).id;
          await ctx.rpc('set_delivery_fee', { zone: id, fee_cents: cents(f.fee || '0'), min_order_cents: 0, free_above_cents: f.free?.trim() ? cents(f.free) : null });
          toast('Região salva.'); return true;
        },
      });
    };

    await paint();
    el.querySelector('.tabs')?.addEventListener('click', async e => {
      const b = e.target.closest('[data-tab]'); if (!b) return; tab = b.dataset.tab;
      el.querySelectorAll('.tabs button').forEach(x => x.setAttribute('aria-selected', String(x === b))); await paint();
    });
    wire(el, {
      open: id => openOrder(ctx, id, { onChange: paint }),
      assign: async id => { if (await assignDriverDialog(ctx, id)) await paint(); },
      unassign: async id => { await ctx.rpc('unassign_driver', { delivery: id }); toast('Entregador removido; escolha outro.'); await paint(); },
      depart: async id => { await ctx.rpc('delivery_depart', { delivery: id }); toast('Entrega em rota.'); await paint(); },
      complete: async id => { await ctx.rpc('delivery_complete', { delivery: id }); toast('Entrega concluída.'); await paint(); },
      problem: async id => { if (await problemDialog(ctx, id)) await paint(); },
      resolve: async id => {
        const [d] = await ctx.select('deliveries', { where: { id } }); const [o] = await ctx.select('orders', { columns: 'display_number', where: { id: d.order_id } });
        if (await resolveProblemDialog(ctx, d, o)) await paint();
      },
      'new-driver': async () => { if (await driverDialog(null)) await paint(); },
      'edit-driver': async id => { if (await driverDialog(el.__drivers.find(x => x.id === id))) await paint(); },
      'new-zone': async () => { if (await zoneDialog(null)) await paint(); },
      'edit-zone': async id => { if (await zoneDialog(el.__zones.find(x => x.id === id))) await paint(); },
    });
    return { refresh: () => (onlyMine || tab === 'fila') ? paint() : null, destroy() { alive = false; } };
  },
};
