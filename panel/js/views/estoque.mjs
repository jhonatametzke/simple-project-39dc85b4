// Estoque: insumos, entradas, perdas, contagem, fichas técnicas (receitas) e histórico.
import { h, raw, setHtml, brl, num, dmyhm, icon, empty, wire, toast, openDialog, field, options, badge, cents, reais } from '../ui.mjs';

const UNIT = { g: 'g', ml: 'ml', un: 'un' };
const KIND = { purchase: 'Compra', waste: 'Perda', adjustment: 'Ajuste', consumption: 'Consumo (pedido)', return: 'Devolução' };

export default {
  id: 'estoque', title: 'Estoque', icon: 'box',
  when: c => c.tenant && c.can('inventory.read') && c.feature('stock'),
  async mount(el, ctx, shell) {
    let alive = true, tab = 'items', items = [];
    const canWrite = () => ctx.can('inventory.write') && !ctx.readOnly;
    const branch = () => ctx.writeBranchId;
    setHtml(el, h`<div class="tabs" role="tablist"><button role="tab" data-tab="items" aria-selected="true">Insumos</button><button role="tab" data-tab="recipes" aria-selected="false">Fichas técnicas</button><button role="tab" data-tab="moves" aria-selected="false">Movimentos</button></div><div id="body"><div class="skel"></div></div>`);
    const body = () => el.querySelector('#body');
    // custo: reais por kg/litro/unidade → centavos por g/ml/un
    const costToCents = (reaisStr, unit) => { const v = cents(reaisStr || '0'); return unit === 'un' ? v : v / 1000; };
    const costToReais = (c, unit) => c == null ? '' : reais(unit === 'un' ? Number(c) : Number(c) * 1000);

    async function paintItems() {
      items = await ctx.rpc('stock_overview', { branch: ctx.branchId ?? branch() });
      const low = items.filter(i => i.low && i.is_active).length;
      setHtml(body(), h`<div class="head"><h2>Insumos</h2>${low ? badge(`${low} abaixo do mínimo`, 'bad') : ''}<span class="grow"></span>${canWrite() ? h`<button class="btn primary" data-act="new-item">${icon('plus')}Novo insumo</button>` : ''}</div>
        ${items.length ? h`<div class="table-wrap"><table class="table"><thead><tr><th>Insumo</th><th class="r">Em estoque</th><th class="stock-col hide-sm">Nível</th><th class="r hide-sm">Mínimo</th><th class="r hide-sm">Custo</th><th></th></tr></thead><tbody>
          ${items.map(i => { const pct = i.min_quantity > 0 ? Math.min(100, (i.quantity / (i.min_quantity * 3)) * 100) : 100; return h`<tr><td><b>${i.name}</b> ${i.is_active ? '' : badge('Inativo')}</td>
            <td class="r n ${i.low ? 'late-tag' : ''}">${num(i.quantity, 1)} ${UNIT[i.unit]}</td><td class="hide-sm"><div class="stock-bar ${i.low ? 'low' : ''}"><div class="bar"><i style="width:${pct}%"></i></div></div></td>
            <td class="r n hide-sm">${num(i.min_quantity, 1)} ${UNIT[i.unit]}</td><td class="r n hide-sm">${i.unit_cost_cents != null ? `${brl(i.unit === 'un' ? Number(i.unit_cost_cents) : Number(i.unit_cost_cents) * 1000)} /${i.unit === 'un' ? 'un' : i.unit === 'g' ? 'kg' : 'L'}` : '–'}</td>
            <td class="r">${canWrite() ? h`<div class="row end"><button class="btn sm" data-act="buy" data-id="${i.item_id}">Entrada</button><button class="btn sm" data-act="waste" data-id="${i.item_id}">Perda</button><button class="btn sm" data-act="count" data-id="${i.item_id}">Contar</button><button class="btn sm" data-act="edit-item" data-id="${i.item_id}">${icon('edit')}</button></div>` : ''}</td></tr>`; })}</tbody></table></div>` : empty('Nenhum insumo cadastrado.')}`);
      shell.setSub(`${items.length} insumo(s)${low ? ` · ${low} abaixo do mínimo` : ''}`);
    }

    async function paintRecipes() {
      const [products, recipes] = await Promise.all([ctx.select('products', { where: { status: ['neq', 'archived'] }, order: [['name']] }), ctx.select('recipe_items')]);
      if (!items.length) items = await ctx.rpc('stock_overview', { branch: ctx.branchId ?? branch() });
      const costs = new Map(await Promise.all(products.map(async p => [p.id, recipes.some(r => r.product_id === p.id) ? await ctx.rpc('recipe_cost', { product: p.id, branch: ctx.branchId ?? branch() }).catch(() => null) : null])));
      setHtml(body(), h`<div class="head"><h2>Fichas técnicas</h2><span class="muted">O que cada produto gasta do estoque e quanto sobra de margem.</span></div>
        <div class="table-wrap"><table class="table"><thead><tr><th>Produto</th><th class="r">Preço</th><th class="r">Custo</th><th class="r">Margem</th><th></th></tr></thead><tbody>
        ${products.map(p => { const c = costs.get(p.id); return h`<tr><td><b>${p.name}</b> ${c ? '' : badge('Sem ficha')}</td><td class="r n">${c ? brl(c.price_cents) : '–'}</td><td class="r n">${c ? brl(c.cost_cents) : '–'}</td>
          <td class="r n">${c ? h`<span class="${c.margin_percent < 30 ? 'late-tag' : ''}">${num(c.margin_percent, 0)}%</span>${c.items_without_cost ? h` <small class="muted">(${c.items_without_cost} sem custo)</small>` : ''}` : '–'}</td>
          <td class="r">${canWrite() ? h`<button class="btn sm" data-act="recipe" data-id="${p.id}">Editar ficha</button>` : ''}</td></tr>`; })}</tbody></table></div>`);
      shell.setSub(`${recipes.length ? new Set(recipes.map(r => r.product_id)).size : 0} produto(s) com ficha`);
    }

    async function paintMoves() {
      const [moves, its] = await Promise.all([ctx.select('inventory_movements', { order: [['created_at', 'desc']], limit: 80 }), ctx.select('inventory_items')]);
      const nm = id => its.find(i => i.id === id);
      setHtml(body(), h`<div class="head"><h2>Últimos movimentos</h2></div>${moves.length ? h`<div class="table-wrap"><table class="table"><thead><tr><th>Quando</th><th>Insumo</th><th>Tipo</th><th class="r">Quantidade</th><th class="r hide-sm">Saldo</th><th class="hide-sm">Motivo</th></tr></thead><tbody>
        ${moves.map(m => h`<tr><td class="n">${dmyhm(m.created_at)}</td><td>${nm(m.item_id)?.name ?? '–'}</td><td>${KIND[m.kind] ?? m.kind}</td><td class="r n ${Number(m.quantity) < 0 ? 'late-tag' : ''}">${Number(m.quantity) > 0 ? '+' : ''}${num(m.quantity, 1)} ${UNIT[nm(m.item_id)?.unit] ?? ''}</td><td class="r n hide-sm">${num(m.balance_after, 1)}</td><td class="hide-sm">${m.reason ?? ''}</td></tr>`)}</tbody></table></div>` : empty('Nenhum movimento ainda.')}`);
      shell.setSub('Histórico de entradas, perdas e consumo');
    }
    const paint = () => !alive ? null : tab === 'items' ? paintItems() : tab === 'recipes' ? paintRecipes() : paintMoves();

    const itemDialog = i => openDialog({
      title: i ? `Editar ${i.name}` : 'Novo insumo', size: 'sm',
      body: h`${field('Nome', h`<input name="name" value="${i?.name ?? ''}" maxlength="120">`)}<div class="grid2">${field('Unidade', h`<select name="unit" ${i ? raw('disabled') : ''}>${options([['g', 'Gramas (g)'], ['ml', 'Mililitros (ml)'], ['un', 'Unidades']], i?.unit ?? 'g')}</select>`)}${field('Estoque mínimo', h`<input name="min" inputmode="decimal" value="${i?.min_quantity ?? ''}" placeholder="0">`)}</div>
        ${field('Custo (R$ por kg, litro ou unidade)', h`<input name="cost" inputmode="decimal" value="${i ? costToReais(i.unit_cost_cents, i.unit) : ''}" placeholder="Opcional">`)}
        ${i ? h`<label class="check"><input type="checkbox" name="active" ${i.is_active ? raw('checked') : ''}> Ativo</label>` : ''}`,
      onSubmit: async f => {
        const unit = i?.unit ?? f.unit; const cost = f.cost?.trim() ? costToCents(f.cost, unit) : null;
        const row = { name: f.name.trim(), min_quantity: Number(String(f.min || '0').replace(',', '.')), unit_cost_cents: cost };
        if (i) await ctx.update('inventory_items', { ...row, is_active: f.active }, { id: i.item_id }); else await ctx.insert('inventory_items', { ...row, unit });
        toast('Insumo salvo.'); return true;
      },
    });
    const moveDialog = (i, kind) => openDialog({
      title: `${kind === 'purchase' ? 'Entrada' : 'Perda'} de ${i.name}`, size: 'sm', submit: 'Registrar',
      body: h`${field(`Quantidade (${UNIT[i.unit]})`, h`<input name="qty" inputmode="decimal" placeholder="0">`)}
        ${kind === 'purchase' ? field('Custo desta compra (R$ por kg, litro ou unidade)', h`<input name="cost" inputmode="decimal" placeholder="Opcional">`) : field('Motivo', h`<input name="reason" maxlength="120" placeholder="Ex.: estragou, caiu no chão">`)}`,
      onSubmit: async f => {
        await ctx.rpc('record_stock_movement', { branch: branch(), item: i.item_id, kind, quantity: Number(String(f.qty).replace(',', '.')), reason: f.reason?.trim() || (kind === 'purchase' ? 'compra' : null), unit_cost_cents: kind === 'purchase' && f.cost?.trim() ? costToCents(f.cost, i.unit) : null });
        toast(kind === 'purchase' ? 'Entrada registrada.' : 'Perda registrada.'); return true;
      },
    });
    const countDialog = i => openDialog({
      title: `Contagem de ${i.name}`, size: 'sm', submit: 'Ajustar estoque',
      body: h`<p class="muted">Sistema: ${num(i.quantity, 1)} ${UNIT[i.unit]}. Informe quanto existe de verdade; a diferença vira um ajuste.</p>${field(`Quantidade contada (${UNIT[i.unit]})`, h`<input name="n" inputmode="decimal">`)}${field('Motivo', h`<input name="reason" value="contagem de estoque" maxlength="120">`)}`,
      onSubmit: async f => { await ctx.rpc('set_stock_count', { branch: branch(), item: i.item_id, counted: Number(String(f.n).replace(',', '.')), reason: f.reason.trim() }); toast('Estoque ajustado.'); return true; },
    });
    async function recipeDialog(productId) {
      const [[p], rows, opts] = await Promise.all([ctx.select('products', { where: { id: productId } }), ctx.select('recipe_items', { where: { product_id: productId } }),
        ctx.select('product_option_groups', { where: { product_id: productId } }).then(async g => g.length ? ctx.select('product_options', { where: { group_id: ['in', g.map(x => x.id)] } }) : [])]);
      const line = (r, k) => h`<div class="brow" style="grid-template-columns:1.4fr 1fr 1fr"><select name="i-${k}"><option value="">(nenhum)</option>${options(items.filter(x => x.is_active).map(x => [x.item_id, `${x.name} (${UNIT[x.unit]})`]), r?.item_id)}</select>
        <input name="q-${k}" inputmode="decimal" value="${r?.quantity ?? ''}" placeholder="Quantidade"><select name="o-${k}" ${p.kind === 'customizable' ? '' : raw('disabled')}><option value="">Sempre</option>${options(opts.map(o => [o.id, `se: ${o.name}`]), r?.option_id)}</select></div>`;
      const n = rows.length + 3;
      return openDialog({
        title: `Ficha técnica: ${p.name}`, size: 'lg',
        body: h`<p class="muted">O que sai do estoque a cada unidade vendida. Em produtos "monte do seu jeito", uma linha pode valer só quando uma opção é escolhida.</p><div class="stack">${[...rows.map((r, k) => line(r, k)), ...Array.from({ length: 3 }, (_, k) => line(null, rows.length + k))]}</div>`,
        onSubmit: async f => {
          for (let k = 0; k < n; k++) {
            const r = rows[k]; const item = f[`i-${k}`]; const qty = Number(String(f[`q-${k}`] || '0').replace(',', '.'));
            const optId = f[`o-${k}`] || null;
            if (r && (!item || !qty)) { await ctx.remove('recipe_items', { id: r.id }); continue; }
            if (!item || !qty) continue;
            if (r) { if (r.item_id !== item || Number(r.quantity) !== qty || (r.option_id ?? null) !== optId) await ctx.update('recipe_items', { item_id: item, quantity: qty, option_id: optId }, { id: r.id }); }
            else await ctx.insert('recipe_items', { product_id: productId, item_id: item, quantity: qty, option_id: optId });
          }
          toast('Ficha técnica salva.'); return true;
        },
      });
    }

    await paintItems();
    el.querySelector('.tabs').addEventListener('click', async e => {
      const b = e.target.closest('[data-tab]'); if (!b) return; tab = b.dataset.tab;
      el.querySelectorAll('.tabs button').forEach(x => x.setAttribute('aria-selected', String(x === b))); await paint();
    });
    const item = id => items.find(i => i.item_id === id);
    wire(el, {
      'new-item': async () => { if (await itemDialog(null)) await paint(); },
      'edit-item': async id => { if (await itemDialog(item(id))) await paint(); },
      buy: async id => { if (await moveDialog(item(id), 'purchase')) await paint(); },
      waste: async id => { if (await moveDialog(item(id), 'waste')) await paint(); },
      count: async id => { if (await countDialog(item(id))) await paint(); },
      recipe: async id => { if (await recipeDialog(id)) await paint(); },
    });
    return { refresh: () => tab === 'items' ? paintItems() : null, destroy() { alive = false; } };
  },
};
