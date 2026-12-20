// Clientes: quem compra, quanto e quando; e os direitos do titular (LGPD): pedidos feitos pelo cliente, exportar, corrigir e anonimizar.
import { h, setHtml, brl, num, phoneFmt, dmy, dmyhm, hhmm, ago, MOD, orderLabel, stClass, icon, empty, wire, toast, openDialog, confirmBox, field, badge, debounce } from '../ui.mjs';
import { openOrder, addressLine } from './_order.mjs';

const TIPO = { access: 'Acesso aos dados', correction: 'Correção de dados', deletion: 'Eliminação dos dados', portability: 'Portabilidade (cópia dos dados)' };
const SITUACAO = { open: ['Aberto', 'warn'], in_progress: ['Em andamento', ''], done: ['Concluído', 'ok'], rejected: ['Recusado', 'bad'] };
const FINALIDADE = { whatsapp: 'Avisos do pedido por WhatsApp', marketing: 'Promoções', order_processing: 'Fazer e entregar o pedido' };
const ORIGEM = { storefront: 'pela vitrine', staff: 'pelo atendimento', whatsapp: 'por WhatsApp', import: 'importado' };
const emAberto = r => r.status === 'open' || r.status === 'in_progress';

export default {
  id: 'clientes', title: 'Clientes', icon: 'users',
  when: c => c.tenant && c.can('customers.read'),
  async mount(el, ctx, shell) {
    let alive = true, q = '', rows = [], onlyReq = false;
    setHtml(el, h`<div id="banner"></div><div class="toolbar"><div class="search"><svg class="ic"><use href="#i-search"/></svg><input id="q" placeholder="Buscar por nome, telefone ou e-mail" aria-label="Buscar cliente"></div></div><div id="list"></div>`);

    async function load() {
      const [customers, orders, reqs] = await Promise.all([
        ctx.select('customers', { order: [['created_at', 'desc']], limit: 1000 }),
        ctx.can('orders.read') ? ctx.select('orders', { columns: 'customer_id,total_cents,status,created_at', limit: 5000 }) : [],
        ctx.select('data_subject_requests', { order: [['opened_at', 'desc']], limit: 1000 }),
      ]);
      const stat = new Map();
      for (const o of orders) {
        const s = stat.get(o.customer_id) ?? { n: 0, total: 0, last: null };
        if (o.status === 'completed') { s.n += 1; s.total += Number(o.total_cents); }
        if (!s.last || o.created_at > s.last) s.last = o.created_at;
        stat.set(o.customer_id, s);
      }
      const abertos = new Map();
      for (const r of reqs) if (emAberto(r)) abertos.set(r.customer_id, (abertos.get(r.customer_id) ?? 0) + 1);
      rows = customers.map(c => ({ ...c, ...(stat.get(c.id) ?? { n: 0, total: 0, last: null }), open: abertos.get(c.id) ?? 0 }));
    }
    function paint() {
      if (!alive) return;
      const total = rows.reduce((s, c) => s + c.open, 0);
      if (!total) onlyReq = false;
      setHtml(el.querySelector('#banner'), total ? h`<div class="alert warn" role="status"><span class="grow">${total} pedido(s) de titular (LGPD) aguardando resposta.</span><button type="button" class="btn" data-act="only-req">${onlyReq ? 'Ver todos os clientes' : 'Ver só quem pediu'}</button></div>` : '');
      const t = q.toLowerCase(); const digits = q.replace(/\D/g, '');
      const list = rows.filter(c => (!onlyReq || c.open) && (!t || (c.name ?? '').toLowerCase().includes(t) || (c.email ?? '').toLowerCase().includes(t) || (digits && String(c.phone ?? '').includes(digits))));
      setHtml(el.querySelector('#list'), list.length ? h`<div class="table-wrap"><table class="table"><thead><tr><th>Cliente</th><th>Telefone</th><th class="r">Pedidos</th><th class="r hide-sm">Total gasto</th><th class="hide-sm">Último pedido</th></tr></thead><tbody>
        ${list.map(c => h`<tr data-act="open" data-id="${c.id}"><td><b>${c.name}</b>${c.anonymized_at ? h` ${badge('Anonimizado')}` : ''}${c.open ? h` ${badge('Pedido LGPD', 'warn')}` : ''}${c.email ? h`<br><small class="muted">${c.email}</small>` : ''}</td><td class="n">${phoneFmt(c.phone)}</td>
          <td class="r n">${c.n}</td><td class="r n hide-sm">${brl(c.total)}</td><td class="hide-sm">${c.last ? ago(c.last) : '–'}</td></tr>`)}</tbody></table></div>` : empty(rows.length ? 'Nenhum cliente encontrado.' : 'Os clientes aparecem aqui depois do primeiro pedido.'));
      shell.setSub(`${rows.length} cliente(s)`);
    }
    await load(); paint();

    function baixar(c, data) {
      const url = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }));
      const a = Object.assign(document.createElement('a'), { href: url, download: `dados-cliente-${c.id.slice(0, 8)}.json` }); a.click(); URL.revokeObjectURL(url);
    }

    async function detail(id) {
      const c = rows.find(x => x.id === id); if (!c) return;
      const [orders, addrs, consents, reqs] = await Promise.all([
        ctx.can('orders.read') ? ctx.select('orders', { where: { customer_id: id }, order: [['created_at', 'desc']], limit: 30 }) : [],
        ctx.select('customer_addresses', { where: { customer_id: id, archived_at: null } }),
        ctx.select('customer_consents', { where: { customer_id: id }, order: [['granted_at', 'desc']] }),
        ctx.select('data_subject_requests', { where: { customer_id: id }, order: [['opened_at', 'desc']] }),
      ]);
      const done = orders.filter(o => o.status === 'completed');
      const podeEscrever = ctx.can('customers.write'), podeAnonimizar = ctx.canAny('customers.anonymize') && !c.anonymized_at;
      const acoes = r => !emAberto(r) || !podeEscrever ? '' : h`<div class="row">
        ${r.status === 'open' ? h`<button type="button" class="btn sm" data-act="req-start" data-id="${r.id}">Iniciar</button>` : ''}
        ${r.type === 'access' || r.type === 'portability' ? h`<button type="button" class="btn sm" data-act="req-export" data-id="${r.id}">Exportar os dados e concluir</button>` : ''}
        ${r.type === 'correction' ? h`<button type="button" class="btn sm" data-act="req-fix" data-id="${r.id}">Corrigir nome e e-mail</button><button type="button" class="btn sm" data-act="req-done" data-id="${r.id}">Marcar como concluído</button>` : ''}
        ${r.type === 'deletion' && podeAnonimizar ? h`<button type="button" class="btn sm danger" data-act="req-anon" data-id="${r.id}">Anonimizar e concluir</button>` : ''}
        <button type="button" class="btn sm" data-act="req-reject" data-id="${r.id}">Recusar</button></div>`;
      await openDialog({
        title: c.name, size: 'lg', cancel: 'Fechar',
        body: h`<div class="kpis"><div class="kpi"><small>Pedidos concluídos</small><b>${done.length}</b></div><div class="kpi"><small>Total gasto</small><b>${brl(done.reduce((s, o) => s + Number(o.total_cents), 0))}</b></div>
          <div class="kpi"><small>Cliente desde</small><b>${dmy(c.created_at)}</b></div></div>
          <div class="cols2"><section class="stack"><h3>Contato</h3><dl class="kv"><dt>Telefone</dt><dd>${phoneFmt(c.phone)}</dd><dt>E-mail</dt><dd>${c.email ?? '–'}</dd></dl>
            <h3>Endereços</h3>${addrs.length ? addrs.map(a => h`<div class="mrow"><div class="mi"><b>${a.label ?? 'Endereço'}</b><small>${addressLine(a)}</small></div></div>`) : h`<p class="muted">Nenhum endereço salvo.</p>`}
            <h3>Consentimentos</h3>${consents.length ? consents.map(k => h`<div class="mrow"><div class="mi"><b>${FINALIDADE[k.purpose] ?? k.purpose}</b><small>${k.revoked_at ? `retirado em ${dmy(k.revoked_at)}` : `dado em ${dmy(k.granted_at)}`}${ORIGEM[k.source] ? ` · ${ORIGEM[k.source]}` : ''}</small></div>${k.revoked_at ? badge('Retirado') : badge('Ativo', 'ok')}</div>`) : h`<p class="muted">Sem registros.</p>`}</section>
            <section class="stack"><h3>Últimos pedidos</h3>${orders.length ? h`<div class="kv-list">${orders.slice(0, 10).map(o => h`<div class="mrow"><div class="mi"><b>#${o.display_number} · ${brl(o.total_cents)}</b><small>${dmyhm(o.created_at)} · ${MOD[o.modality]}</small></div><span class="badge st" data-st="${stClass(o.status)}">${orderLabel(o.status, o.modality)}</span></div>`)}</div>` : h`<p class="muted">Nenhum pedido.</p>`}</section></div>
          ${reqs.length || podeEscrever ? h`<div class="panel"><h3>Pedidos do titular (LGPD)</h3>
            <p class="muted">O cliente pode pedir pela vitrine, ou você registra o que ele pedir por telefone. Antes de entregar ou apagar dados, confira quem está pedindo (por exemplo, ligando para o telefone cadastrado).</p>
            ${reqs.length ? reqs.map(r => h`<div class="mrow"><div class="mi"><b>${TIPO[r.type] ?? r.type}</b><small>aberto ${ago(r.opened_at)}${r.closed_at ? ` · fechado em ${dmy(r.closed_at)}` : ''}</small>${r.note ? h`<small class="req-note">${r.note}</small>` : ''}${acoes(r)}</div>${badge(SITUACAO[r.status]?.[0] ?? r.status, SITUACAO[r.status]?.[1] ?? '')}</div>`) : h`<p class="muted">Nenhum pedido deste cliente.</p>`}
            ${podeEscrever && !c.anonymized_at ? h`<div class="row"><button type="button" class="btn" data-act="req-new">Registrar um pedido</button></div>` : ''}</div>` : ''}
          ${ctx.canAny('customers.anonymize') && !c.anonymized_at ? h`<div class="panel"><h3>Direitos do titular (LGPD)</h3><p class="muted">A pedido do cliente, você pode entregar uma cópia dos dados dele ou apagar os dados pessoais. Os pedidos continuam nas contas da loja, sem nome nem telefone.</p>
            <div class="row"><button type="button" class="btn" data-act="export">Exportar os dados</button><button type="button" class="btn danger" data-act="anon">Anonimizar cliente</button></div></div>` : ''}`,
        onOpen: dlg => {
          // depois de cada ação a ficha é reaberta já atualizada
          const reabrir = async msg => { toast(msg); dlg.__finish(true); await load(); paint(); void detail(id); };
          const andamento = (rid, status, msg, note) => async () => { await ctx.rpc('update_data_request', { request: rid, status, note }); await reabrir(msg); };
          wire(dlg, {
            export: async () => {
              baixar(c, await ctx.rpc('export_customer_data', { customer: id }));
              toast('Arquivo com os dados gerado.');
            },
            anon: async () => {
              if (!(await confirmBox(`Apagar nome, telefone e e-mail de ${c.name}? Isso não pode ser desfeito.`, { title: 'Anonimizar cliente', ok: 'Anonimizar', danger: true }))) return;
              await ctx.rpc('anonymize_customer', { customer: id }); toast('Cliente anonimizado.'); dlg.__finish(true); await load(); paint();
            },
            'req-new': async () => {
              const ok = await openDialog({
                title: 'Registrar pedido do titular', submit: 'Registrar',
                body: h`<p class="muted">Use quando o cliente pedir por telefone ou WhatsApp.</p>${field('O que ele pede', h`<select name="type">${Object.entries(TIPO).map(([k, v]) => h`<option value="${k}">${v}</option>`)}</select>`)}${field('Anotação (opcional)', h`<textarea name="note" maxlength="500" rows="3"></textarea>`)}`,
                onSubmit: async f => { await ctx.rpc('open_data_request', { customer: id, type: f.type, note: String(f.note ?? '').trim() || undefined }); },
              });
              if (ok) await reabrir('Pedido registrado.');
            },
            'req-start': rid => andamento(rid, 'in_progress', 'Pedido em andamento.')(),
            'req-done': rid => andamento(rid, 'done', 'Pedido concluído.')(),
            'req-export': async rid => {
              baixar(c, await ctx.rpc('export_customer_data', { customer: id, request: rid }));
              await reabrir('Arquivo gerado e pedido concluído.');
            },
            'req-fix': async rid => {
              const ok = await openDialog({
                title: 'Corrigir dados do cliente', submit: 'Salvar',
                body: h`${field('Nome', h`<input name="name" value="${c.name}" maxlength="120" required>`)}${field('E-mail', h`<input name="email" type="email" value="${c.email ?? ''}" maxlength="160">`, 'O telefone identifica o cliente e não muda por aqui. Os pedidos antigos continuam com o nome da época.')}`,
                onSubmit: async f => {
                  const name = String(f.name ?? '').trim(); if (!name) throw new Error('invalid_customer');
                  await ctx.update('customers', { name, email: String(f.email ?? '').trim() || null }, { id });
                },
              });
              if (ok) await reabrir('Dados corrigidos. Marque o pedido como concluído quando terminar.');
            },
            'req-anon': async rid => {
              if (!(await confirmBox(`Apagar nome, telefone e e-mail de ${c.name} e concluir o pedido? Isso não pode ser desfeito.`, { title: 'Anonimizar cliente', ok: 'Anonimizar', danger: true }))) return;
              await ctx.rpc('anonymize_customer', { customer: id, request: rid }); toast('Cliente anonimizado e pedido concluído.'); dlg.__finish(true); await load(); paint();
            },
            'req-reject': async rid => {
              const ok = await openDialog({
                title: 'Recusar o pedido', submit: 'Recusar', danger: true,
                body: h`<p class="muted">Explique o motivo. Ele fica registrado e é o que você vai dizer ao cliente.</p>${field('Motivo', h`<textarea name="note" maxlength="500" rows="4" required></textarea>`)}`,
                onSubmit: async f => {
                  const note = String(f.note ?? '').trim(); if (!note) throw new Error('note_required');
                  await ctx.rpc('update_data_request', { request: rid, status: 'rejected', note });
                },
              });
              if (ok) await reabrir('Pedido recusado.');
            },
          });
        },
      });
    }
    wire(el, { open: detail, 'only-req': () => { onlyReq = !onlyReq; paint(); } });
    el.querySelector('#q').addEventListener('input', debounce(e => { q = e.target.value.trim(); paint(); }, 150));
    return { refresh: async () => { await load(); paint(); }, destroy() { alive = false; } };
  },
};
