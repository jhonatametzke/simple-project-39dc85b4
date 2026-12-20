// Configurações: dados da loja, atendimento, horários, pagamento, plano e auditoria.
import { h, raw, setHtml, brl, num, dmy, dmyhm, dayBr, icon, empty, wire, toast, openDialog, confirmBox, field, options, badge, cents, reais, MOD, PAY, errMsg } from '../ui.mjs';

const WEEK = ['Domingo', 'Segunda', 'Terça', 'Quarta', 'Quinta', 'Sexta', 'Sábado'];
const toTime = m => { m = Number(m); if (m >= 1440) m = 1439; return `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`; };
const toMin = (t, end) => { const [a, b] = t.split(':').map(Number); const m = a * 60 + b; return end && m >= 1439 ? 1440 : m; };

export default {
  id: 'config', title: 'Configurações', icon: 'gear',
  when: c => c.tenant && c.canAny('settings.read', 'settings.write', 'payments.configure', 'billing.read', 'audit.read'),
  async mount(el, ctx, shell) {
    let alive = true;
    const canWrite = () => ctx.can('settings.write') && !ctx.readOnly;
    const tabs = [['loja', 'Loja', 'settings.read'], ['atendimento', 'Atendimento', 'settings.read'], ['horarios', 'Horários', 'settings.read'], ['plano', 'Plano', 'billing.read'], ['auditoria', 'Auditoria', 'audit.read']].filter(t => ctx.can(t[2]));
    let tab = tabs[0]?.[0];
    if (!tab) { setHtml(el, empty('Você não tem acesso às configurações.')); return {}; }
    setHtml(el, h`<div class="tabs" role="tablist">${tabs.map(([k, l], i) => h`<button role="tab" data-tab="${k}" aria-selected="${String(i === 0)}">${l}</button>`)}</div><div id="body"><div class="skel"></div></div>`);
    const body = () => el.querySelector('#body');
    const dis = () => canWrite() ? '' : raw('disabled');
    const save = (label = 'Salvar') => canWrite() ? h`<div class="row"><button class="btn primary" type="submit">${label}</button><span class="err" data-err role="alert"></span></div>` : h`<p class="hint">Somente leitura para o seu papel.</p>`;

    async function paintLoja() {
      const [br] = await ctx.select('branches', { where: { id: ctx.writeBranchId } });
      const [t] = await ctx.db.select('tenants', { where: { id: ctx.tenant.id } });
      const status = ctx.tenant.status;
      setHtml(body(), h`${status === 'onboarding' ? h`<div class="welcome"><h2>Falta pouco para abrir</h2><p>Confira o endereço, os horários, as regiões de entrega e a conta de pagamento. Quando estiver tudo certo, ative o restaurante: a loja passa a receber pedidos.</p>
          ${ctx.can('settings.write') ? h`<div class="row"><button class="btn accent" data-act="activate">Ativar o restaurante</button></div>` : ''}</div>` : ''}
        <form class="panel" id="f-loja" novalidate><h2>Dados do restaurante</h2>
          <dl class="kv"><dt>Nome</dt><dd>${t.name}</dd><dt>Razão social</dt><dd>${t.legal_name ?? '–'}</dd><dt>Endereço na internet</dt><dd class="mono">${t.slug}</dd></dl>
          <p class="hint">O nome e o endereço da loja são definidos no cadastro; para mudar, fale com o suporte do MarmitaFlow.</p>
          <h2>Unidade: ${br.name}</h2>
          <div class="grid2">${field('Nome da unidade', h`<input name="bname" value="${br.name}" maxlength="80" ${dis()}>`)}${field('Telefone', h`<input name="phone" value="${br.phone ?? ''}" inputmode="tel" ${dis()}>`)}</div>
          <div class="gridend">${field('Rua', h`<input name="street" value="${br.street ?? ''}" ${dis()}>`)}${field('Bairro', h`<input name="district" value="${br.district ?? ''}" ${dis()}>`)}${field('Número', h`<input name="number" value="${br.number ?? ''}" ${dis()}>`)}</div>
          <div class="grid3">${field('Cidade', h`<input name="city" value="${br.city ?? ''}" ${dis()}>`)}${field('UF', h`<input name="state" value="${br.state ?? ''}" maxlength="2" ${dis()}>`)}${field('CEP', h`<input name="cep" value="${br.postal_code ?? ''}" inputmode="numeric" ${dis()}>`)}</div>
          ${field('Complemento', h`<input name="complement" value="${br.complement ?? ''}" ${dis()}>`)}${save()}</form>`);
      body().querySelector('#f-loja').addEventListener('submit', async e => { e.preventDefault(); await submit(e.target, async f => {
        await ctx.update('branches', { name: f.bname.trim(), phone: f.phone.trim() || null, street: f.street.trim() || null, number: f.number.trim() || null, district: f.district.trim() || null, city: f.city.trim() || null, state: f.state.trim().toUpperCase() || null, postal_code: f.cep.trim() || null, complement: f.complement.trim() || null }, { id: br.id });
        await ctx.reload(); toast('Dados salvos.');
      }); });
    }

    async function paintAtendimento() {
      const [s] = await ctx.select('tenant_settings');
      const mods = new Set(s.modalities_enabled), pays = new Set(s.payment_methods_enabled);
      setHtml(body(), h`<form class="panel" id="f-at" novalidate><h2>Pedidos</h2>
        <label class="check"><input type="checkbox" name="paused" ${s.store_paused ? raw('checked') : ''} ${dis()}> <b>Pausar a loja</b> (não recebe pedidos novos até desmarcar)</label>
        <div class="grid2">${field('Como aceitar os pedidos', h`<select name="accept" ${dis()}>${options([['manual', 'A equipe confirma cada pedido (recomendado)'], ['auto', 'Automático: o pedido vai direto para a cozinha']], s.accept_mode)}</select>`)}${field('Tempo para confirmar (min)', h`<input name="acc_to" type="number" min="1" max="60" value="${s.accept_timeout_minutes}" ${dis()}>`, 'Só vale no modo manual.')}</div>
        <div class="grid3">${field('Preparo (min)', h`<input name="prep" type="number" min="0" value="${s.prep_time_min ?? ''}" ${dis()}>`)}${field('Entrega (min)', h`<input name="del" type="number" min="0" value="${s.delivery_time_min ?? ''}" ${dis()}>`)}${field('Considerar atrasado após (min)', h`<input name="late" type="number" min="0" value="${s.late_threshold_min ?? ''}" ${dis()}>`)}</div>
        <div class="grid2">${field('Pedido mínimo (R$)', h`<input name="min" inputmode="decimal" value="${Number(s.min_order_cents) ? reais(s.min_order_cents) : ''}" placeholder="Sem mínimo" ${dis()}>`)}${field('Prazo para a loja confirmar (min)', h`<input name="conf_exp" type="number" min="10" max="1440" value="${s.confirm_expire_minutes}" ${dis()}>`, 'Depois disso o pedido que ninguém confirmou é cancelado e o cliente é avisado.')}</div>
        <fieldset class="opt-group"><legend>Como o cliente recebe</legend>${Object.entries(MOD).map(([k, v]) => h`<label class="check-line"><input type="checkbox" name="m-${k}" ${mods.has(k) ? raw('checked') : ''} ${dis()}><span>${v}</span></label>`)}</fieldset>
        <fieldset class="opt-group"><legend>Formas de pagamento aceitas (o cliente paga na entrega ou na retirada)</legend>${Object.entries(PAY).map(([k, v]) => h`<label class="check-line"><input type="checkbox" name="p-${k}" ${pays.has(k) ? raw('checked') : ''} ${dis()}><span>${v}</span></label>`)}</fieldset>
        <h2>Loja online</h2>${field('Descrição', h`<textarea name="desc" rows="2" maxlength="500" ${dis()}>${s.description ?? ''}</textarea>`)}
        <div class="grid2">${field('Telefone de contato', h`<input name="contact" value="${s.contact_phone ?? ''}" inputmode="tel" ${dis()}>`)}${field('WhatsApp da loja', h`<input name="wa" value="${s.whatsapp_phone ?? ''}" inputmode="tel" ${dis()}>`)}</div>
        ${field('Endereço público da loja (para os links enviados aos clientes)', h`<input name="url" value="${s.public_base_url ?? ''}" placeholder="https://..." ${dis()}>`)}
        ${save()}</form>`);
      body().querySelector('#f-at').addEventListener('submit', async e => { e.preventDefault(); await submit(e.target, async f => {
        const modalities = Object.keys(MOD).filter(k => f[`m-${k}`]), methods = Object.keys(PAY).filter(k => f[`p-${k}`]);
        if (!modalities.length || !methods.length) throw Object.assign(new Error('invalid_data'), { code: 'invalid_data' });
        await ctx.update('tenant_settings', { store_paused: !!f.paused, accept_mode: f.accept, accept_timeout_minutes: Number(f.acc_to) || 5, confirm_expire_minutes: Number(f.conf_exp) || 60,
          prep_time_min: f.prep ? Number(f.prep) : null, delivery_time_min: f.del ? Number(f.del) : null, late_threshold_min: f.late ? Number(f.late) : null,
          min_order_cents: f.min?.trim() ? cents(f.min) : 0, modalities_enabled: modalities, payment_methods_enabled: methods,
          description: f.desc.trim() || null, contact_phone: f.contact.trim() || null, whatsapp_phone: f.wa.trim() || null, public_base_url: f.url.trim() || null }, {});
        await ctx.reload(); toast('Configurações salvas.');
      }); });
    }

    async function paintHorarios() {
      const branch = ctx.writeBranchId;
      const [hours, exc] = await Promise.all([ctx.select('business_hours', { where: { branch_id: branch }, order: [['weekday'], ['opens_min']] }), ctx.select('business_hour_exceptions', { where: { branch_id: branch }, order: [['on_date']] })]);
      setHtml(body(), h`<form class="panel" id="f-h" novalidate><h2>Horário de funcionamento · ${ctx.branchName(branch)}</h2>
          ${WEEK.map((d, i) => { const r = hours.find(x => x.weekday === i); return h`<div class="brow" style="grid-template-columns:110px 1fr 1fr auto"><b>${d}</b><input type="time" name="o-${i}" value="${r ? toTime(r.opens_min) : '11:00'}" ${dis()} aria-label="Abre"><input type="time" name="c-${i}" value="${r ? toTime(r.closes_min) : '15:00'}" ${dis()} aria-label="Fecha"><label class="check"><input type="checkbox" name="x-${i}" ${r ? '' : raw('checked')} ${dis()}>Fechado</label></div>`; })}
          <p class="hint">Para funcionar o dia todo, use 00:00 até 23:59.</p>${save()}</form>
        <section class="panel"><div class="head"><h2>Dias especiais</h2><span class="grow"></span>${canWrite() ? h`<button class="btn sm" data-act="add-exc">${icon('plus')}Fechar em um dia</button>` : ''}</div>
          ${exc.length ? exc.map(x => h`<div class="mrow"><div class="mi"><b>${dayBr(x.on_date)}</b><small>${x.closed ? 'Fechado' : `${toTime(x.opens_min)} às ${toTime(x.closes_min)}`}${x.reason ? ` · ${x.reason}` : ''}</small></div>${canWrite() ? h`<button class="btn sm" data-act="del-exc" data-id="${x.id}">${icon('trash')}</button>` : ''}</div>`) : h`<p class="muted">Nenhum dia especial.</p>`}</section>`);
      body().querySelector('#f-h').addEventListener('submit', async e => { e.preventDefault(); await submit(e.target, async f => {
        for (let i = 0; i < 7; i++) {
          const had = hours.filter(x => x.weekday === i);
          for (const x of had) await ctx.remove('business_hours', { id: x.id });
          if (!f[`x-${i}`]) {
            const o = toMin(f[`o-${i}`], false), c = toMin(f[`c-${i}`], true);
            if (c <= o) throw Object.assign(new Error('invalid_data'), { code: 'invalid_data' });
            await ctx.insert('business_hours', { branch_id: branch, weekday: i, opens_min: o, closes_min: c });
          }
        }
        toast('Horários salvos.'); await paintHorarios();
      }); });
      el.__branch = branch;
    }

    async function paintPlano() {
      const u = await ctx.rpc('tenant_plan_usage');
      setHtml(body(), h`<section class="panel"><div class="head"><h2>Plano ${u.plan.name}</h2><span class="grow"></span>${badge({ active: 'Em dia', trialing: 'Em teste', past_due: 'Pagamento pendente', canceled: 'Cancelado' }[u.subscription.status] ?? u.subscription.status, u.subscription.status === 'active' ? 'ok' : 'warn')}</div>
        <dl class="kv"><dt>Situação</dt><dd>${{ active: 'Assinatura em dia', trialing: `Período de teste${u.subscription.trial_ends_at ? ` até ${dmy(u.subscription.trial_ends_at)}` : ''}`, past_due: 'Pagamento pendente', canceled: 'Cancelado' }[u.subscription.status] ?? u.subscription.status}</dd>
          <dt>Recursos</dt><dd>${Object.entries(u.plan.features ?? {}).map(([k, v]) => `${{ stock: 'Estoque', coupons: 'Cupons', reports: 'Relatórios' }[k] ?? k}: ${v === true ? 'sim' : v === false ? 'não' : v}`).join(' · ')}</dd></dl>
        <div class="bars">${Object.entries(u.limits).map(([k, v]) => h`<div class="hbar"><span>${{ max_users: 'Usuários', max_branches: 'Unidades', max_products: 'Produtos', max_orders_month: 'Pedidos no mês' }[k] ?? k}</span><span class="t"><i style="width:${v.limit ? Math.min(100, (v.used / v.limit) * 100) : 6}%"></i></span><b>${v.used}${v.limit ? ` / ${v.limit}` : ' · sem limite'}</b></div>`)}</div>
        <p class="hint">A troca de plano é feita pela administração da plataforma.</p></section>`);
    }

    async function paintAuditoria() {
      const rows = await ctx.select('audit_logs', { order: [['at', 'desc']], limit: 120 });
      const ACT = { insert: 'Criou', update: 'Alterou', delete: 'Apagou' };
      setHtml(body(), h`<section class="panel"><h2>Registro de atividade</h2><p class="muted">Quem mexeu no quê, com data e hora. Esse registro não pode ser editado nem apagado.</p>
        ${rows.length ? h`<div class="table-wrap"><table class="table"><thead><tr><th>Quando</th><th>Quem</th><th>Ação</th><th>Onde</th></tr></thead><tbody>${rows.map(r => h`<tr><td class="n">${dmyhm(r.at)}</td><td>${{ user: 'Equipe', system: 'Sistema', customer: 'Cliente', provider: 'Pagamento', platform_admin: 'Plataforma' }[r.actor_type] ?? r.actor_type}</td><td>${ACT[r.action] ?? r.action}</td><td class="mono-sm">${r.entity_type}</td></tr>`)}</tbody></table></div>` : empty('Nada registrado.')}</section>`);
    }

    async function submit(form, fn) {
      const err = form.querySelector('[data-err]'); err.textContent = '';
      const f = {}; for (const x of form.elements) { if (!x.name) continue; f[x.name] = x.type === 'checkbox' ? x.checked : x.value; }
      const btn = form.querySelector('[type=submit]'); btn.disabled = true;
      try { await fn(f); } catch (ex) { err.textContent = errMsg(ex); } finally { btn.disabled = false; }
    }

    const paint = async () => { if (!alive) return; shell.setSub(tabs.find(t => t[0] === tab)?.[1] ?? ''); try { await ({ loja: paintLoja, atendimento: paintAtendimento, horarios: paintHorarios, plano: paintPlano, auditoria: paintAuditoria }[tab])(); } catch (e) { setHtml(body(), empty(errMsg(e))); } };
    await paint();
    el.querySelector('.tabs').addEventListener('click', async e => { const b = e.target.closest('[data-tab]'); if (!b) return; tab = b.dataset.tab; el.querySelectorAll('.tabs button').forEach(x => x.setAttribute('aria-selected', String(x === b))); await paint(); });
    wire(el, {
      activate: async () => {
        if (!(await confirmBox('A loja passa a receber pedidos de verdade. Confere se o endereço, os horários, as regiões de entrega e o pagamento estão certos.', { title: 'Ativar o restaurante', ok: 'Ativar agora' }))) return;
        await ctx.rpc('activate_tenant'); await ctx.reload(); toast('Restaurante ativado!'); location.reload();
      },
      'add-exc': async () => {
        const r = await openDialog({ title: 'Fechar em um dia', size: 'sm', body: h`${field('Dia', h`<input type="date" name="d">`)}${field('Motivo', h`<input name="reason" maxlength="120" placeholder="Ex.: feriado">`)}`,
          onSubmit: async f => { if (!f.d) throw Object.assign(new Error('invalid_data'), { code: 'invalid_data' }); await ctx.insert('business_hour_exceptions', { branch_id: el.__branch, on_date: f.d, closed: true, reason: f.reason.trim() || null }); toast('Dia incluído.'); return true; } });
        if (r) await paintHorarios();
      },
      'del-exc': async id => { await ctx.remove('business_hour_exceptions', { id }); await paintHorarios(); },
    });
    return { destroy() { alive = false; } };
  },
};
