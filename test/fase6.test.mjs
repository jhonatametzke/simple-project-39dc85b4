// Fase 6 · WhatsApp híbrido (botão/link e fila automática) e avisos internos
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { newDb } from './helpers.mjs';
import { world, shop } from './fixtures.mjs';

let db, w, x, seq = 0, conn;
const ADDR = { street: 'Rua das Flores', number: '45', district: 'Centro', city: 'Curitiba', state: 'PR' };
const BASE = 'https://pedidos.exemplo.com.br';

before(async () => {
  db = await newDb();
  w = await world(db, { hours: [0, 1440] });
  x = await shop(db, w);
  await db.as(w.ana, `update public.tenant_settings set public_base_url = $2 where tenant_id = $1`, [w.tA, BASE]);
  await db.as(w.ana, `update public.tenant_settings set modalities_enabled = array['delivery','pickup','dine_in'] where tenant_id = $1`, [w.tA]);
});
after(() => db.close());

const fails = (p, re) => assert.rejects(p, e => { assert.match(e.message, new RegExp(re)); return true; });
const phone = () => `4196${String(4000000 + (++seq))}`;
const place = async (over = {}) => (await db.anon(`select public.create_order('marmitas-ana', $1::jsonb) as r`, [JSON.stringify({
  modality: 'pickup', customer: { name: 'Maria das Dores', phone: phone() }, items: [{ product_id: x.simple, quantity: 2 }], payment_method: 'pix', ...over })])).rows[0].r;
// aprovar = a loja confirma o pedido e registra o recebimento (antes: o provedor aprovava o pagamento)
const approve = async o => { if (await db.scalar(null, `select status = 'pending_confirmation' from public.orders where id = $1`, [o.order_id])) await db.as(w.ana, `select public.transition_order($1,$2,'confirmed')`, [w.tA, o.order_id]); return db.as(w.ana, `select public.register_payment($1,$2)`, [w.tA, o.order_id]); };
const move = (uid, o, to) => db.as(uid, `select public.transition_order($1,$2,$3)`, [w.tA, o.order_id, to]);
const rpc = (uid, fn, ...args) => db.as(uid, `select public.${fn}(${args.map((_, i) => `$${i + 1}`).join(',')}) as r`, args).then(r => r.rows[0].r);
const msgs = async (o, where = '') => (await db.sql(`select * from public.message_logs where order_id = $1 ${where} order by created_at, id`, [o.order_id])).rows;
const events = async o => (await msgs(o)).map(m => m.event);
const setConn = (uid, mode = 'link', branch = null, extra = []) => rpc(uid, 'set_whatsapp_connection', w.tA, branch, mode, '(41) 99999-0000', ...extra);
const accept = (mode) => db.as(w.ana, `update public.tenant_settings set accept_mode = $2 where tenant_id = $1`, [w.tA, mode]);
const notes = async (uid, open = true) => rpc(uid, 'my_notifications', w.tA, open, 50);

test('conexão do WhatsApp: só quem gerencia mensagens; um número ativo por vez; segredo só por referência', async () => {
  await fails(setConn(w.dave), 'forbidden');
  await fails(setConn(w.kai), 'forbidden');
  await fails(setConn(w.bob), 'forbidden');
  await fails(rpc(w.ana, 'set_whatsapp_connection', w.tA, null, 'telepatia', '41999990000'), 'invalid_mode');
  await fails(rpc(w.ana, 'set_whatsapp_connection', w.tA, null, 'link', '123'), 'invalid_phone');
  await fails(setConn(w.ana, 'api'), 'provider_required');
  await fails(setConn(w.ana, 'api', null, ['meta', 'sk_live_segredo_direto']), 'check');            // não aceita o segredo, só a referência
  conn = await setConn(w.erin);                                                                       // gerente configura
  const row = (await db.sql(`select * from public.whatsapp_connections where id = $1`, [conn])).rows[0];
  assert.equal(row.phone, '5541999990000'); assert.equal(row.mode, 'link'); assert.equal(row.status, 'connected'); assert.equal(row.is_active, true);
  const api = await setConn(w.ana, 'api', null, ['meta', 'vault:wa/marmitas-ana']);                   // substitui a anterior
  assert.equal(await db.scalar(null, `select is_active from public.whatsapp_connections where id = $1`, [conn]), false);
  assert.equal(await db.scalar(null, `select status from public.whatsapp_connections where id = $1`, [api]), 'pending', 'api só conecta depois de verificada');
  assert.equal(await db.scalar(null, `select count(*)::int from public.whatsapp_connections where tenant_id = $1 and is_active`, [w.tA]), 1);
  await fails(db.as(w.ana, `select credentials_ref from public.whatsapp_connections`), 'permission denied');
  assert.equal(await db.scalar(w.ana, `select count(*)::int from public.whatsapp_connections`), 2);
  assert.equal(await db.scalar(w.dave, `select count(*)::int from public.whatsapp_connections`), 0);
  assert.equal(await db.scalar(w.bob, `select count(*)::int from public.whatsapp_connections`), 0);
  await fails(db.as(w.ana, `insert into public.whatsapp_connections (tenant_id, phone) values ($1,'5541999990000')`, [w.tA]), 'permission denied');
  await fails(rpc(w.dave, 'disable_whatsapp_connection', w.tA, api), 'forbidden');
  await rpc(w.ana, 'disable_whatsapp_connection', w.tA, api);
  const trail = JSON.stringify((await db.sql(`select * from public.audit_logs where entity_type = 'whatsapp_connections'`)).rows);
  assert.ok(!trail.includes('vault:wa') && !trail.includes('5541999990000'), 'a auditoria da conexão não guarda número nem referência');
});

test('sem conexão ativa nenhuma mensagem é criada', async () => {
  const o = await place(); await approve(o);
  assert.deepEqual(await msgs(o), []);
});

test('modo link: os avisos nascem dos ganchos, com texto montado e sem repetir', async () => {
  await setConn(w.ana);
  const o = await place({ customer: { name: 'Maria das Dores', phone: '41988887777' } }); await approve(o);        // a loja confirma e registra o recebimento
  assert.deepEqual(await events(o), ['order.received', 'order.confirmed']);             // a loja confirma à mão: o cliente recebe «recebemos» e depois «confirmado»
  const m = (await msgs(o)).find(r => r.event === 'order.confirmed');
  assert.equal(m.mode, 'link'); assert.equal(m.status, 'queued'); assert.equal(m.to_phone, '5541988887777');
  assert.match(m.body, /^Olá, Maria! Seu pedido #\d+ na Marmitas da Ana foi confirmado/);
  assert.ok(m.body.includes(`${BASE}/marmitas-ana/pedido/${o.public_token}`), 'link completo de acompanhamento');
  assert.match(m.body, /Previsão: \d\d:\d\d\./);
  await move(w.kai, o, 'preparing');
  assert.deepEqual(await events(o), ['order.received', 'order.confirmed'], '«em preparo» fica desligado por padrão');
  await move(w.kai, o, 'ready');
  await move(w.dave, o, 'completed');
  assert.deepEqual(await events(o), ['order.received', 'order.confirmed', 'order.ready', 'order.completed']);
  const bodies = (await msgs(o)).map(r => r.body);
  assert.match(bodies[0], /Recebemos o seu pedido #\d+/);
  assert.match(bodies[2], /Aguardando retirada/); assert.match(bodies[3], /Retirado\. Obrigado por pedir na Marmitas da Ana, Maria!/);
});

test('delivery: pedido que volta para «Pronto» (T9) não gera aviso repetido; presencial no balcão não recebe aviso', async () => {
  const d = await place({ modality: 'delivery', address: ADDR }); await approve(d); await move(w.kai, d, 'preparing'); await move(w.kai, d, 'ready');
  const did = await db.scalar(null, `select id from public.deliveries where order_id = $1`, [d.order_id]);
  const drv = await db.scalar(w.erin, `insert into public.delivery_drivers (tenant_id, name) values ($1,'Zé') returning id`, [w.tA]);
  await rpc(w.erin, 'assign_driver', w.tA, did, drv); await rpc(w.erin, 'delivery_depart', w.tA, did);
  await rpc(w.erin, 'report_delivery_problem', w.tA, did, 'vehicle', 'moto quebrou');
  await rpc(w.erin, 'resolve_delivery_problem', w.tA, did, 'reassign', 'outro assume');                  // T9: volta para «Pronto»
  await rpc(w.erin, 'assign_driver', w.tA, did, drv); await rpc(w.erin, 'delivery_depart', w.tA, did);   // sai de novo
  assert.deepEqual(await events(d), ['order.received', 'order.confirmed', 'order.ready', 'order.out_for_delivery']);
  assert.match((await msgs(d)).find(m => m.event === 'order.ready').body, /Aguardando entregador/);
  assert.match((await msgs(d)).find(m => m.event === 'order.out_for_delivery').body, /Saiu para entrega/);
  const counter = (await db.as(w.dave, `select public.create_order_staff($1,'counter',$2::jsonb) as r`, [w.tA, JSON.stringify({
    modality: 'dine_in', customer: { name: 'Mesa 2', phone: phone() }, items: [{ product_id: x.simple, quantity: 1 }] })])).rows[0].r;
  await approve(counter); await move(w.kai, counter, 'preparing'); await move(w.kai, counter, 'ready');
  assert.deepEqual(await msgs(counter), []);
});

test('botão do WhatsApp: lista, link com o texto codificado, marcar como enviada ou descartar', async () => {
  const o = await place({ customer: { name: 'Zeca Pagodinho', phone: '41977776666' } }); await approve(o);
  const list = await rpc(w.dave, 'pending_messages', w.tA, null);
  const mine = list.find(i => i.order_id === o.order_id);
  assert.ok(mine && mine.order_number === o.display_number);
  assert.ok(mine.url.startsWith('https://wa.me/5541977776666?text='));
  assert.equal(decodeURIComponent(mine.url.split('?text=')[1]), mine.body, 'o texto codificado volta ao original, com acento e emoji');
  assert.ok(!mine.url.includes(' ') && !mine.url.includes('\n'));
  assert.deepEqual(await rpc(w.kai, 'pending_messages', w.tA, null), [], 'cozinha não vê as mensagens');
  assert.deepEqual(await rpc(w.bob, 'pending_messages', w.tA, null), []);
  await fails(rpc(w.kai, 'mark_message_sent', w.tA, mine.message_id), 'forbidden');
  await fails(rpc(w.bob, 'mark_message_sent', w.tA, mine.message_id), 'forbidden');
  await rpc(w.dave, 'mark_message_sent', w.tA, mine.message_id);
  const row = (await db.sql(`select status, sent_by, sent_at from public.message_logs where id = $1`, [mine.message_id])).rows[0];
  assert.equal(row.status, 'sent'); assert.equal(row.sent_by, w.dave); assert.ok(row.sent_at);
  assert.ok(!(await rpc(w.dave, 'pending_messages', w.tA, null)).some(i => i.message_id === mine.message_id));
  await fails(rpc(w.dave, 'mark_message_sent', w.tA, mine.message_id), 'message_not_pending');
  await move(w.kai, o, 'preparing'); await move(w.kai, o, 'ready');
  const ready = (await rpc(w.dave, 'pending_messages', w.tA, null)).find(i => i.order_id === o.order_id && i.event === 'order.ready');
  await rpc(w.erin, 'dismiss_message', w.tA, ready.message_id);
  assert.deepEqual(((await db.sql(`select status, skip_reason from public.message_logs where id = $1`, [ready.message_id])).rows[0]), { status: 'skipped', skip_reason: 'dismissed_by_staff' });
});

test('o registro de mensagens é protegido: sem escrita direta, sem exclusão, identidade imutável', async () => {
  const o = await place(); await approve(o);
  const id = (await msgs(o))[0].id;
  await fails(db.as(w.ana, `update public.message_logs set status = 'sent' where id = $1`, [id]), 'permission denied');
  await fails(db.as(w.ana, `delete from public.message_logs`), 'permission denied');
  await fails(db.svc(`update public.message_logs set status = 'sent', sent_at = now() where id = $1`, [id]), 'message_log_via_function_only');
  await fails(db.sql(`delete from public.message_logs where id = $1`, [id]), 'message_log_delete_forbidden');
  await fails(db.sql(`update public.message_logs set event = 'order.ready' where id = $1`, [id]), 'message_log_identity_immutable');
  await fails(db.sql(`update public.message_logs set status = 'sent' where id = $1`, [id]), 'check');                 // «enviada» exige a data do envio
});

test('modelos: variáveis validadas, personalizar, desligar, religar, voltar ao padrão e prévia', async () => {
  const tpl = (uid, ev, body, active = true) => rpc(uid, 'set_message_template', w.tA, ev, body, active);
  await fails(tpl(w.dave, 'order.ready', 'Seu pedido está pronto!'), 'forbidden');
  await fails(tpl(w.ana, 'order.ready', 'Oi {{cpf}}, seu pedido está pronto'), 'template_invalid_placeholder');
  await fails(tpl(w.ana, 'order.ready', 'Oi {{nome, seu pedido está pronto'), 'template_invalid_placeholder');
  await fails(tpl(w.ana, 'order.inventado', 'texto qualquer'), 'check');
  await fails(tpl(w.ana, 'order.ready', 'ab'), 'check');
  await tpl(w.ana, 'order.ready', 'Ei {{ nome }}! O #{{numero}} está pronto. {{situacao}}');
  const o = await place({ customer: { name: 'Joana Prado', phone: phone() } }); await approve(o);
  await move(w.kai, o, 'preparing'); await move(w.kai, o, 'ready');
  assert.match((await msgs(o, `and event = 'order.ready'`))[0].body, /^Ei Joana! O #\d+ está pronto\. Aguardando retirada$/);
  await tpl(w.ana, 'order.completed', null, false);                                                    // desliga mantendo o texto padrão
  await move(w.dave, o, 'completed');
  assert.ok(!(await events(o)).includes('order.completed'));
  await tpl(w.ana, 'order.preparing', null, true);                                                     // liga o que vem desligado
  const p = await place(); await approve(p); await move(w.kai, p, 'preparing');
  assert.ok((await events(p)).includes('order.preparing'));
  const list = await rpc(w.erin, 'list_message_templates', w.tA);
  assert.equal(list.length, 8);
  assert.equal(list.find(t => t.event === 'order.ready').is_default, false);
  assert.equal(list.find(t => t.event === 'order.completed').active, false);
  assert.equal(list.find(t => t.event === 'order.out_for_delivery').is_default, true);
  assert.equal((await rpc(w.dave, 'list_message_templates', w.tA)).length, 8, 'atendente vê os modelos que vai enviar');
  await fails(rpc(w.kai, 'list_message_templates', w.tA), 'forbidden');
  const prev = await rpc(w.ana, 'preview_message_template', w.tA, 'Oi {{nome}}, #{{numero}} às {{previsao}}: {{link}}');
  assert.equal(prev, `Oi Maria, #123 às 19:30: ${BASE}/marmitas-ana/pedido/exemplo`);
  await fails(rpc(w.dave, 'preview_message_template', w.tA, 'x {{nome}}'), 'forbidden');
  await rpc(w.ana, 'reset_message_template', w.tA, 'order.ready'); await rpc(w.ana, 'reset_message_template', w.tA, 'order.completed'); await rpc(w.ana, 'reset_message_template', w.tA, 'order.preparing');
  assert.equal((await rpc(w.ana, 'list_message_templates', w.tA)).filter(t => !t.is_default).length, 0);
  await fails(rpc(w.dave, 'reset_message_template', w.tA, 'order.ready'), 'forbidden');
});

test('o nome digitado pelo cliente nunca vira variável do modelo', async () => {
  const o = await place({ customer: { name: '{{link}}{{numero}} Hacker', phone: phone() } }); await approve(o);
  const body = (await msgs(o))[0].body;
  assert.ok(body.startsWith('Olá, {{link}}{{numero}}!'), body);
  assert.ok(body.includes('{{link}}{{numero}}'), 'o texto do nome fica literal');
  assert.ok(!body.split('!')[0].includes(BASE), 'nada foi substituído dentro do nome');
});

test('cancelamento e devolução: o cliente é avisado do cancelamento; a devolução registrada pela loja avisa uma vez', async () => {
  const semReceber = await place(); await rpc(w.dave, 'cancel_order', w.tA, semReceber.order_id, 'motivo', 'desistiu', 'full', null);
  assert.deepEqual(await events(semReceber), ['order.received', 'order.cancelled'], 'nada foi recebido: avisa o cancelamento e não fala em devolução');
  const o = await place(); await approve(o);
  await rpc(w.dave, 'cancel_order', w.tA, o.order_id, 'motivo', 'falta de insumo', 'full', null);
  assert.deepEqual((await events(o)).sort(), ['order.cancelled', 'order.confirmed', 'order.received', 'refund.completed'].sort());   // as duas últimas saem na mesma transação: a ordem entre elas não importa
  assert.match((await msgs(o, `and event = 'refund.completed'`))[0].body, /registrou a devolução do valor do pedido #\d+/);
  assert.match((await msgs(o, `and event = 'order.cancelled'`))[0].body, /a loja combina a devolução com você/);
});

test('modo api: só envia com consentimento e endereço público; fila com tentativas e falha final', async () => {
  const api = await setConn(w.ana, 'api', null, ['meta', 'vault:wa/ana']);
  await rpc(w.ana, 'disable_whatsapp_connection', w.tA, api);
  await db.sql(`update public.whatsapp_connections set is_active = true, status = 'connected' where id = $1`, [api]);   // verificação feita pela rotina de borda (simulada)
  await fails(db.as(w.ana, `select public.report_whatsapp_verification($1,true)`, [api]), 'permission denied');
  const sem = await place({ customer: { name: 'Sem Aceite', phone: phone() } }); await approve(sem);
  const semMsg = (await msgs(sem))[0];
  assert.equal(semMsg.status, 'skipped'); assert.equal(semMsg.skip_reason, 'no_consent');
  const com = await place({ customer: { name: 'Com Aceite', phone: phone() }, consent: { whatsapp: true } }); await approve(com);
  const m = (await msgs(com))[0];
  assert.equal(m.status, 'queued'); assert.equal(m.mode, 'api');
  assert.equal(await db.scalar(null, `select count(*)::int from public.customer_consents where customer_id = $1 and purpose = 'whatsapp' and revoked_at is null`, [m.customer_id]), 1);
  await db.as(w.ana, `update public.tenant_settings set public_base_url = null where tenant_id = $1`, [w.tA]);
  const semUrl = await place({ customer: { name: 'Sem Url', phone: phone() }, consent: { whatsapp: true } }); await approve(semUrl);
  assert.equal((await msgs(semUrl))[0].skip_reason, 'public_url_missing');
  await db.as(w.ana, `update public.tenant_settings set public_base_url = $2 where tenant_id = $1`, [w.tA, BASE]);
  // a fila do provedor é só da rotina de envio
  await fails(db.as(w.ana, `select public.claim_outbound_messages(10)`), 'permission denied');
  await fails(db.anon(`select public.claim_outbound_messages(10)`), 'permission denied');
  const batch = (await db.svc(`select public.claim_outbound_messages(10) as r`)).rows[0].r;
  const job = batch.find(b => b.message_id === m.id);
  assert.equal(job.provider, 'meta'); assert.equal(job.credentials_ref, 'vault:wa/ana'); assert.equal(job.attempt, 1); assert.equal(job.from_phone, '5541999990000');
  assert.ok(!batch.some(b => b.message_id === semMsg.id), 'mensagem pulada não entra na fila do provedor');
  assert.deepEqual((await db.svc(`select public.claim_outbound_messages(10) as r`)).rows[0].r.filter(b => b.message_id === m.id), [], 'já reservada: só volta depois do prazo');
  assert.equal((await db.svc(`select public.report_message_result($1,false,null,'timeout') as r`, [m.id])).rows[0].r, 'retry');
  for (const expected of ['retry', 'failed']) {
    await db.sql(`update public.message_logs set next_attempt_at = now() - interval '1 minute' where id = $1`, [m.id]);
    await db.svc(`select public.claim_outbound_messages(10)`);
    assert.equal((await db.svc(`select public.report_message_result($1,false,null,'erro do provedor') as r`, [m.id])).rows[0].r, expected);
  }
  const failed = (await db.sql(`select status, attempts, last_error from public.message_logs where id = $1`, [m.id])).rows[0];
  assert.deepEqual(failed, { status: 'failed', attempts: 3, last_error: 'erro do provedor' });
  const nt = (await notes(w.dave)).find(n => n.type === 'message_failed');
  assert.ok(nt && /não saiu pelo WhatsApp/.test(nt.title));
  // sucesso numa nova mensagem
  const ok = await place({ customer: { name: 'Vai Dar Certo', phone: phone() }, consent: { whatsapp: true } }); await approve(ok);
  const id2 = (await msgs(ok))[0].id;
  await db.svc(`select public.claim_outbound_messages(10)`);
  assert.equal((await db.svc(`select public.report_message_result($1,true,'wamid.123') as r`, [id2])).rows[0].r, 'sent');
  assert.deepEqual(((await db.sql(`select status, provider_message_id from public.message_logs where id = $1`, [id2])).rows[0]), { status: 'sent', provider_message_id: 'wamid.123' });
  assert.equal((await db.svc(`select public.report_message_result($1,true) as r`, [id2])).rows[0].r, 'ignored', 'resultado repetido não reescreve');
  // cliente que revoga o consentimento deixa de receber
  await db.sql(`update public.customer_consents set revoked_at = now() where customer_id = $1 and purpose = 'whatsapp'`, [m.customer_id]);
  await move(w.kai, com, 'preparing'); await move(w.kai, com, 'ready');
  assert.equal((await msgs(com, `and event = 'order.ready'`))[0].skip_reason, 'no_consent');
  await db.sql(`update public.whatsapp_connections set is_active = false where id = $1`, [api]);
});

test('LGPD: anonimizar o cliente apaga telefone e texto das mensagens e cancela as que estavam na fila', async () => {
  await setConn(w.ana);
  const o = await place({ customer: { name: 'Titular Anônimo', phone: '41955554444' } }); await approve(o);
  await move(w.kai, o, 'preparing'); await move(w.kai, o, 'ready');
  const sent = (await msgs(o))[0];
  await rpc(w.dave, 'mark_message_sent', w.tA, sent.id);
  const cust = (await msgs(o))[0].customer_id;
  await rpc(w.ana, 'anonymize_customer', w.tA, cust);
  const rows = await msgs(o);
  assert.ok(rows.every(r => r.to_phone === null && r.body === null), 'telefone e texto removidos');
  assert.equal(rows.find(r => r.id === sent.id).status, 'sent', 'o fato de ter havido aviso fica');
  assert.equal(rows.find(r => r.event === 'order.ready').status, 'skipped');
  assert.equal(rows.find(r => r.event === 'order.ready').skip_reason, 'anonymized');
  assert.ok(!JSON.stringify(rows).includes('41955554444') && !JSON.stringify(rows).includes('Titular'));
  assert.deepEqual((await rpc(w.dave, 'pending_messages', w.tA, null)).filter(i => i.order_id === o.order_id), []);
});

test('avisos internos: pedido aguardando confirmação aparece só para quem confirma e some quando é confirmado ou cancelado', async () => {
  await accept('manual');
  const o = await place();
  const n = (await notes(w.dave)).find(i => i.ref_id === o.order_id);
  assert.ok(n); assert.equal(n.type, 'accept_pending'); assert.match(n.title, /^Pedido #\d+ aguardando confirmação$/); assert.equal(n.read, false);
  assert.ok((await notes(w.erin)).some(i => i.ref_id === o.order_id));
  for (const uid of [w.kai, w.lia, w.fin, w.bob]) assert.ok(!(await notes(uid)).some(i => i.ref_id === o.order_id), 'aviso chegou a quem não devia');
  assert.equal(await db.scalar(w.kai, `select count(*)::int from public.notifications`), 0);
  assert.equal(await db.scalar(w.bob, `select count(*)::int from public.notifications`), 0);
  assert.equal(await rpc(w.dave, 'mark_notifications_read', w.tA, [n.id]), 1);
  assert.equal(await rpc(w.dave, 'mark_notifications_read', w.tA, [n.id]), 0, 'marcar de novo não duplica');
  assert.equal(await rpc(w.kai, 'mark_notifications_read', w.tA, [n.id]), 0, 'quem não vê o aviso não consegue marcá-lo');
  assert.equal((await notes(w.dave)).find(i => i.id === n.id).read, true);
  assert.equal((await notes(w.erin)).find(i => i.id === n.id).read, false, 'a leitura é de cada pessoa');
  await move(w.dave, o, 'confirmed');
  assert.ok(!(await notes(w.dave)).some(i => i.ref_id === o.order_id), 'resolvido ao aceitar');
  assert.ok((await notes(w.dave, false)).some(i => i.ref_id === o.order_id && i.resolved));
  const naoConfirmado = await place();                                           // cancelado pela loja (ou pela rotina do prazo): o aviso também some
  assert.ok((await notes(w.dave)).some(i => i.ref_id === naoConfirmado.order_id));
  await rpc(w.dave, 'cancel_order', w.tA, naoConfirmado.order_id, 'motivo', 'sem retorno do cliente', 'full', null);
  assert.ok(!(await notes(w.dave)).some(i => i.ref_id === naoConfirmado.order_id), 'resolvido ao cancelar');
  await accept('auto');
  const auto = await place();
  assert.ok(!(await notes(w.dave, false)).some(i => i.ref_id === auto.order_id), 'aceite automático não precisa de aviso');
});

test('avisos internos: problema na entrega vai para quem atribui; some quando resolvido', async () => {
  const d = await place({ modality: 'delivery', address: ADDR }); await approve(d); await move(w.kai, d, 'preparing'); await move(w.kai, d, 'ready');
  const did = await db.scalar(null, `select id from public.deliveries where order_id = $1`, [d.order_id]);
  const drv = await db.scalar(w.erin, `insert into public.delivery_drivers (tenant_id, name, user_id) values ($1,'Lia',$2) returning id`, [w.tA, w.lia]);
  await rpc(w.erin, 'assign_driver', w.tA, did, drv); await rpc(w.erin, 'delivery_depart', w.tA, did);
  await rpc(w.lia, 'report_delivery_problem', w.tA, did, 'customer_absent', 'ninguém atendeu');
  const n = (await notes(w.erin)).find(i => i.ref_id === did);
  assert.ok(n); assert.equal(n.type, 'delivery_problem'); assert.equal(n.severity, 'critical');
  assert.ok(!(await notes(w.dave)).some(i => i.ref_id === did), 'atendente não resolve problema de entrega');
  assert.ok(!(await notes(w.lia)).some(i => i.ref_id === did));
  assert.ok(!JSON.stringify(n).includes('ninguém atendeu'), 'o aviso não carrega o relato');
  await rpc(w.erin, 'resolve_delivery_problem', w.tA, did, 'retry', 'tentar de novo');
  assert.ok(!(await notes(w.erin)).some(i => i.ref_id === did));
  await rpc(w.lia, 'report_delivery_problem', w.tA, did, 'customer_absent', 'de novo ninguém atendeu');
  assert.equal((await notes(w.erin)).filter(i => i.ref_id === did).length, 1, 'novo problema, novo aviso');
});

test('ISOLAMENTO Fase 6: outro restaurante, cozinha e visitante não leem mensagens, modelos nem avisos', async () => {
  await rpc(w.ana, 'set_message_template', w.tA, 'order.ready', 'Pronto, {{nome}}!', true);
  for (const t of ['message_logs', 'message_templates', 'whatsapp_connections', 'notifications']) {
    assert.equal(await db.scalar(w.bob, `select count(*)::int from public.${t}`), 0, `Bob leu ${t} do restaurante A`);
    assert.equal(await db.scalar(w.kai, `select count(*)::int from public.${t}`), 0, `a cozinha leu ${t}`);
    assert.equal(await db.scalar(w.lia, `select count(*)::int from public.${t}`), 0, `o entregador leu ${t}`);
    await fails(db.anon(`select * from public.${t}`), 'permission denied');
  }
  assert.ok(await db.scalar(w.dave, `select count(*)::int from public.message_logs`) > 0);
  assert.equal(await db.scalar(w.dave, `select count(*)::int from public.whatsapp_connections`), 0, 'atendente não vê a conexão');
  await fails(db.as(w.bob, `select public.set_message_template($1,'order.ready','texto de invasor',true)`, [w.tA]), 'forbidden');
  await fails(db.anon(`select public.pending_messages($1,null)`, [w.tA]), 'permission denied');
  assert.equal(await db.scalar(null, `select count(*)::int from public.message_templates where tenant_id = $1 and body like '%invasor%'`, [w.tA]), 0);
  // o restaurante B tem os próprios modelos e avisos, separados
  await db.sql(`select 1`);
  assert.deepEqual(await rpc(w.bob, 'my_notifications', w.tB, true, 50), []);
  assert.deepEqual(await rpc(w.bob, 'my_notifications', w.tA, true, 50), [], 'Bob não enxerga avisos do restaurante A');
});
