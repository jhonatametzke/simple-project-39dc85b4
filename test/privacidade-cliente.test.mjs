// Auditoria M5 (migração 0021) · o cliente exerce os próprios direitos pela vitrine.
// Antes: não existia função aberta ao cliente para retirar aviso, pedir acesso ou eliminação; só o restaurante fazia isso.
// A prova de identidade continua sendo só o token do pedido (quem tem o link): por isso a vitrine ABRE o pedido e o restaurante decide.
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { newDb } from './helpers.mjs';
import { world, shop } from './fixtures.mjs';

let db, w, x, seq = 0;
const BASE = 'https://pedidos.exemplo.com.br';

before(async () => {
  db = await newDb();
  w = await world(db, { hours: [0, 1440] });
  x = await shop(db, w);
  await db.as(w.ana, `update public.tenant_settings set accept_mode = 'auto', public_base_url = $2 where tenant_id = $1`, [w.tA, BASE]);
});
after(() => db.close());

const fails = (p, re) => assert.rejects(p, e => { assert.match(e.message, new RegExp(re)); return true; });
const phone = () => `4196${String(5000000 + (++seq))}`;
const place = async (over = {}) => (await db.anon(`select public.create_order('marmitas-ana', $1::jsonb) as r`, [JSON.stringify({
  modality: 'pickup', customer: { name: 'Cliente Privacidade', phone: phone() }, items: [{ product_id: x.simple, quantity: 1 }], payment_method: 'pix', ...over })])).rows[0].r;
// aprovar = a loja confirma o pedido e registra o recebimento (antes: o provedor aprovava o pagamento)
const approve = async o => { if (await db.scalar(null, `select status = 'pending_confirmation' from public.orders where id = $1`, [o.order_id])) await db.as(w.ana, `select public.transition_order($1,$2,'confirmed')`, [w.tA, o.order_id]); return db.as(w.ana, `select public.register_payment($1,$2)`, [w.tA, o.order_id]); };
const move = (uid, o, to) => db.as(uid, `select public.transition_order($1,$2,$3)`, [w.tA, o.order_id, to]);
const anon = (fn, ...args) => db.anon(`select public.${fn}(${args.map((_, i) => `$${i + 1}`).join(',')}) as r`, args).then(r => r.rows[0].r);
const rpc = (uid, fn, ...args) => db.as(uid, `select public.${fn}(${args.map((_, i) => `$${i + 1}`).join(',')}) as r`, args).then(r => r.rows[0].r);
const customerOf = o => db.scalar(null, `select customer_id from public.orders where id = $1`, [o.order_id]);
const consents = (c, purpose) => db.sql(`select * from public.customer_consents where customer_id = $1 and purpose = $2 order by granted_at, id`, [c, purpose]).then(r => r.rows);
const requests = c => db.sql(`select * from public.data_subject_requests where customer_id = $1 order by opened_at, id`, [c]).then(r => r.rows);
const msgs = async o => (await db.sql(`select * from public.message_logs where order_id = $1 order by created_at, id`, [o.order_id])).rows;
const notes = async uid => (await rpc(uid, 'my_notifications', w.tA, true, 50)).filter(n => n.type === 'data_request');
const apiMode = async () => {
  const api = await rpc(w.ana, 'set_whatsapp_connection', w.tA, null, 'api', '(41) 99999-0000', 'meta', 'vault:wa/ana');
  await db.sql(`update public.whatsapp_connections set is_active = true, status = 'connected' where id = $1`, [api]);   // a verificação é da rotina de borda
};

test('aviso de privacidade e «meus dados»: identificam a loja, mostram só o que é daquela pessoa e não vazam contato', async () => {
  await db.sql(`update public.tenants set legal_name = 'Ana Souza Alimentos LTDA' where id = $1`, [w.tA]);
  await db.as(w.ana, `update public.tenant_settings set retention_months = 12, contact_phone = '41999990000' where tenant_id = $1`, [w.tA]);
  const versao = await db.scalar(null, `select app.policy_version()`);
  const aviso = await anon('privacy_notice', 'marmitas-ana');
  assert.equal(aviso.policy_version, versao);
  assert.equal(aviso.legal_name, 'Ana Souza Alimentos LTDA');
  assert.equal(aviso.retention_months, 12);
  assert.ok(aviso.name && aviso.phone, 'a loja se identifica e dá um contato');
  assert.equal(await anon('privacy_notice', 'loja-que-nao-existe'), null);

  const o = await place({ customer: { name: 'Fulana de Tal Silva', phone: '41999887766', email: 'titular.secreto@exemplo.com' }, consent: { whatsapp: true } });
  const eu = await anon('my_privacy', o.public_token);
  assert.equal(eu.policy_version, versao);
  assert.equal(eu.anonymized, false);
  assert.equal(eu.phone_hint, '•••• 7766');
  assert.equal(eu.consents.whatsapp.active, true, 'marcou no pedido');
  assert.equal(eu.consents.marketing.active, false, 'não marcou');
  assert.deepEqual(eu.requests, []);
  const texto = JSON.stringify(eu);
  for (const segredo of ['Fulana', 'Silva', 'titular.secreto', '99887766', 'Rua']) assert.ok(!texto.includes(segredo), `«${segredo}» não pode aparecer em «meus dados»`);

  await fails(anon('my_privacy', 'token-que-nao-existe'), 'order_not_found');
  await fails(anon('my_privacy', o.public_token.slice(0, 20)), 'order_not_found');           // token parcial não serve
  // o visitante continua sem ler tabela alguma
  for (const t of ['customer_consents', 'data_subject_requests', 'customers']) await fails(db.anon(`select 1 from public.${t}`), 'permission denied');
});

test('retirar e dar de novo o aviso e as promoções: histórico de inclusão, versão do servidor, só os dois propósitos', async () => {
  const o = await place({ customer: { name: 'Cliente Consentimento', phone: phone() }, consent: { whatsapp: true } });
  const c = await customerOf(o);
  assert.equal((await consents(c, 'whatsapp')).length, 1);

  const r1 = await anon('my_set_consent', o.public_token, 'whatsapp', false);
  assert.equal(r1.consents.whatsapp.active, false);
  let ws = await consents(c, 'whatsapp');
  assert.equal(ws.length, 1); assert.ok(ws[0].revoked_at, 'a retirada grava a data na mesma linha: o aceite original fica');
  assert.equal((await anon('my_set_consent', o.public_token, 'whatsapp', false)).consents.whatsapp.active, false, 'retirar de novo não quebra');

  const r2 = await anon('my_set_consent', o.public_token, 'whatsapp', true);
  assert.equal(r2.consents.whatsapp.active, true);
  ws = await consents(c, 'whatsapp');
  assert.equal(ws.length, 2, 'dar de novo é uma linha nova, não reabre a antiga');
  assert.equal(ws[1].source, 'storefront'); assert.equal(ws[1].revoked_at, null);
  assert.equal(ws[1].policy_version, await db.scalar(null, `select app.policy_version()`), 'a versão vem do servidor');
  await anon('my_set_consent', o.public_token, 'whatsapp', true);
  assert.equal((await consents(c, 'whatsapp')).length, 2, 'aceitar de novo o que já está ativo não duplica');

  const pm = await anon('my_set_consent', o.public_token, 'marketing', true);
  assert.equal(pm.consents.marketing.active, true);

  await fails(anon('my_set_consent', o.public_token, 'order_processing', false), 'invalid_purpose');       // o pedido em si não é escolha da vitrine
  await fails(anon('my_set_consent', o.public_token, 'qualquer', true), 'invalid_purpose');
  await fails(anon('my_set_consent', o.public_token, 'marketing', null), 'invalid_value');
  await fails(anon('my_set_consent', 'token-que-nao-existe', 'marketing', true), 'order_not_found');
  assert.ok((await consents(c, 'order_processing')).every(k => !k.revoked_at), 'o tratamento do pedido segue intacto');

  // a mudança deixa rastro, sem valores pessoais
  const rastro = (await db.sql(`select action, actor_id from public.audit_logs where entity_type = 'customer_consents' and entity_id = $1`, [ws[1].id])).rows;
  assert.ok(rastro.length >= 1 && rastro.every(a => a.actor_id === null), 'ação do visitante fica no registro, sem usuário');

  // trava contra enchente de registros (o histórico é só de inclusão)
  const o2 = await place({ customer: { name: 'Cliente Enchente', phone: phone() } });
  // dar e retirar em sequência: o 11º «dar» da hora é barrado; todas as retiradas passam, inclusive com o teto já atingido
  let barrouEm = null, msg = '';
  for (let i = 0; i < 30 && barrouEm === null; i++) { try { await anon('my_set_consent', o2.public_token, 'marketing', i % 2 === 0); } catch (e) { barrouEm = i; msg = e.message; } }
  assert.match(msg, /too_many_changes/);
  assert.equal(barrouEm, 20, 'dez registros por hora; a retirada do número 19 (teto já cheio) não foi barrada');
  const hist = await consents(await customerOf(o2), 'marketing');
  assert.equal(hist.length, 10);
  assert.ok(hist.every(k => k.revoked_at), 'a sequência terminou com tudo retirado: a retirada do teto cheio valeu');
});

test('retirar o aviso por WhatsApp de verdade: cancela o que já estava na fila e o seguinte, e o aviso automático traz o caminho para parar', async () => {
  await apiMode();
  const o = await place({ customer: { name: 'Quer Parar', phone: phone() }, consent: { whatsapp: true } }); await approve(o);
  const [m1] = await msgs(o);
  assert.equal(m1.status, 'queued'); assert.equal(m1.mode, 'api');
  assert.ok(m1.body.endsWith(`Para não receber mais estes avisos: ${BASE}/marmitas-ana/pedido/${o.public_token}/privacidade`), 'o aviso diz como parar de receber');

  await anon('my_set_consent', o.public_token, 'whatsapp', false);
  const [m1b] = await msgs(o);
  assert.equal(m1b.status, 'skipped'); assert.equal(m1b.skip_reason, 'no_consent');
  const lote = (await db.svc(`select public.claim_outbound_messages(50) as r`)).rows[0].r;
  assert.ok(!lote.some(j => j.message_id === m1.id), 'o que estava na fila não sai mais');

  await move(w.kai, o, 'preparing'); await move(w.kai, o, 'ready');
  const ready = (await msgs(o)).find(m => m.event === 'order.ready');
  assert.equal(ready.status, 'skipped'); assert.equal(ready.skip_reason, 'no_consent');

  // quem atende também cancela a fila ao retirar (revoke_consent da 0019 passou a fazer isso)
  const o2 = await place({ customer: { name: 'Retirado Pelo Balcão', phone: phone() }, consent: { whatsapp: true } }); await approve(o2);
  assert.equal((await msgs(o2))[0].status, 'queued');
  assert.equal(await rpc(w.dave, 'revoke_consent', w.tA, await customerOf(o2), 'whatsapp'), true);
  assert.equal((await msgs(o2))[0].skip_reason, 'no_consent');

  // dar o aviso de novo vale para os próximos
  await anon('my_set_consent', o.public_token, 'whatsapp', true);
  await move(w.dave, o, 'out_for_delivery').catch(() => {});                           // retirada: só interessa que há um próximo evento
  await move(w.dave, o, 'completed');
  const done = (await msgs(o)).find(m => m.event === 'order.completed');
  assert.equal(done?.status, 'queued', 'depois de aceitar de novo, volta a receber');
});

test('pedido de titular pelo cliente: abre, avisa o restaurante, não duplica e fecha por qualquer caminho', async () => {
  const o = await place({ customer: { name: 'Titular Pedinte', phone: phone() } });
  const c = await customerOf(o);
  const a = await anon('my_open_request', o.public_token, 'access', 'Quero saber o que vocês têm de mim.');
  assert.equal(a.already_open, false);
  const [row] = await requests(c);
  assert.equal(row.id, a.id); assert.equal(row.type, 'access'); assert.equal(row.status, 'open');
  assert.match(row.note, /^Pedido feito pelo próprio cliente na vitrine\.\nQuero saber/, 'a origem fica marcada e o texto dele não se perde');

  const dup = await anon('my_open_request', o.public_token, 'access');
  assert.equal(dup.already_open, true); assert.equal(dup.id, a.id);
  assert.equal((await requests(c)).length, 1, 'pedir de novo o mesmo tipo em aberto não cria outro');
  const del = await anon('my_open_request', o.public_token, 'deletion');
  assert.equal(del.already_open, false);

  await fails(anon('my_open_request', o.public_token, 'tudo'), 'invalid_type');
  await fails(anon('my_open_request', o.public_token, 'correction', 'x'.repeat(501)), 'invalid_note');
  await fails(anon('my_open_request', 'token-que-nao-existe', 'access'), 'order_not_found');

  // o restaurante é avisado (quem pode atender titulares), e a cozinha não
  const titulos = (await notes(w.dave)).map(n => n.title);
  assert.equal(titulos.length, 2);
  assert.ok(titulos.every(t => /Pedido do cliente/.test(t) && !/Titular Pedinte/.test(t)), 'o aviso não leva o nome do cliente');
  assert.deepEqual(await notes(w.kai), []);
  assert.equal((await notes(w.bob).catch(() => [])).length, 0, 'o outro restaurante não vê');

  // o cliente acompanha o andamento sem ver as anotações do restaurante
  await rpc(w.dave, 'update_data_request', w.tA, a.id, 'in_progress', 'conferi o telefone, está certo');
  const vis = await anon('my_privacy', o.public_token);
  assert.deepEqual(vis.requests.map(r => [r.type, r.status]).sort(), [['access', 'in_progress'], ['deletion', 'open']]);
  assert.ok(!JSON.stringify(vis).includes('conferi'), 'a nota interna não vai para o cliente');

  // fechar por exportar resolve o aviso; fechar por anonimizar resolve o outro
  await rpc(w.dave, 'export_customer_data', w.tA, c, a.id);
  assert.equal((await notes(w.dave)).length, 1);
  await rpc(w.ana, 'update_data_request', w.tA, del.id, 'in_progress', null);
  await rpc(w.ana, 'anonymize_customer', w.tA, c, del.id);
  assert.deepEqual(await notes(w.dave), [], 'sem pedido aberto, sem aviso');
  assert.deepEqual((await requests(c)).map(r => r.status), ['done', 'done']);

  // depois de anonimizado, a pessoa não escolhe mais nada por aquele link
  const fim = await anon('my_privacy', o.public_token);
  assert.equal(fim.anonymized, true); assert.equal(fim.phone_hint, null);
  await fails(anon('my_set_consent', o.public_token, 'marketing', true), 'customer_anonymized');
  await fails(anon('my_open_request', o.public_token, 'access'), 'customer_anonymized');
});

test('pedido de titular: teto por dia e isolamento entre restaurantes', async () => {
  const o = await place({ customer: { name: 'Cliente Insistente', phone: phone() } });
  const c = await customerOf(o);
  for (let i = 0; i < 5; i++) {                                    // abre e fecha cinco vezes no mesmo dia
    const r = await anon('my_open_request', o.public_token, 'portability');
    await rpc(w.dave, 'update_data_request', w.tA, r.id, 'rejected', 'teste do teto');
  }
  await fails(anon('my_open_request', o.public_token, 'portability'), 'too_many_requests');
  assert.equal((await requests(c)).length, 5);
  assert.equal(await db.scalar(w.bob, `select count(*)::int from public.data_subject_requests`), 0, 'o outro restaurante não lê');
  assert.ok((await db.sql(`select count(*)::int n from public.data_subject_requests`)).rows[0].n >= 5);
});
