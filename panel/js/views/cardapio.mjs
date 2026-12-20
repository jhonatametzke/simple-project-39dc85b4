// Cardápio: categorias, produtos, preços e opções (como "monte a sua marmita").
import { h, raw, setHtml, brl, icon, empty, wire, toast, openDialog, field, options, badge, cents, reais, debounce, errMsg } from '../ui.mjs';

const ROLE = { size: 'Tamanho', protein: 'Proteína', side: 'Acompanhamento', extra: 'Extra', substitution: 'Substituição' };
const STATUS = { active: 'À venda', paused: 'Pausado', archived: 'Arquivado' };

export default {
  id: 'cardapio', title: 'Cardápio', icon: 'book',
  when: c => c.tenant && c.can('menu.read'),
  async mount(el, ctx, shell) {
    let alive = true, q = '', cat = '', cats = [], prods = [], prices = new Map();
    const canEdit = () => ctx.can('menu.write') && !ctx.readOnly;
    setHtml(el, h`<div class="toolbar"><div class="search"><svg class="ic"><use href="#i-search"/></svg><input id="q" placeholder="Buscar produto" aria-label="Buscar produto"></div><div class="chips" id="cats"></div><span class="grow" style="flex:1"></span>
      ${canEdit() ? h`<button class="btn" data-act="cats">Categorias</button><button class="btn primary" data-act="new">${icon('plus')}Novo produto</button>` : ''}</div><div id="list" class="menu-grid"></div>`);

    async function load() {
      const [c, p, pr] = await Promise.all([
        ctx.select('categories', { where: { archived_at: null }, order: [['sort_order'], ['name']] }),
        ctx.select('products', { order: [['sort_order'], ['name']] }),
        ctx.select('product_prices', { where: { branch_id: null, valid_to: null } }),
      ]);
      cats = c; prods = p; prices = new Map(pr.map(x => [x.product_id, Number(x.price_cents)]));
    }
    function paint() {
      if (!alive) return;
      const t = q.toLowerCase();
      const shown = prods.filter(p => p.status !== 'archived' && (!cat || p.category_id === cat) && (!t || p.name.toLowerCase().includes(t)));
      setHtml(el.querySelector('#cats'), [h`<button class="chip" data-cat="" aria-pressed="${String(!cat)}">Todas</button>`, ...cats.map(c => h`<button class="chip" data-cat="${c.id}" aria-pressed="${String(cat === c.id)}">${c.name}</button>`)]);
      const groups = cats.filter(c => !cat || c.id === cat).map(c => ({ c, list: shown.filter(p => p.category_id === c.id) })).filter(g => g.list.length);
      setHtml(el.querySelector('#list'), groups.length ? groups.map(({ c, list }) => h`<section><h2>${c.name}</h2><div class="dishes">${list.map(p => h`<article class="dish ${p.status === 'active' ? '' : 'off'}">
        <div class="dish-h"><h3>${p.name}</h3>${p.is_featured ? badge('Destaque', 'warn') : ''}${p.status !== 'active' ? badge(STATUS[p.status]) : ''}</div>
        ${p.description ? h`<p>${p.description}</p>` : ''}
        <div class="prices"><div class="price"><small>${p.kind === 'customizable' ? 'A partir de' : 'Preço'}</small><b>${prices.has(p.id) ? brl(prices.get(p.id)) : '–'}</b></div>${p.prep_time_min ? h`<div class="price"><small>Preparo</small><b>${p.prep_time_min} min</b></div>` : ''}</div>
        <div class="dish-f"><span class="muted">${p.kind === 'customizable' ? 'Monte do seu jeito' : ''}</span>${canEdit() ? h`<div class="row"><button class="switch" role="switch" aria-checked="${String(p.status === 'active')}" data-act="toggle" data-id="${p.id}" aria-label="À venda"></button><button class="btn sm" data-act="edit" data-id="${p.id}">${icon('edit')}Editar</button></div>` : ''}</div></article>`)}</div></section>`)
        : empty(prods.length ? 'Nenhum produto encontrado.' : 'O cardápio está vazio. Crie a primeira categoria e o primeiro produto.'));
      shell.setSub(`${prods.filter(p => p.status === 'active').length} produto(s) à venda`);
    }

    async function categoriesDialog() {
      return openDialog({
        title: 'Categorias', size: 'sm', submit: 'Salvar',
        body: h`<div class="stack">${cats.map(c => h`<div class="brow" data-cat-row="${c.id}"><input name="n-${c.id}" value="${c.name}" maxlength="60" aria-label="Nome"><input name="o-${c.id}" type="number" value="${c.sort_order}" aria-label="Ordem"><label class="check"><input type="checkbox" name="a-${c.id}" ${c.is_active ? raw('checked') : ''}>Ligada</label></div>`)}
          <div class="brow"><input name="new" placeholder="Nova categoria" maxlength="60"><span></span><span></span></div></div><p class="hint">A ordem é o número: menor aparece primeiro.</p>`,
        onSubmit: async f => {
          for (const c of cats) {
            const patch = { name: f[`n-${c.id}`].trim(), sort_order: Number(f[`o-${c.id}`]) || 0, is_active: f[`a-${c.id}`] };
            if (patch.name !== c.name || patch.sort_order !== c.sort_order || patch.is_active !== c.is_active) await ctx.update('categories', patch, { id: c.id });
          }
          if (f.new.trim()) await ctx.insert('categories', { name: f.new.trim(), sort_order: (Math.max(0, ...cats.map(c => c.sort_order)) + 1) });
          toast('Categorias salvas.'); return true;
        },
      });
    }

    async function productDialog(p) {
      let prod = p;
      const price0 = p ? prices.get(p.id) : null;
      const groupsOf = async id => ctx.select('product_option_groups', { where: { product_id: id }, order: [['sort_order'], ['name']] });
      const optsOf = async ids => ids.length ? ctx.select('product_options', { where: { group_id: ['in', ids] }, order: [['sort_order'], ['name']] }) : [];
      let groups = p ? await groupsOf(p.id) : [], opts = await optsOf(groups.map(g => g.id));
      const paintGroups = dlg => {
        const box = dlg.querySelector('#groups'); if (!box) return;
        setHtml(box, h`<div class="head"><h3>Opções do produto</h3><span class="grow"></span><button type="button" class="btn sm" data-act="group-new">${icon('plus')}Novo grupo</button></div>
          ${groups.length ? groups.map(g => h`<div class="mrow"><div class="mi"><b>${g.name}</b><small>${ROLE[g.role]} · escolha ${g.min_choices === g.max_choices ? g.min_choices : `de ${g.min_choices} a ${g.max_choices}`} · ${opts.filter(o => o.group_id === g.id).map(o => o.name).join(', ') || 'sem opções'}</small></div>
            <button type="button" class="btn sm" data-act="group-edit" data-id="${g.id}">Editar</button></div>`) : h`<p class="muted">Nenhum grupo ainda. Ex.: "Proteína" (escolha 1) e "Acompanhamentos" (até 3).</p>`}`);
      };
      const groupDialog = async g => {
        const mine = g ? opts.filter(o => o.group_id === g.id) : [];
        return openDialog({
          title: g ? `Grupo: ${g.name}` : 'Novo grupo de opções', size: 'sm',
          body: h`${field('Nome do grupo', h`<input name="name" value="${g?.name ?? ''}" maxlength="80" placeholder="Ex.: Proteína">`)}
            <div class="grid3">${field('Tipo', h`<select name="role">${options(Object.entries(ROLE), g?.role ?? 'extra')}</select>`)}${field('Mínimo', h`<input name="min" type="number" min="0" value="${g?.min_choices ?? 0}">`)}${field('Máximo', h`<input name="max" type="number" min="1" value="${g?.max_choices ?? 1}">`)}</div>
            <div class="stack" id="orows"><h3>Opções</h3>${mine.map(o => h`<div class="brow" data-opt="${o.id}"><input name="on-${o.id}" value="${o.name}" maxlength="80" aria-label="Nome"><input name="od-${o.id}" inputmode="decimal" value="${reais(o.price_delta_cents)}" aria-label="Acréscimo em reais"><label class="check"><input type="checkbox" name="oa-${o.id}" ${o.is_available ? raw('checked') : ''}>Disponível</label></div>`)}
              ${[1, 2, 3].map(i => h`<div class="brow"><input name="nn-${i}" placeholder="Nova opção" maxlength="80"><input name="nd-${i}" inputmode="decimal" placeholder="+ R$"><span></span></div>`)}</div>
            <p class="hint">O acréscimo é somado ao preço do produto. Para tirar uma opção do cardápio, desmarque "Disponível".</p>`,
          onSubmit: async f => {
            const row = { name: f.name.trim(), role: f.role, min_choices: Number(f.min) || 0, max_choices: Number(f.max) || 1 };
            let gid = g?.id;
            if (g) await ctx.update('product_option_groups', row, { id: gid }); else gid = (await ctx.insert('product_option_groups', { product_id: prod.id, ...row })).id;
            for (const o of mine) {
              const patch = { name: f[`on-${o.id}`].trim(), price_delta_cents: cents(f[`od-${o.id}`] || '0'), is_available: f[`oa-${o.id}`] };
              if (patch.name !== o.name || patch.price_delta_cents !== Number(o.price_delta_cents) || patch.is_available !== o.is_available) await ctx.update('product_options', patch, { id: o.id });
            }
            for (const i of [1, 2, 3]) if (f[`nn-${i}`].trim()) await ctx.insert('product_options', { group_id: gid, name: f[`nn-${i}`].trim(), price_delta_cents: cents(f[`nd-${i}`] || '0') });
            return true;
          },
        });
      };
      const res = await openDialog({
        title: p ? p.name : 'Novo produto', size: 'lg', submit: 'Salvar produto',
        body: h`<div class="grid2">${field('Nome', h`<input name="name" value="${p?.name ?? ''}" maxlength="120">`)}${field('Categoria', h`<select name="category">${options(cats.map(c => [c.id, c.name]), p?.category_id ?? cat)}</select>`)}</div>
          ${field('Descrição', h`<textarea name="description" rows="2" maxlength="1000">${p?.description ?? ''}</textarea>`)}
          <div class="grid3">${field('Preço (R$)', h`<input name="price" inputmode="decimal" value="${price0 != null ? reais(price0) : ''}" placeholder="0,00">`)}${field('Tipo', h`<select name="kind">${options([['simple', 'Produto simples'], ['customizable', 'Monte do seu jeito']], p?.kind ?? 'simple')}</select>`)}${field('Preparo (min)', h`<input name="prep" type="number" min="0" max="240" value="${p?.prep_time_min ?? ''}" placeholder="Padrão da loja">`)}</div>
          <div class="grid2">${field('Situação', h`<select name="status">${options(Object.entries(STATUS), p?.status ?? 'active')}</select>`)}
            ${ctx.feature('stock') ? field('Controle de estoque', h`<select name="stock">${options([['off', 'Não controlar'], ['block', 'Bloquear venda quando faltar insumo']], p?.stock_mode ?? 'off')}</select>`) : ''}</div>
          <label class="check"><input type="checkbox" name="featured" ${p?.is_featured ? raw('checked') : ''}> Mostrar em destaque na loja</label>
          <div id="groups" class="stack">${p ? '' : h`<p class="muted">Salve o produto para criar opções (proteínas, acompanhamentos…).</p>`}</div>`,
        onOpen: dlg => {
          if (p) paintGroups(dlg);
          wire(dlg, {
            'group-new': async () => { if (await groupDialog(null)) { groups = await groupsOf(prod.id); opts = await optsOf(groups.map(g => g.id)); paintGroups(dlg); } },
            'group-edit': async id => { if (await groupDialog(groups.find(g => g.id === id))) { groups = await groupsOf(prod.id); opts = await optsOf(groups.map(g => g.id)); paintGroups(dlg); } },
          });
        },
        onSubmit: async f => {
          const row = { category_id: f.category, name: f.name.trim(), description: f.description.trim() || null, kind: f.kind, prep_time_min: f.prep ? Number(f.prep) : null, is_featured: f.featured, status: f.status, ...(ctx.feature('stock') ? { stock_mode: f.stock } : {}) };
          const price = cents(f.price || '0');
          if (p) await ctx.update('products', row, { id: p.id }); else prod = await ctx.insert('products', row);
          if (price !== price0) await ctx.rpc('set_product_price', { product: prod.id, branch: null, price_cents: price });
          toast('Produto salvo.'); return true;
        },
      });
      return res;
    }

    await load(); paint();
    wire(el, {
      cats: async () => { if (await categoriesDialog()) { await load(); paint(); } },
      new: async () => { if (!cats.length) { toast('Crie uma categoria primeiro.', 'err'); return; } if (await productDialog(null)) { await load(); paint(); } },
      edit: async id => { if (await productDialog(prods.find(x => x.id === id))) { await load(); paint(); } },
      toggle: async id => { const p = prods.find(x => x.id === id); await ctx.update('products', { status: p.status === 'active' ? 'paused' : 'active' }, { id }); await load(); paint(); },
    });
    el.querySelector('#q').addEventListener('input', debounce(e => { q = e.target.value.trim(); paint(); }, 150));
    el.querySelector('#cats').addEventListener('click', e => { const b = e.target.closest('[data-cat]'); if (b) { cat = b.dataset.cat; paint(); } });
    return { refresh: async () => { await load(); paint(); }, destroy() { alive = false; } };
  },
};
