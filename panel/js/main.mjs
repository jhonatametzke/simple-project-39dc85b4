// Ponto de entrada do painel: sobe o banco, faz a "entrada", monta o menu pelas permissões e troca as telas.
import { bootDatabase, requestReset } from './boot.mjs';
import { ctx, signIn, signOut, restoreSession, changePassword, selectTenant, selectBranch, loginScreen, roleLabel } from './session.mjs';
import { createAuth } from './auth.mjs';
import { h, setHtml, esc, toast, errMsg, empty, icon, openDialog, ago } from './ui.mjs';

const $ = id => document.getElementById(id);
const VIEW_IDS = ['inicio', 'dashboard', 'pedidos', 'cozinha', 'entregas', 'clientes', 'cardapio', 'estoque', 'cupons', 'financeiro', 'mensagens', 'equipe', 'config', 'plataforma', 'lab'];
const loaded = {};
let visible = [], current = null, currentView = null, mountToken = 0, busy = false;
let actionHandlers = {};
let store = null;                                           // vitrine do cliente montada (mesma página, mesmo banco)

// ── o que as telas podem pedir ao painel ──
export const shell = {
  setSub: t => { $('sub').textContent = t ?? ''; },
  setActions(html, handlers = {}) { setHtml($('actions'), html ?? ''); actionHandlers = handlers; },
  go: (id) => { location.hash = `#/${id}`; },
  async refreshAll() { await Promise.all([current?.refresh?.(), refreshChrome()]); },
  get viewEl() { return $('view'); },
};

async function loadViews() {
  await Promise.all(VIEW_IDS.map(async id => {
    if (loaded[id]) return;
    try { loaded[id] = (await import(`./views/${id}.mjs`)).default; }
    catch (e) { if (!/Failed to fetch|Cannot find|Unexpected token|error loading/i.test(String(e.message))) console.error(`tela ${id}:`, e); else console.warn(`tela ${id} indisponível:`, e.message); }
  }));
}
const defaultViewId = () => ['inicio', 'pedidos', 'cozinha', 'entregas', 'plataforma'].find(id => visible.some(v => v.id === id)) ?? visible[0]?.id;

// ── menu e barra superior ──
function renderChrome() {
  visible = VIEW_IDS.map(id => loaded[id]).filter(v => v && (!v.when || v.when(ctx)));
  $('biz').textContent = ctx.tenant?.name ?? 'MarmitaFlow';
  setHtml($('nav'), visible.map(v => h`<li><a href="#/${v.id}" data-view="${v.id}">${icon(v.icon)}<span>${v.title}</span><i class="count" data-count="${v.id}"></i></a></li>`));
  setHtml($('who'), h`<b>${ctx.access.user.name}</b><span>${ctx.isPlatform() ? 'Administração da plataforma' : roleLabel(ctx.tenant) || ''}</span>`);
  const tp = $('tenant-pick');
  tp.hidden = ctx.access.tenants.length < 2;
  setHtml(tp, ctx.access.tenants.map(t => h`<option value="${t.id}" ${t.id === ctx.tenant?.id ? 'selected' : ''}>${t.name}</option>`));
  const bp = $('branch-pick');
  bp.hidden = !ctx.tenant || ctx.branches.length < 2;
  setHtml(bp, [h`<option value="">Todas as unidades</option>`, ...ctx.branches.map(b => h`<option value="${b.id}" ${b.id === ctx.branchId ? 'selected' : ''}>${b.name}</option>`)]);
  $('bell').hidden = !ctx.tenant;
  const os = $('open-store'); os.hidden = !ctx.tenant || ctx.tenant.status === 'onboarding'; if (ctx.tenant) os.href = `#/loja/${ctx.tenant.slug}`;
  const t = ctx.tenant;
  const b = $('banner');
  if (t && (t.status !== 'active' || !t.writable)) {
    const why = t.status === 'suspended' ? 'Este restaurante está suspenso.' : t.status !== 'active' ? 'Este restaurante ainda está em configuração e não recebe pedidos.' : 'A assinatura não está em dia.';
    setHtml(b, h`<div class="alert warn">${icon('alert')}<span class="grow">${why} O painel está só para consulta${t.status === 'onboarding' ? ' até a ativação' : ''}.</span></div>`); b.hidden = false;
  } else { b.hidden = true; }
}

async function counts() {
  const c = {};
  if (!ctx.tenant) return c;
  try {
    if (ctx.can('orders.read')) {
      const rows = await ctx.select('orders', { columns: 'status', where: { status: ['in', ['pending_confirmation', 'confirmed', 'preparing']] } });
      c.pedidos = rows.filter(r => r.status === 'pending_confirmation').length; c.cozinha = rows.filter(r => r.status !== 'pending_confirmation').length;
    } else if (ctx.can('kitchen.read')) c.cozinha = (await ctx.rpcBranch('kitchen_queue')).filter(x => x.status !== 'ready').length;
    if (ctx.can('deliveries.read')) c.entregas = (await ctx.select('deliveries', { columns: 'status', where: { status: ['in', ['awaiting_driver', 'problem']] } })).length;
    else if (ctx.can('deliveries.operate')) c.entregas = (await ctx.rpc('my_deliveries')).length;
    if (ctx.can('messaging.manage')) c.mensagens = (await ctx.rpcBranch('pending_messages')).length;
  } catch (e) { console.warn('contadores:', e.message); }
  return c;
}

let notes = [];
async function refreshChrome() {
  if (!ctx.uid) return;
  const c = await counts();
  document.querySelectorAll('[data-count]').forEach(el => { const n = c[el.dataset.count] ?? 0; el.textContent = n ? String(n) : ''; });
  if (ctx.tenant) {
    try { notes = (await ctx.rpc('my_notifications', { only_open: true, limit: 30 })) ?? []; } catch { notes = []; }
    const unread = notes.filter(n => !n.read).length;
    $('bell-n').textContent = unread ? String(unread) : '';
  }
}

async function openBell() {
  await refreshChrome();
  const icons = { critical: 'bad', warning: 'warn', info: '' };
  await openDialog({
    title: 'Avisos', cancel: 'Fechar', size: 'sm',
    body: notes.length ? h`<div class="kv-list">${notes.map(n => h`<div class="mrow"><div class="mi"><b>${n.title}</b><small>${ago(n.created_at)}${n.read ? '' : ' · novo'}</small></div>
      <span class="badge ${icons[n.severity] ?? ''}">${n.severity === 'critical' ? 'Urgente' : n.severity === 'warning' ? 'Atenção' : 'Aviso'}</span></div>`)}</div>` : empty('Nenhum aviso em aberto.'),
    submit: 'Marcar como lidos', onSubmit: notes.some(n => !n.read) ? async () => { await ctx.rpc('mark_notifications_read', { ids: notes.filter(n => !n.read).map(n => n.id) }); await refreshChrome(); } : null,
  });
}

// ── troca de telas ──
async function route() {
  if (!ctx.uid || store) return;
  const id = location.hash.replace(/^#\/?/, '').split(/[/?]/)[0];
  const view = visible.find(v => v.id === id) ?? visible.find(v => v.id === defaultViewId());
  if (!view) { setHtml($('view'), empty('Você não tem acesso a nenhuma tela neste restaurante.')); return; }
  if (location.hash !== `#/${view.id}`) { history.replaceState(null, '', `#/${view.id}`); }
  const token = ++mountToken;
  try { await current?.destroy?.(); } catch { /* tela anterior já saiu */ }
  current = null; currentView = view; actionHandlers = {};
  setHtml($('actions'), ''); shell.setSub('');
  $('ttl').textContent = view.title;
  document.querySelectorAll('#nav a').forEach(a => { if (a.dataset.view === view.id) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current'); });
  // Cada tela recebe um contêiner novo: os cliques ligados (wire) pela tela anterior ficam no contêiner velho e não disparam na próxima.
  const el = $('view').cloneNode(false);
  $('view').replaceWith(el);
  setHtml(el, h`<div class="skel"></div><div class="skel"></div>`);
  try {
    const r = await view.mount(el, ctx, shell);
    if (token !== mountToken) { await r?.destroy?.(); return; }
    current = r ?? {};
  } catch (e) {
    if (token !== mountToken) return;
    console.error(`tela ${view.id}:`, e);
    setHtml(el, h`<div class="empty"><p>${errMsg(e)}</p><button class="btn" id="retry">Tentar de novo</button></div>`);
    $('retry').onclick = route;
  }
  el.focus({ preventScroll: true });
  window.scrollTo({ top: 0 });
}

async function tick() {
  if (busy || store || document.hidden || !ctx.uid || document.querySelector('dialog[open]')) return;
  busy = true;
  try { await Promise.all([current?.refresh?.(), refreshChrome()]); }
  catch (e) { console.warn('atualização:', e.message); }
  finally { busy = false; }
}

async function enter(uid) {
  await signIn(uid);
  await loadViews();
  renderChrome();
  $('app').hidden = false;
  await refreshChrome();
  await route();
}

// ── vitrine do cliente: #/loja/<endereço-da-loja>[/pedido/<código>] roda na mesma página e no mesmo banco, sem login ──
const storeSlug = () => { const m = location.hash.match(/^#\/loja(?:\/([^/?]+))?/); return m ? decodeURIComponent(m[1] ?? '') : null; };
async function applyMode() {
  const slug = storeSlug();
  if (slug !== null) {
    $('app').hidden = true; $('login').hidden = true;
    document.body.dataset.mode = 'store';
    $('store-back-a').textContent = ctx.uid ? '← Voltar ao painel do restaurante' : '← Abrir o painel do restaurante';   // faixa fixa no topo: o caminho de volta não fica escondido no rodapé
    $('store-back').hidden = false;
    if (store && store.slug === slug) return store.navigate();
    store?.destroy(); store = null;
    const { mountStore } = await import('./loja/loja.mjs');
    store = await mountStore($('store'), { api: ctx.api, driver: ctx.driver, slug });
    return;
  }
  if (store) {                                              // voltou para o painel
    store.destroy(); store = null;
    delete document.body.dataset.mode; $('store-back').hidden = true; document.title = 'MarmitaFlow · Painel';
    if (ctx.uid) { $('app').hidden = false; await refreshChrome(); await route(); }
    else startPanel();                                      // sem await: a tela de entrada espera o clique
    return;
  }
  await route();
}
let modeQueue = Promise.resolve();
const onHash = () => { modeQueue = modeQueue.then(applyMode).catch(e => console.error(e)); return modeQueue; };

/** «Minha conta»: trocar a própria senha. As outras sessões deste usuário são encerradas; esta continua. */
async function openAccount() {
  const ok = await openDialog({
    title: 'Minha conta', size: 'sm', submit: 'Trocar senha',
    body: h`<p class="muted">${ctx.access.user.name}${ctx.isPlatform() ? ' · administração da plataforma' : roleLabel(ctx.tenant) ? ` · ${roleLabel(ctx.tenant)}` : ''}</p>
      <div class="field"><label for="pw-old">Senha atual</label><input id="pw-old" name="old" type="password" autocomplete="current-password" maxlength="200"></div>
      <div class="field"><label for="pw-new">Nova senha</label><input id="pw-new" name="new" type="password" autocomplete="new-password" maxlength="72"><small class="muted">De 8 a 72 caracteres. Evite sequências e o seu e-mail.</small></div>
      <div class="field"><label for="pw-new2">Repita a nova senha</label><input id="pw-new2" name="new2" type="password" autocomplete="new-password" maxlength="72"></div>`,
    onSubmit: async f => {
      if (!f.old || !f.new) throw { code: 'invalid_data' };
      if (f.new !== f.new2) throw { code: 'password_mismatch' };
      await changePassword(f.old, f.new);
    },
  });
  if (ok) toast('Senha trocada. As outras sessões deste usuário foram encerradas.');
}

async function showLogin() {
  await signOut();
  await current?.destroy?.(); current = null; mountToken++;
  $('app').hidden = true;
  const uid = await loginScreen($('login'), { persisted: ctx.persisted });
  try { await enter(uid); } catch (e) { toast(errMsg(e), 'err'); console.error(e); await showLogin(); }
}

function wireChrome() {
  window.addEventListener('hashchange', onHash);
  $('tenant-pick').addEventListener('change', async e => { selectTenant(e.target.value); renderChrome(); await refreshChrome(); await route(); });
  $('branch-pick').addEventListener('change', async e => { selectBranch(e.target.value || null); await refreshChrome(); await route(); });
  $('bell').addEventListener('click', openBell);
  $('switch-user').addEventListener('click', showLogin);
  $('switch-user-m').addEventListener('click', showLogin);
  $('account').addEventListener('click', openAccount);
  $('account-m').addEventListener('click', openAccount);
  $('actions').addEventListener('click', async e => {
    const el = e.target.closest('[data-act]'); if (!el) return;
    const fn = actionHandlers[el.dataset.act]; if (!fn || el.disabled) return;
    el.disabled = true;
    try { await fn(el.dataset.id, el, e); } catch (ex) { toast(errMsg(ex), 'err'); } finally { el.disabled = false; }
  });
  document.addEventListener('keydown', e => { if (e.key === 'r' && e.altKey) tick(); });
  setInterval(tick, 5000);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) tick(); });
}

async function startPanel() {
  let uid = null;
  try { uid = await restoreSession(); } catch (e) { console.warn('sessão salva não pôde ser lida:', e.message); }
  if (uid) { try { await enter(uid); return; } catch (e) { console.warn('entrada salva falhou:', e.message); await signOut(); } }
  await showLogin();
}

/** O banco do navegador (IndexedDB) só aceita uma aba por vez: duas abas gravando por cima uma da outra estragariam os dados. */
function holdDbLock() {
  if (!navigator.locks) return Promise.resolve(true);
  return new Promise(resolve => {
    const abort = new AbortController(); const t = setTimeout(() => abort.abort(), 3000);
    navigator.locks.request('marmitaflow-db', { signal: abort.signal }, () => { clearTimeout(t); resolve(true); return new Promise(() => {}); }).catch(() => resolve(false));
  });
}

async function main() {
  try {
    if (!(await holdDbLock())) {
      $('boot-msg').innerHTML = 'O MarmitaFlow já está aberto em outra aba deste navegador.<br><small>O painel e a vitrine rodam na mesma aba (use os links entre eles). Feche a outra aba e recarregue esta.</small>';
      return;
    }
    const { driver, api, persisted } = await bootDatabase();
    ctx.driver = driver; ctx.api = api; ctx.auth = createAuth(driver); ctx.persisted = persisted;
    window.mf = { ctx, api, driver, shell };               // atalho para depurar no console do navegador
    wireChrome();
    $('boot').hidden = true;
    if (storeSlug() !== null) { await onHash(); return; }   // link direto da vitrine: não pede entrada
    await startPanel();
  } catch (e) {
    console.error(e);
    $('boot').hidden = false;
    $('boot-msg').innerHTML = `Não foi possível preparar o banco de demonstração.<br><small>${esc(String(e.message ?? e)).slice(0, 300)}</small><br><br><button class="btn" id="boot-retry">Tentar de novo do zero</button>`;
    document.getElementById('boot-retry').onclick = () => { requestReset(); location.reload(); };
  }
}
main();
