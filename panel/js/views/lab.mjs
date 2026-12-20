// Laboratório (só neste ambiente de demonstração): faz o papel do cliente da loja online para você ver o painel funcionando.
// Em produção este papel é a vitrine real; esta tela simplesmente não existe lá. Não há pagamento online: o cliente paga na entrega ou
// na retirada e quem registra o recebimento é a loja, na tela do pedido.
import { h, setHtml, brl, hhmm, ago, MOD, PAY, icon, empty, wire, toast, field, options } from '../ui.mjs';

const NAMES = ['Beatriz Santos', 'Carlos Eduardo', 'Daniela Freitas', 'Eduardo Pires', 'Flávia Moreira', 'Gustavo Lopes', 'Heloísa Dias', 'Igor Matos', 'Juliana Cunha', 'Leandro Teixeira'];
const pick = a => a[Math.floor(Math.random() * a.length)];

export default {
  id: 'lab', title: 'Laboratório', icon: 'flask',
  when: c => c.tenant && c.can('orders.read'),
  async mount(el, ctx, shell) {
    let alive = true;
    const anon = ctx.api.anon();
    setHtml(el, h`<div class="alert info">${icon('flask')}<span class="grow"><b>Ambiente de teste.</b> Aqui você faz de conta que é um cliente comprando na loja online. O pedido chega em «Aguardando confirmação»: confirme em Pedidos, mande para a cozinha e registre o recebimento quando o cliente pagar.</span></div>
      <div class="lab-grid"><form class="panel" id="f-new" novalidate><h2>Pedido da loja online</h2>
        <div class="grid2">${field('Como será', h`<select name="modality">${options((ctx.settings.modalities_enabled ?? ['pickup']).filter(m => MOD[m]).map(m => [m, MOD[m]]))}</select>`)}${field('Itens', h`<select name="n">${options([[1, '1 produto'], [2, '2 produtos'], [3, '3 produtos']], 2)}</select>`)}</div>
        <div class="grid2">${field('Pagamento', h`<select name="method">${options((ctx.settings.payment_methods_enabled ?? ['cash']).filter(m => PAY[m]).map(m => [m, PAY[m]]))}</select>`)}${field('Cupom', h`<input name="coupon" placeholder="Opcional" style="text-transform:uppercase">`)}</div>
        <div class="row"><button class="btn primary" type="submit">Criar pedido</button></div><span class="err" data-err role="alert"></span></form>
        <section class="panel"><h2>Aguardando a loja confirmar</h2><div id="waiting"></div></section>
        <section class="panel"><h2>Rotinas do sistema</h2><p class="muted">Em produção rodam sozinhas, de minuto em minuto. Aqui você dispara quando quiser.</p>
          <div class="row"><button class="btn" data-act="expire">Cancelar pedidos que a loja não confirmou a tempo</button></div><div id="job-out" class="code" hidden></div></section></div>`);

    async function paintWaiting() {
      const orders = await ctx.select('orders', { columns: 'id,display_number,customer_snapshot,total_cents,created_at', where: { status: 'pending_confirmation' }, order: [['created_at', 'desc']], limit: 20 });
      if (!alive) return;
      setHtml(el.querySelector('#waiting'), orders.length ? orders.map(o => h`<div class="mrow"><div class="mi"><b>#${o.display_number} · ${o.customer_snapshot?.name ?? ''}</b><small>${brl(o.total_cents)} · ${ago(o.created_at)}</small></div></div>`) : empty('Nenhum pedido esperando confirmação.'));
    }
    shell.setSub('Só neste ambiente de demonstração');
    await paintWaiting();

    el.querySelector('#f-new').addEventListener('submit', async e => {
      e.preventDefault();
      const form = e.target; const err = form.querySelector('[data-err]'); err.textContent = '';
      const f = Object.fromEntries(new FormData(form));
      try {
        const menu = await anon.rpc('store_menu', { slug: ctx.tenant.slug, branch: ctx.writeBranchId });
        const prods = menu.categories.flatMap(c => c.products).filter(p => p.available && p.kind === 'simple');
        const chosen = Array.from({ length: Number(f.n) }, () => pick(prods));
        const items = [...new Set(chosen.map(p => p.id))].map(id => ({ product_id: id, quantity: 1 + Math.floor(Math.random() * 2) }));
        const phone = `4199${String(Math.floor(1000000 + Math.random() * 8999999))}`;
        const payload = { modality: f.modality, payment_method: f.method, customer: { name: pick(NAMES), phone }, items, branch_id: ctx.writeBranchId,
          ...(f.coupon?.trim() ? { coupon_code: f.coupon.trim().toUpperCase() } : {}),
          ...(f.modality === 'delivery' ? { address: { street: 'Rua das Palmeiras', number: String(10 + Math.floor(Math.random() * 400)), district: 'Centro', city: 'Curitiba', state: 'PR' } } : {}) };
        const r = await anon.rpc('create_order', { slug: ctx.tenant.slug, in: payload });
        toast(`Pedido #${r.display_number} criado. Falta a loja confirmar.`);
        await paintWaiting();
      } catch (ex) { err.textContent = ex.code === 'store_closed' || ex.code === 'store_unavailable' ? 'A loja está fechada ou pausada agora (veja Configurações).' : (ex.code === 'delivery_unavailable' ? 'O bairro de teste (Centro) não tem região de entrega.' : `Não foi possível criar (${ex.code ?? ex.message}).`); }
    });
    wire(el, {
      expire: async () => {
        const r = await ctx.driver.svc(`select public.expire_unconfirmed_orders(200) as r`);
        const out = el.querySelector('#job-out'); out.hidden = false; out.textContent = JSON.stringify(r.rows[0].r, null, 1); await paintWaiting();
      },
    });
    return { refresh: paintWaiting, destroy() { alive = false; } };
  },
};
