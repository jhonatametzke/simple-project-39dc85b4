// Equipe: quem tem acesso, com qual papel, e papéis personalizados.
import { h, raw, setHtml, dmy, icon, empty, wire, toast, openDialog, confirmBox, field, options, badge, ROLE_NAME } from '../ui.mjs';

export default {
  id: 'equipe', title: 'Equipe', icon: 'sliders',
  when: c => c.tenant && c.canAny('team.read', 'team.manage'),
  async mount(el, ctx, shell) {
    let alive = true, members = [], roles = [], users = new Map(), perms = [];
    const canManage = () => ctx.can('team.manage') && !ctx.readOnly;
    setHtml(el, h`<div class="head"><h2>Pessoas com acesso</h2><span class="grow"></span>${canManage() ? h`<button class="btn" data-act="new-role">Papel personalizado</button><button class="btn primary" data-act="add">${icon('plus')}Adicionar pessoa</button>` : ''}</div><div id="list"></div>`);

    async function load() {
      [members, roles, perms] = await Promise.all([ctx.select('tenant_memberships', { order: [['created_at']] }), ctx.db.select('roles'), ctx.db.select('permissions', { order: [['key']] })]);
      const us = members.length ? await ctx.db.select('users', { where: { id: ['in', members.map(m => m.user_id)] } }).catch(() => []) : [];
      users = new Map(us.map(u => [u.id, u]));
    }
    const roleOf = id => roles.find(r => r.id === id);
    function paint() {
      if (!alive) return;
      setHtml(el.querySelector('#list'), members.length ? h`<div class="table-wrap"><table class="table"><thead><tr><th>Pessoa</th><th>Papel</th><th class="hide-sm">Unidade</th><th>Situação</th><th class="hide-sm">Desde</th><th></th></tr></thead><tbody>
        ${members.map(m => { const r = roleOf(m.role_id); const self = m.user_id === ctx.uid; return h`<tr><td><b>${users.get(m.user_id)?.name ?? 'Usuário'}</b>${self ? h` ${badge('Você')}` : ''}</td><td>${ROLE_NAME[r?.key] ?? r?.name ?? '–'}</td><td class="hide-sm">${m.branch_id ? ctx.branchName(m.branch_id) : 'Todas'}</td>
          <td>${m.status === 'active' ? badge('Ativo', 'ok') : m.status === 'invited' ? badge('Convidado', 'warn') : badge('Desativado')}</td><td class="hide-sm">${dmy(m.created_at)}</td>
          <td class="r">${canManage() && !self ? h`<button class="btn sm" data-act="toggle" data-id="${m.user_id}" data-st="${m.status}">${m.status === 'active' ? 'Desativar' : 'Reativar'}</button>` : ''}</td></tr>`; })}</tbody></table></div>` : empty('Ninguém na equipe ainda.'));
      shell.setSub(`${members.filter(m => m.status === 'active').length} pessoa(s) ativa(s)`);
    }
    await load(); paint();

    async function addDialog() {
      // No ambiente local não há convite por e-mail: escolhe-se entre os usuários de demonstração que ainda não estão na equipe.
      const all = (await ctx.driver.sql(`select id, name from public.users order by name`)).rows.filter(u => !members.some(m => m.user_id === u.id));
      const choices = roles.filter(r => r.key !== 'owner' || ctx.tenant.roles.some(x => x.key === 'owner'));
      return openDialog({
        title: 'Adicionar pessoa', size: 'sm', submit: 'Adicionar',
        body: h`<div class="alert info">${icon('shield')}<span class="grow">Em produção a pessoa recebe um convite por e-mail. Aqui, no ambiente de demonstração, escolha entre os usuários que já existem.</span></div>
          ${field('Pessoa', h`<select name="user">${all.length ? options(all.map(u => [u.id, u.name])) : h`<option value="">Todos já estão na equipe</option>`}</select>`)}
          ${field('Papel', h`<select name="role">${choices.map(r => h`<option value="${r.key}">${ROLE_NAME[r.key] ?? r.name}</option>`)}</select>`)}
          ${ctx.branches.length > 1 ? field('Unidade', h`<select name="branch"><option value="">Todas as unidades</option>${options(ctx.branches.map(b => [b.id, b.name]))}</select>`) : ''}`,
        onSubmit: async f => { if (!f.user) return false; await ctx.rpc('add_member', { user: f.user, role_key: f.role, branch: f.branch || null }); toast('Pessoa adicionada.'); return true; },
      });
    }
    const roleDialog = () => openDialog({
      title: 'Papel personalizado', size: 'lg', submit: 'Criar papel',
      body: h`<div class="grid2">${field('Nome do papel', h`<input name="name" maxlength="60" placeholder="Ex.: Atendente sênior">`)}${field('Chave (sem espaços)', h`<input name="key" maxlength="40" placeholder="atendente_senior">`)}</div>
        <fieldset class="opt-group"><legend>O que este papel pode fazer</legend><div class="cols3">${perms.map(p => h`<label class="check-line"><input type="checkbox" name="p-${p.key}"><span>${p.description}<br><small class="muted mono-sm">${p.key}</small></span></label>`)}</div></fieldset>`,
      onSubmit: async f => { await ctx.rpc('create_custom_role', { key: f.key.trim().toLowerCase().replace(/[^a-z0-9_]+/g, '_'), name: f.name.trim(), permissions: perms.filter(p => f[`p-${p.key}`]).map(p => p.key) }); toast('Papel criado.'); return true; },
    });
    wire(el, {
      add: async () => { if (await addDialog()) { await load(); paint(); } },
      'new-role': async () => { if (await roleDialog()) { await load(); paint(); } },
      toggle: async (uid, b) => {
        const to = b.dataset.st === 'active' ? 'disabled' : 'active';
        if (to === 'disabled' && !(await confirmBox('Essa pessoa perde o acesso ao painel agora. Pode ser reativada depois.', { title: 'Desativar acesso', ok: 'Desativar', danger: true }))) return;
        await ctx.rpc('set_member_status', { user: uid, status: to }); await load(); paint();
      },
    });
    return { refresh: async () => { await load(); paint(); }, destroy() { alive = false; } };
  },
};
