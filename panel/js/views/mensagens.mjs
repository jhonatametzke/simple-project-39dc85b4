// Mensagens ao cliente por WhatsApp (modo híbrido): a fila de envio com um toque, os modelos de texto e o histórico.
import { h, raw, setHtml, phoneFmt, hhmm, dmyhm, ago, icon, empty, wire, toast, openDialog, confirmBox, field, badge, debounce } from '../ui.mjs';

export const EVENT = {
  'payment.approved': 'Pagamento aprovado', 'order.confirmed': 'Pedido confirmado', 'order.preparing': 'Pedido em preparo', 'order.ready': 'Pedido pronto',
  'order.out_for_delivery': 'Saiu para entrega', 'order.completed': 'Pedido concluído', 'order.cancelled': 'Pedido cancelado', 'refund.completed': 'Reembolso concluído',
};
const VARS = ['nome', 'numero', 'loja', 'link', 'previsao', 'situacao'];

export default {
  id: 'mensagens', title: 'Mensagens', icon: 'chat',
  when: c => c.tenant && c.can('messaging.manage'),
  async mount(el, ctx, shell) {
    let alive = true, tab = 'fila';
    setHtml(el, h`<div class="tabs" role="tablist"><button role="tab" data-tab="fila" aria-selected="true">Para enviar</button><button role="tab" data-tab="modelos" aria-selected="false">Modelos de texto</button><button role="tab" data-tab="historico" aria-selected="false">Histórico</button></div><div id="body"><div class="skel"></div></div>`);
    const body = () => el.querySelector('#body');

    async function paintFila() {
      const list = await ctx.rpcBranch('pending_messages');
      setHtml(body(), h`<div class="alert info">${icon('phone')}<span class="grow">As mensagens ficam prontas aqui. Toque em <b>Enviar no WhatsApp</b>: o WhatsApp abre com o texto pronto e o número do cliente, e você só confirma o envio.</span></div>
        ${list.length ? h`<div class="cards">${list.map(m => h`<article class="panel"><div class="head"><span class="tk-num">#${m.order_number}</span><b class="grow">${EVENT[m.event] ?? m.event}</b><span class="mono-sm">${ago(m.created_at)}</span></div>
          <div class="addr">${phoneFmt(m.to_phone)}</div><div class="obs" style="white-space:pre-wrap">${m.body}</div>
          <div class="row"><a class="btn primary" href="${m.url}" target="_blank" rel="noopener" data-act="send" data-id="${m.message_id}">${icon('chat')}Enviar no WhatsApp</a><button class="btn" data-act="dismiss" data-id="${m.message_id}">Não enviar</button></div></article>`)}</div>` : empty('Nenhuma mensagem esperando. Elas aparecem quando um pedido muda de etapa.')}`);
      shell.setSub(`${list.length} mensagem(ns) para enviar`);
    }
    async function paintModelos() {
      const list = await ctx.rpc('list_message_templates');
      setHtml(body(), h`<div class="head"><h2>Modelos de texto</h2><span class="muted">Os campos entre {{ }} são trocados por dados do pedido.</span></div>
        <div class="table-wrap"><table class="table"><thead><tr><th>Quando</th><th>Texto</th><th>Situação</th><th></th></tr></thead><tbody>
        ${list.map(t => h`<tr><td><b>${EVENT[t.event] ?? t.event}</b></td><td style="max-width:520px">${t.body}</td><td>${t.active ? badge('Ligado', 'ok') : badge('Desligado')}${t.is_default ? '' : h` ${badge('Personalizado')}`}</td><td class="r"><button class="btn sm" data-act="edit" data-id="${t.event}">${icon('edit')}Editar</button></td></tr>`)}</tbody></table></div>`);
      el.__tpl = list; shell.setSub('Textos enviados ao cliente');
    }
    async function paintHistorico() {
      const rows = await ctx.select('message_logs', { order: [['created_at', 'desc']], limit: 60 });
      const label = { pending: 'Para enviar', sent: 'Enviada', dismissed: 'Descartada', failed: 'Falhou', skipped: 'Ignorada' };
      setHtml(body(), rows.length ? h`<div class="table-wrap"><table class="table"><thead><tr><th>Quando</th><th>Mensagem</th><th>Para</th><th>Situação</th></tr></thead><tbody>${rows.map(m => h`<tr><td class="n">${dmyhm(m.created_at)}</td><td>${EVENT[m.event] ?? m.event}</td><td class="n">${phoneFmt(m.to_phone)}</td><td>${badge(label[m.status] ?? m.status, m.status === 'sent' ? 'ok' : m.status === 'failed' ? 'bad' : '')}${m.skip_reason ? h` <small class="muted">${m.skip_reason}</small>` : ''}</td></tr>`)}</tbody></table></div>` : empty('Nenhuma mensagem ainda.'));
      shell.setSub('Últimas mensagens');
    }
    const paint = () => alive ? (tab === 'fila' ? paintFila() : tab === 'modelos' ? paintModelos() : paintHistorico()) : null;
    await paint();

    const editTemplate = t => openDialog({
      title: EVENT[t.event] ?? t.event, size: 'sm', submit: 'Salvar texto',
      body: h`${field('Texto', h`<textarea name="body" rows="5" maxlength="600" id="tpl-body">${t.body}</textarea>`, `Campos: ${VARS.map(v => `{{${v}}}`).join('  ')}`)}
        <div class="alert info"><span class="grow" id="tpl-prev" style="white-space:pre-wrap">Prévia aparece aqui.</span></div>
        <label class="check"><input type="checkbox" name="active" ${t.active ? raw('checked') : ''}> Enviar esta mensagem</label>
        ${t.is_default ? '' : h`<button type="button" class="btn sm" data-act="reset">Voltar ao texto padrão</button>`}`,
      onOpen: dlg => {
        const prev = debounce(async () => { try { dlg.querySelector('#tpl-prev').textContent = await ctx.rpc('preview_message_template', { body: dlg.querySelector('#tpl-body').value }); } catch { dlg.querySelector('#tpl-prev').textContent = 'Algum campo entre {{ }} não existe.'; } }, 250);
        dlg.querySelector('#tpl-body').addEventListener('input', prev); prev();
        wire(dlg, { reset: async () => { await ctx.rpc('reset_message_template', { event: t.event }); toast('Texto padrão restaurado.'); dlg.__finish(true); } });
      },
      onSubmit: async f => { await ctx.rpc('set_message_template', { event: t.event, body: f.body.trim(), active: f.active }); toast('Texto salvo.'); return true; },
    });

    el.querySelector('.tabs').addEventListener('click', async e => { const b = e.target.closest('[data-tab]'); if (!b) return; tab = b.dataset.tab; el.querySelectorAll('.tabs button').forEach(x => x.setAttribute('aria-selected', String(x === b))); await paint(); });
    wire(el, {
      send: async id => { await ctx.rpc('mark_message_sent', { message: id }); setTimeout(paint, 400); },
      dismiss: async id => { if (await confirmBox('Não enviar esta mensagem ao cliente?', { ok: 'Não enviar' })) { await ctx.rpc('dismiss_message', { message: id }); await paint(); } },
      edit: async ev => { if (await editTemplate(el.__tpl.find(t => t.event === ev))) await paint(); },
    });
    return { refresh: () => tab === 'fila' ? paintFila() : null, destroy() { alive = false; } };
  },
};
