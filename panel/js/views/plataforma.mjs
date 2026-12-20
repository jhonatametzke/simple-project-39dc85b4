// Plataforma: visão da administração do MarmitaFlow. Vê saúde, restaurantes, planos e acessos de suporte, sem ver dados pessoais de clientes.
import { h, raw, setHtml, brl, num, dmy, dmyhm, ago, icon, empty, wire, toast, openDialog, confirmBox, field, options, badge, cents } from '../ui.mjs';

const TSTATUS = { onboarding: 'Em configuração', active: 'Ativo', suspended: 'Suspenso', archived: 'Arquivado' };
const SSTATUS = { trialing: 'Em teste', active: 'Em dia', past_due: 'Pagamento pendente', canceled: 'Cancelado' };

export default {
  id: 'plataforma', title: 'Plataforma', icon: 'shield',
  when: c => c.isPlatform(),
  async mount(el, ctx, shell) {
    let alive = true, tab = 'saude';
    setHtml(el, h`<div class="tabs" role="tablist"><button role="tab" data-tab="saude" aria-selected="true">Saúde</button><button role="tab" data-tab="tenants" aria-selected="false">Restaurantes</button><button role="tab" data-tab="planos" aria-selected="false">Planos</button><button role="tab" data-tab="suporte" aria-selected="false">Acessos de suporte</button></div><div id="body"><div class="skel"></div></div>`);
    const body = () => el.querySelector('#body');
    const db = ctx.db;

    async function paintSaude() {
      const r = await db.rpc('platform_health');
      const q = r.queues, l = r.last_24h;
      const warn = n => (n > 0 ? 'dash-kpi-warn' : '');
      setHtml(body(), h`<div class="kpis"><div class="kpi"><small>Restaurantes ativos</small><b>${r.tenants.active}</b></div><div class="kpi"><small>Assinaturas em dia</small><b>${r.subscriptions.active ?? 0}</b></div><div class="kpi"><small>Pedidos nas últimas 24 h</small><b>${l.orders_created}</b></div></div>
        <section class="panel"><h2>Filas que precisam de atenção</h2><div class="kpis">
          ${[['messages_stuck', 'Mensagens paradas'], ['unconfirmed_orders_overdue', 'Pedidos sem confirmação da loja'], ['delivery_incidents_open', 'Problemas de entrega abertos']].map(([k, l]) => h`<div class="kpi ${warn(q[k])}"><small>${l}</small><b>${q[k]}</b></div>`)}</div></section>
        <section class="panel"><h2>Últimas 24 horas</h2><div class="kpis">${[['errors', 'Erros']].map(([k, label]) => h`<div class="kpi ${warn(l[k])}"><small>${label}</small><b>${l[k]}</b></div>`)}</div>
        <p class="hint">Atualizado ${ago(r.generated_at)}. Tudo zerado é o esperado.</p></section>`);
      shell.setSub('Como está a plataforma agora');
    }

    async function paintTenants() {
      const [tenants, subs, plans] = await Promise.all([db.select('tenants', { order: [['created_at', 'desc']] }), db.select('subscriptions'), db.select('plans', { order: [['key']] })]);
      el.__tenants = tenants; el.__plans = plans; el.__subs = subs;
      setHtml(body(), h`<div class="table-wrap"><table class="table"><thead><tr><th>Restaurante</th><th>Situação</th><th>Plano</th><th class="hide-sm">Assinatura</th><th class="hide-sm">Criado em</th><th></th></tr></thead><tbody>
        ${tenants.map(t => { const s = subs.find(x => x.tenant_id === t.id); const p = plans.find(x => x.id === s?.plan_id); return h`<tr><td><b>${t.name}</b><br><small class="mono-sm">${t.slug}</small></td><td>${badge(TSTATUS[t.status] ?? t.status, t.status === 'active' ? 'ok' : t.status === 'suspended' ? 'bad' : 'warn')}</td><td>${p?.name ?? '–'}</td>
          <td class="hide-sm">${SSTATUS[s?.status] ?? s?.status ?? '–'}</td><td class="hide-sm">${dmy(t.created_at)}</td><td class="r"><div class="row end"><button class="btn sm" data-act="plan" data-id="${t.id}">Plano</button><button class="btn sm ${t.status === 'suspended' ? '' : 'danger'}" data-act="status" data-id="${t.id}">${t.status === 'suspended' ? 'Reativar' : 'Suspender'}</button></div></td></tr>`; })}</tbody></table></div>`);
      shell.setSub(`${tenants.length} restaurante(s)`);
    }

    async function paintPlanos() {
      const plans = await db.select('plans', { order: [['key']] }); el.__plans = plans;
      setHtml(body(), h`<div class="head"><h2>Planos</h2><span class="grow"></span><button class="btn primary" data-act="new-plan">${icon('plus')}Novo plano</button></div>
        <div class="cards">${plans.map(p => h`<article class="panel"><div class="head"><b>${p.name}</b> <span class="mono-sm">${p.key}</span><span class="grow"></span>${p.is_active ? badge('Ativo', 'ok') : badge('Desligado')}</div>
          <p class="muted">${p.description ?? ''}</p><p class="num"><b>${p.price_cents ? brl(p.price_cents) + ' / mês' : 'sem preço definido'}</b></p>
          <dl class="kv"><dt>Limites</dt><dd class="mono-sm">${Object.entries(p.limits ?? {}).map(([k, v]) => `${k}: ${v ?? '∞'}`).join(' · ') || '–'}</dd><dt>Recursos</dt><dd class="mono-sm">${Object.entries(p.features ?? {}).map(([k, v]) => `${k}: ${v}`).join(' · ') || '–'}</dd></dl>
          <div class="row"><button class="btn sm" data-act="edit-plan" data-id="${p.id}">${icon('edit')}Editar</button></div></article>`)}</div>`);
      shell.setSub(`${plans.length} plano(s)`);
    }

    async function paintSuporte() {
      const [grants, tenants] = await Promise.all([db.select('support_access_grants', { order: [['created_at', 'desc']], limit: 50 }), db.select('tenants')]);
      el.__tenants = tenants;
      const tn = id => tenants.find(t => t.id === id)?.name ?? '–';
      setHtml(body(), h`<div class="head"><h2>Acessos de suporte</h2><span class="grow"></span><button class="btn primary" data-act="grant">${icon('plus')}Registrar acesso</button></div>
        <div class="alert info">${icon('shield')}<span class="grow">A administração não vê dados de clientes por padrão. Para atender um chamado ela abre um acesso com motivo, ticket e prazo; tudo fica registrado no histórico do restaurante.</span></div>
        ${grants.length ? h`<div class="table-wrap"><table class="table"><thead><tr><th>Restaurante</th><th>Ticket</th><th>Motivo</th><th>Vale até</th><th></th></tr></thead><tbody>${grants.map(g => { const live = !g.revoked_at && new Date(g.expires_at) > new Date(); return h`<tr><td>${tn(g.tenant_id)}</td><td class="mono-sm">${g.ticket_ref}</td><td>${g.reason}</td><td class="n">${dmyhm(g.expires_at)} ${g.revoked_at ? badge('Revogado') : live ? badge('Aberto', 'warn') : badge('Vencido')}</td><td class="r">${live ? h`<button class="btn sm danger" data-act="revoke" data-id="${g.id}">Revogar</button>` : ''}</td></tr>`; })}</tbody></table></div>` : empty('Nenhum acesso de suporte aberto.')}`);
      shell.setSub('Acessos excepcionais aos dados de um restaurante');
    }
    const paint = () => alive ? ({ saude: paintSaude, tenants: paintTenants, planos: paintPlanos, suporte: paintSuporte }[tab])() : null;
    await paint();

    const statusDialog = t => openDialog({
      title: t.status === 'suspended' ? `Reativar ${t.name}` : `Suspender ${t.name}`, size: 'sm', submit: t.status === 'suspended' ? 'Reativar' : 'Suspender', danger: t.status !== 'suspended',
      body: h`<p class="muted">${t.status === 'suspended' ? 'O restaurante volta a receber pedidos.' : 'O restaurante deixa de receber pedidos novos e o painel dele fica só para consulta.'}</p>${field('Motivo (fica registrado)', h`<input name="reason" maxlength="200">`)}`,
      onSubmit: async f => { await db.rpc('admin_set_tenant_status', { tenant: t.id, status: t.status === 'suspended' ? 'active' : 'suspended', reason: f.reason.trim() }); toast('Situação atualizada.'); return true; },
    });
    const subDialog = t => {
      const s = el.__subs.find(x => x.tenant_id === t.id); const p = el.__plans.find(x => x.id === s?.plan_id);
      return openDialog({
        title: `Plano de ${t.name}`, size: 'sm',
        body: h`${field('Plano', h`<select name="plan">${options(el.__plans.map(x => [x.key, x.name]), p?.key)}</select>`)}${field('Assinatura', h`<select name="status">${options(Object.entries(SSTATUS), s?.status)}</select>`)}`,
        onSubmit: async f => { await db.rpc('admin_set_subscription', { tenant: t.id, status: f.status, plan_key: f.plan }); toast('Plano atualizado.'); return true; },
      });
    };
    const planDialog = p => openDialog({
      title: p ? `Editar plano ${p.name}` : 'Novo plano', size: 'sm',
      body: h`<div class="grid2">${field('Chave', h`<input name="key" value="${p?.key ?? ''}" ${p ? raw('readonly') : ''} maxlength="30">`)}${field('Nome', h`<input name="name" value="${p?.name ?? ''}" maxlength="60">`)}</div>
        ${field('Descrição', h`<input name="description" value="${p?.description ?? ''}" maxlength="200">`)}${field('Preço por mês (R$)', h`<input name="price" inputmode="decimal" value="${p?.price_cents ? (Number(p.price_cents) / 100).toFixed(2).replace('.', ',') : ''}">`)}
        ${field('Limites (JSON)', h`<textarea name="limits" rows="3" class="mono">${JSON.stringify(p?.limits ?? { max_users: 5, max_branches: 1, max_products: 100, max_orders_month: null }, null, 1)}</textarea>`, 'Use null para sem limite.')}
        ${field('Recursos (JSON)', h`<textarea name="features" rows="3" class="mono">${JSON.stringify(p?.features ?? { stock: false, coupons: false, reports: 'basic' }, null, 1)}</textarea>`)}
        <label class="check"><input type="checkbox" name="active" ${!p || p.is_active ? raw('checked') : ''}> Plano disponível</label>`,
      onSubmit: async f => {
        let limits, features; try { limits = JSON.parse(f.limits); features = JSON.parse(f.features); } catch { throw Object.assign(new Error('invalid_plan_json'), { code: 'invalid_data' }); }
        await db.rpc('admin_set_plan', { key: f.key.trim(), name: f.name.trim(), limits, features, price_cents: f.price?.trim() ? cents(f.price) : null, active: f.active, description: f.description.trim() || null });
        toast('Plano salvo.'); return true;
      },
    });
    const grantDialog = () => openDialog({
      title: 'Registrar acesso de suporte', size: 'sm', submit: 'Abrir acesso',
      body: h`${field('Restaurante', h`<select name="tenant">${options(el.__tenants.map(t => [t.id, t.name]))}</select>`)}${field('Ticket', h`<input name="ticket" maxlength="60" placeholder="Ex.: SUP-1042">`)}${field('Motivo', h`<input name="reason" maxlength="200">`)}${field('Duração (horas)', h`<input name="hours" type="number" min="1" max="72" value="2">`)}`,
      onSubmit: async f => { await db.rpc('admin_open_support_grant', { tenant: f.tenant, ticket_ref: f.ticket.trim(), reason: f.reason.trim(), hours: Number(f.hours) || 2 }); toast('Acesso aberto e registrado.'); return true; },
    });

    el.querySelector('.tabs').addEventListener('click', async e => { const b = e.target.closest('[data-tab]'); if (!b) return; tab = b.dataset.tab; el.querySelectorAll('.tabs button').forEach(x => x.setAttribute('aria-selected', String(x === b))); await paint(); });
    wire(el, {
      status: async id => { if (await statusDialog(el.__tenants.find(t => t.id === id))) await paint(); },
      plan: async id => { if (await subDialog(el.__tenants.find(t => t.id === id))) await paint(); },
      'new-plan': async () => { if (await planDialog(null)) await paint(); },
      'edit-plan': async id => { if (await planDialog(el.__plans.find(p => p.id === id))) await paint(); },
      grant: async () => { if (await grantDialog()) await paint(); },
      revoke: async id => { if (await confirmBox('Encerrar esse acesso de suporte agora?', { ok: 'Revogar', danger: true })) { await db.rpc('revoke_support_access', { grant: id }); await paint(); } },
    });
    return { refresh: () => tab === 'saude' ? paintSaude() : null, destroy() { alive = false; } };
  },
};
