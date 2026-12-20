// Cupons de desconto: criar, acompanhar uso, encerrar.
import { h, raw, setHtml, brl, num, dmy, dmyhm, icon, empty, wire, toast, openDialog, confirmBox, field, options, badge, cents, reais } from '../ui.mjs';

const CHANNELS = { storefront: 'Loja online', whatsapp: 'WhatsApp', counter: 'Balcão' };
const toLocal = v => v ? new Date(new Date(v).getTime() - new Date(v).getTimezoneOffset() * 60000).toISOString().slice(0, 16) : '';
const fromLocal = v => v ? new Date(v).toISOString() : null;

export default {
  id: 'cupons', title: 'Cupons', icon: 'tag',
  when: c => c.tenant && c.canAny('coupons.read', 'promotions.read') && c.feature('coupons'),
  async mount(el, ctx, shell) {
    let alive = true, list = [], usage = new Map();
    const canManage = () => ctx.canAny('coupons.manage', 'promotions.write') && !ctx.readOnly;
    setHtml(el, h`<div class="head"><h2>Cupons</h2><span class="grow"></span>${canManage() ? h`<button class="btn primary" data-act="new">${icon('plus')}Novo cupom</button>` : ''}</div><div id="list"></div>`);

    async function load() {
      list = await ctx.select('coupons', { where: { archived_at: null }, order: [['created_at', 'desc']] });
      usage = new Map(await Promise.all(list.map(async c => [c.id, await ctx.rpc('coupon_usage', { coupon: c.id }).catch(() => null)])));
    }
    const status = c => { const now = Date.now(); if (!c.is_active) return badge('Encerrado'); if (c.ends_at && new Date(c.ends_at) < now) return badge('Vencido', 'warn'); if (c.starts_at && new Date(c.starts_at) > now) return badge('Agendado'); return badge('Valendo', 'ok'); };
    function paint() {
      if (!alive) return;
      setHtml(el.querySelector('#list'), list.length ? h`<div class="cards">${list.map(c => { const u = usage.get(c.id); return h`<article class="panel"><div class="head"><b class="mono">${c.code}</b><span class="grow"></span>${status(c)}</div>
        <p><b>${c.kind === 'percent' ? `${c.value}% de desconto` : `${brl(c.value)} de desconto`}</b>${c.max_discount_cents ? ` (até ${brl(c.max_discount_cents)})` : ''}</p>
        ${c.description ? h`<p class="muted">${c.description}</p>` : ''}
        <dl class="kv"><dt>Mínimo</dt><dd>${Number(c.min_order_cents) ? brl(c.min_order_cents) : 'sem mínimo'}</dd><dt>Validade</dt><dd>${c.ends_at ? `até ${dmyhm(c.ends_at)}` : 'sem prazo'}</dd><dt>Canais</dt><dd>${c.channels.map(x => CHANNELS[x]).join(', ')}</dd>
          <dt>Regras</dt><dd>${[c.first_order_only && 'só na primeira compra', c.max_uses_per_customer && `${c.max_uses_per_customer} por cliente`].filter(Boolean).join(' · ') || '–'}</dd>
          <dt>Uso</dt><dd class="num">${u ? `${u.redeemed} usado(s)${u.reserved ? ` · ${u.reserved} reservado(s)` : ''}${u.remaining != null ? ` · restam ${u.remaining}` : ''} · ${brl(u.discount_cents)} em descontos` : '–'}</dd></dl>
        ${canManage() ? h`<div class="row"><button class="btn sm" data-act="edit" data-id="${c.id}">${icon('edit')}Editar</button>${c.is_active ? h`<button class="btn sm danger" data-act="end" data-id="${c.id}">Encerrar</button>` : h`<button class="btn sm" data-act="resume" data-id="${c.id}">Reativar</button>`}</div>` : ''}</article>`; })}</div>` : empty('Nenhum cupom criado. Um cupom de primeira compra costuma trazer clientes novos.'));
      shell.setSub(`${list.filter(c => c.is_active).length} cupom(ns) ativo(s)`);
    }

    const couponDialog = c => {
      const used = c ? Number(usage.get(c.id)?.redeemed ?? 0) + Number(usage.get(c.id)?.reserved ?? 0) : 0;
      return openDialog({
        title: c ? `Cupom ${c.code}` : 'Novo cupom', size: 'sm',
        body: h`${field('Código', h`<input name="code" value="${c?.code ?? ''}" maxlength="30" style="text-transform:uppercase" ${c ? raw('disabled') : ''} placeholder="Ex.: BEMVINDO10">`, c ? 'O código não muda depois de criado.' : 'Letras, números, - e _. De 3 a 30 caracteres.')}
          ${field('Descrição (aparece para o cliente)', h`<input name="description" value="${c?.description ?? ''}" maxlength="200">`)}
          <div class="grid2">${field('Tipo', h`<select name="kind" ${used ? raw('disabled') : ''}>${options([['percent', 'Porcentagem'], ['fixed', 'Valor fixo (R$)']], c?.kind ?? 'percent')}</select>`)}${field('Valor (% ou R$)', h`<input name="value" inputmode="decimal" value="${c ? (c.kind === 'percent' ? c.value : reais(c.value)) : ''}" ${used ? raw('disabled') : ''}>`)}</div>
          <div class="grid2">${field('Desconto máximo (R$)', h`<input name="max" inputmode="decimal" value="${c?.max_discount_cents ? reais(c.max_discount_cents) : ''}" placeholder="Opcional" ${used ? raw('disabled') : ''}>`)}${field('Pedido mínimo (R$)', h`<input name="min" inputmode="decimal" value="${c && Number(c.min_order_cents) ? reais(c.min_order_cents) : ''}" placeholder="Opcional" ${used ? raw('disabled') : ''}>`)}</div>
          <div class="grid2">${field('Limite de usos', h`<input name="uses" type="number" min="1" value="${c?.max_uses ?? ''}" placeholder="Sem limite">`)}${field('Usos por cliente', h`<input name="per" type="number" min="1" value="${c?.max_uses_per_customer ?? ''}" placeholder="Sem limite" ${used ? raw('disabled') : ''}>`)}</div>
          <div class="grid2">${field('Começa em', h`<input name="from" type="datetime-local" value="${toLocal(c?.starts_at)}">`)}${field('Termina em', h`<input name="to" type="datetime-local" value="${toLocal(c?.ends_at)}">`)}</div>
          <fieldset class="opt-group"><legend>Onde vale</legend>${Object.entries(CHANNELS).map(([k, v]) => h`<label class="check-line"><input type="checkbox" name="ch-${k}" ${!c || c.channels.includes(k) ? raw('checked') : ''}><span>${v}</span></label>`)}</fieldset>
          <label class="check"><input type="checkbox" name="first" ${c?.first_order_only ? raw('checked') : ''} ${used ? raw('disabled') : ''}> Só na primeira compra do cliente</label>
          ${used ? h`<p class="hint">Este cupom já foi usado: só o limite de usos, as datas e os canais podem mudar.</p>` : ''}`,
        onSubmit: async f => {
          const kind = f.kind ?? c.kind;
          const channels = Object.keys(CHANNELS).filter(k => f[`ch-${k}`]);
          if (!channels.length) throw Object.assign(new Error('invalid_data'), { code: 'invalid_data' });
          const common = { description: f.description.trim() || null, max_uses: f.uses ? Number(f.uses) : null, starts_at: fromLocal(f.from), ends_at: fromLocal(f.to), channels };
          const money = { kind, value: kind === 'percent' ? Number(f.value) : cents(f.value), max_discount_cents: kind === 'fixed' ? null : f.max?.trim() ? cents(f.max) : null,
            min_order_cents: f.min?.trim() ? cents(f.min) : 0, max_uses_per_customer: f.per ? Number(f.per) : null, first_order_only: !!f.first };
          if (c) await ctx.update('coupons', used ? common : { ...common, ...money }, { id: c.id });
          else await ctx.insert('coupons', { code: f.code.trim().toUpperCase(), ...common, ...money });
          toast('Cupom salvo.'); return true;
        },
      });
    };
    await load(); paint();
    wire(el, {
      new: async () => { if (await couponDialog(null)) { await load(); paint(); } },
      edit: async id => { if (await couponDialog(list.find(c => c.id === id))) { await load(); paint(); } },
      end: async id => { const c = list.find(x => x.id === id); if (await confirmBox(`Encerrar o cupom ${c.code}? Quem ainda não usou não poderá mais usar.`, { ok: 'Encerrar', danger: true })) { await ctx.update('coupons', { is_active: false }, { id }); await load(); paint(); } },
      resume: async id => { await ctx.update('coupons', { is_active: true }, { id }); await load(); paint(); },
    });
    return { refresh: async () => { await load(); paint(); }, destroy() { alive = false; } };
  },
};
