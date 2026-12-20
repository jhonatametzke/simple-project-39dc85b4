// Sessão do painel: quem está logado, em qual restaurante/unidade, e o que ele pode fazer.
// O login é por e-mail e senha, verificado no banco (auth.mjs). No ambiente local o banco imita o GoTrue; em produção, aqui entra o Supabase Auth
// e o resto não muda, porque as permissões vêm do banco (my_access) e não do navegador.
import { h, setHtml, ROLE_NAME, errMsg } from './ui.mjs';
import { listDemoLogins, DEMO_PASSWORD } from './seed.mjs';
import { requestReset } from './boot.mjs';

const SESSION_KEY = 'mf-session';

export const ctx = {
  api: null, driver: null, auth: null, uid: null, token: null, db: null, access: null, tenant: null, branchId: null, reload: null,

  can(perm) { return !!this.tenant?.permissions.includes(perm); },
  canAny(...perms) { return perms.some(p => this.can(p)); },
  isPlatform() { return !!this.access?.platform_admin; },
  feature(key) { const v = this.tenant?.plan?.features?.[key]; return v === undefined || v === null || v === false || v === 'none' ? false : v; },
  get branches() { return this.tenant?.branches ?? []; },
  get defaultBranchId() { return (this.branches.find(b => b.is_default) ?? this.branches[0])?.id ?? null; },
  /** Unidade escolhida para gravar; "todas" cai na unidade padrão. */
  get writeBranchId() { return this.branchId ?? this.defaultBranchId; },
  branchName(id) { return this.branches.find(b => b.id === id)?.name ?? '–'; },

  // acesso a dados, sempre dentro do restaurante atual
  rpc(fn, args = {}) { return this.db.rpc(fn, { tenant: this.tenant.id, ...args }); },
  rpcBranch(fn, args = {}) { return this.db.rpc(fn, { tenant: this.tenant.id, branch: this.branchId, ...args }); },
  select(table, opts = {}) { return this.db.select(table, { ...opts, where: { tenant_id: this.tenant.id, ...(opts.where ?? {}) } }); },
  insert(table, row) { return this.db.insert(table, { tenant_id: this.tenant.id, ...row }); },
  update(table, patch, where, o) { return this.db.update(table, patch, { tenant_id: this.tenant.id, ...where }, o); },
  remove(table, where) { return this.db.remove(table, { tenant_id: this.tenant.id, ...where }); },
  /** Só leitura: o restaurante está suspenso, vencido ou em fase de testes encerrada. */
  get settings() { return this.tenant?.settings ?? {}; },
  get readOnly() { return !!this.tenant && !this.tenant.writable; },
};

// ── credenciais: e-mail e senha viram um token de sessão; só o token fica guardado no navegador ──
/** Verifica e-mail e senha no banco, guarda o token da sessão e devolve o id do usuário. Erros: invalid_credentials, too_many_attempts. */
export async function loginWithPassword(email, password) {
  const r = await ctx.auth.signIn(email, password);
  ctx.token = r.token;
  localStorage.setItem(SESSION_KEY, r.token);
  return r.uid;
}
/** Retoma a sessão guardada neste navegador, se o token ainda vale (não venceu, não foi encerrado). Devolve o id do usuário ou null. */
export async function restoreSession() {
  localStorage.removeItem('mf-user');                      // chave da versão sem senha: guardava só o id do usuário
  const token = localStorage.getItem(SESSION_KEY);
  if (!token) return null;
  const uid = await ctx.auth.restore(token);
  if (!uid) { localStorage.removeItem(SESSION_KEY); return null; }
  ctx.token = token;
  return uid;
}
/** Troca a própria senha. As outras sessões deste usuário são encerradas; esta continua. */
export const changePassword = (oldPassword, newPassword) => ctx.auth.changePassword(ctx.uid, oldPassword, newPassword, ctx.token);

/** Abre a sessão de um usuário que já provou quem é (loginWithPassword ou restoreSession). */
export async function signIn(uid) {
  ctx.reload = reloadAccess;
  ctx.uid = uid; ctx.db = ctx.api.as(uid);
  ctx.access = await ctx.db.rpc('my_access');
  const saved = localStorage.getItem('mf-tenant');
  ctx.tenant = ctx.access.tenants.find(t => t.id === saved) ?? ctx.access.tenants[0] ?? null;
  selectBranch(localStorage.getItem('mf-branch'));
  return ctx;
}
/** Recarrega permissões e ajustes (depois de mudar a equipe, o plano ou as configurações). */
export async function reloadAccess() {
  const keep = ctx.tenant?.id;
  ctx.access = await ctx.db.rpc('my_access');
  ctx.tenant = ctx.access.tenants.find(t => t.id === keep) ?? ctx.access.tenants[0] ?? null;
  selectBranch(ctx.branchId);
  return ctx;
}
export function selectTenant(id) {
  ctx.tenant = ctx.access.tenants.find(t => t.id === id) ?? ctx.tenant;
  localStorage.setItem('mf-tenant', ctx.tenant.id); selectBranch(null);
}
export function selectBranch(id) {
  ctx.branchId = ctx.branches.some(b => b.id === id) ? id : null;
  if (ctx.branchId) localStorage.setItem('mf-branch', ctx.branchId); else localStorage.removeItem('mf-branch');
}
/** Sai: esquece o usuário e encerra a sessão no banco (o token deixa de valer mesmo que alguém o tenha copiado). */
export async function signOut() {
  const token = ctx.token ?? localStorage.getItem(SESSION_KEY);
  ctx.uid = ctx.db = ctx.access = ctx.tenant = ctx.token = null;
  localStorage.removeItem(SESSION_KEY);
  if (token) { try { await ctx.auth.signOut(token); } catch (e) { console.warn('não foi possível encerrar a sessão no banco:', e.message); } }
}

export const roleLabel = t => (t?.roles ?? []).map(r => ROLE_NAME[r.key] ?? r.name).join(', ');

const loginMessage = e => {
  if (e?.code === 'too_many_attempts') {
    const t = e.detail?.locked_until ? new Date(e.detail.locked_until) : null;
    return `Muitas tentativas erradas. Tente de novo ${t && !isNaN(t) ? `depois das ${t.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })}` : 'daqui a alguns minutos'}.`;
  }
  return errMsg(e);
};

/** Tela de entrada: e-mail e senha. Resolve com o id do usuário quando o banco aceita as credenciais. */
export async function loginScreen(el, { persisted }) {
  const rows = await listDemoLogins(ctx.driver);
  const stores = (await ctx.driver.sql(`select name, slug from public.tenants where status = 'active' order by name`)).rows;
  return new Promise(resolve => {
    setHtml(el, h`<div class="login-box">
      <div><h1>MarmitaFlow · Painel</h1>
      <p class="lead">Entre com o seu e-mail e a sua senha. Quem você é define o que aparece: cada pessoa só vê e só faz o que o restaurante liberou para ela, e quem decide isso é o banco de dados.</p></div>
      <form class="login-form" id="login-form" novalidate>
        <div class="field"><label for="login-email">E-mail</label>
          <input id="login-email" name="email" type="email" autocomplete="username" autocapitalize="none" spellcheck="false" inputmode="email" maxlength="254"></div>
        <div class="field"><label for="login-pass">Senha</label>
          <div class="pw"><input id="login-pass" name="password" type="password" autocomplete="current-password" maxlength="200">
            <button type="button" class="btn sm" id="pw-toggle" aria-pressed="false">Mostrar</button></div></div>
        <div class="login-err" id="login-err" role="alert" hidden></div>
        <button class="btn primary" id="login-go" type="submit">Entrar</button>
        <small class="login-help">Esqueceu a senha? A recuperação por e-mail é do login de produção (Supabase). Neste ambiente local não há envio de e-mail: use «Refazer a demonstração do zero», lá embaixo.</small>
      </form>
      <div class="login-note"><svg class="ic"><use href="#i-shield"/></svg><span>Ambiente de demonstração, rodando só neste computador: nada sai desta máquina e nada foi publicado. A senha não é guardada, só o hash (bcrypt); a sessão vale 12 horas; 5 erros seguidos trancam aquele e-mail por 15 minutos. ${persisted ? 'Os dados ficam salvos neste navegador.' : 'Neste navegador os dados não ficam salvos: ao fechar a aba, a demonstração recomeça.'}</span></div>
      <h2 class="login-h">Contas de demonstração</h2>
      <p class="muted login-sub">Clique numa conta para preencher o e-mail e a senha de demonstração; depois é só entrar. Só existem neste ambiente.</p>
      <div class="logins">${rows.map(r => h`<button type="button" class="login-card" data-email="${r.email}">
        ${r.platform ? h`<span class="tag admin">Administração da plataforma</span>` : ''}
        <b>${r.name}</b><small>${r.roles || (r.platform ? 'Vê todos os restaurantes, sem ver dados pessoais' : 'Sem restaurante')}</small><small class="mono-sm">${r.email}</small></button>`)}</div>
      ${stores.length ? h`<h2 class="login-h">Ou peça como cliente</h2>
      <div class="logins">${stores.map(s => h`<a class="login-card" href="#/loja/${s.slug}"><span class="tag">Vitrine do cliente</span><b>${s.name}</b><small>Faça um pedido de teste, sem entrar</small></a>`)}</div>` : ''}
      <div class="login-foot"><button class="btn sm" id="reset-demo">Refazer a demonstração do zero</button><span>Leva alguns segundos.</span></div>
    </div>`);
    el.hidden = false;
    const form = el.querySelector('#login-form'), email = el.querySelector('#login-email'), pass = el.querySelector('#login-pass');
    const err = el.querySelector('#login-err'), go = el.querySelector('#login-go');
    const say = msg => { err.textContent = msg ?? ''; err.hidden = !msg; };
    form.onsubmit = async ev => {
      ev.preventDefault();
      if (!email.value.trim() || !pass.value) { say('Informe o e-mail e a senha.'); (email.value.trim() ? pass : email).focus(); return; }
      say(''); go.disabled = true; go.textContent = 'Entrando…';
      try {
        const uid = await loginWithPassword(email.value, pass.value);
        pass.value = ''; email.value = '';
        el.hidden = true; el.onclick = null; form.onsubmit = null;
        resolve(uid);
      } catch (ex) {
        pass.value = ''; say(loginMessage(ex)); pass.focus();
        if (!(ex?.code)) console.error(ex);
      } finally { go.disabled = false; go.textContent = 'Entrar'; }
    };
    el.onclick = e => {
      const card = e.target.closest('[data-email]');
      if (card) { email.value = card.dataset.email; pass.value = DEMO_PASSWORD; say(''); form.scrollIntoView({ behavior: 'smooth', block: 'center' }); go.focus(); return; }
      if (e.target.closest('#pw-toggle')) {
        const b = el.querySelector('#pw-toggle'), show = pass.type === 'password';
        pass.type = show ? 'text' : 'password'; b.textContent = show ? 'Ocultar' : 'Mostrar'; b.setAttribute('aria-pressed', String(show)); return;
      }
      if (e.target.closest('#reset-demo')) { requestReset(); location.reload(); }
    };
  });
}
