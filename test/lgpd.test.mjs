// Auditoria M3 e M4 (migração 0019) · LGPD: consentimento que serve de prova e contato do cliente só para quem precisa.
// M3: antes, quem tinha customers.write editava data, origem e versão do aceite e reabria/fechava pedido de titular sem rastro.
// M4: antes, o financeiro (orders.read) lia telefone, e-mail e endereço de todo cliente.
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { newDb } from './helpers.mjs';
import { world, shop } from './fixtures.mjs';

let db, w, x, seq = 0;

before(async () => {
  db = await newDb();
  w = await world(db, { hours: [0, 1440] });
  x = await shop(db, w);
});
after(() => db.close());

const fails = (p, re) => assert.rejects(p, e => { assert.match(e.message, new RegExp(re)); return true; });
const phone = () => `4197${String(7000000 + (++seq))}`;
const customer = async (name = 'Cliente LGPD') => db.scalar(w.dave, `insert into public.customers (tenant_id, name, phone) values ($1,$2,$3) returning id`, [w.tA, name, phone()]);
const rpc = (uid, fn, ...args) => db.as(uid, `select public.${fn}(${args.map((_, i) => `$${i + 1}`).join(',')}) as r`, args).then(r => r.rows[0].r);
const consents = c => db.sql(`select * from public.customer_consents where customer_id = $1 order by granted_at, purpose`, [c]).then(r => r.rows);
const audit = (tipo, id) => db.sql(`select action, actor_id, actor_type, after from public.audit_logs where entity_type = $1 and entity_id = $2 order by at`, [tipo, id]).then(r => r.rows);

/** Procura o texto em TODA coluna (tabela ou visão) que o papel `authenticated` pode ler, nas linhas que o usuário enxerga. Devolve onde achou. */
async function ondeAparece(uid, texto) {
  const cols = (await db.sql(`
    select c.relname as t, a.attname as col from pg_class c join pg_attribute a on a.attrelid = c.oid
     where c.relnamespace = 'public'::regnamespace and c.relkind in ('r', 'v') and a.attnum > 0 and not a.attisdropped
       and has_column_privilege('authenticated', c.oid, a.attnum, 'select') order by 1, a.attnum`)).rows;
  const porTabela = new Map();
  for (const { t, col } of cols) porTabela.set(t, [...(porTabela.get(t) ?? []), col]);
  const achou = [];
  for (const [t, cs] of porTabela) {
    const cond = cs.map(c => `x."${c}"::text like '%' || $1 || '%'`).join(' or ');
    const n = await db.scalar(uid, `select count(*)::int from public.${t} x where ${cond}`, [texto]).catch(() => 0);   // sem acesso = não achou
    if (n > 0) achou.push(t);
  }
  return achou;
}

// ───────────── M3 · consentimentos ─────────────

test('M3 · consentimento: ninguém grava direto; o servidor define data e versão da política, mesmo que o navegador mande outra', async () => {
  const r = (await db.anon(`select public.create_order('marmitas-ana', $1::jsonb) as r`, [JSON.stringify({
    modality: 'pickup', customer: { name: 'Cliente Forjado', phone: phone() }, items: [{ product_id: x.simple, quantity: 1 }], payment_method: 'pix',
    consent: { marketing: true, whatsapp: true }, policy_version: 'versao-forjada-pelo-navegador' })])).rows[0].r;
  const c = await db.scalar(null, `select customer_id from public.orders where id = $1`, [r.order_id]);
  const versao = await db.scalar(null, `select app.policy_version()`);
  const rows = await consents(c);
  assert.deepEqual(rows.map(k => k.purpose).sort(), ['marketing', 'order_processing', 'whatsapp']);
  for (const k of rows) {
    assert.equal(k.policy_version, versao, 'a versão vem do servidor, não do navegador');
    assert.equal(k.source, 'storefront');
    assert.ok(Date.now() - new Date(k.granted_at).getTime() < 120000, 'a data do aceite é a do servidor');
  }
  // quem tem customers.write também não grava direto (nem o dono)
  for (const uid of [w.dave, w.ana]) {
    await fails(db.as(uid, `insert into public.customer_consents (tenant_id, customer_id, purpose) values ($1,$2,'marketing')`, [w.tA, c]), 'permission denied');
    await fails(db.as(uid, `update public.customer_consents set revoked_at = now() where customer_id = $1`, [c]), 'permission denied');
    await fails(db.as(uid, `update public.customer_consents set granted_at = granted_at - interval '30 days' where customer_id = $1`, [c]), 'permission denied');
    await fails(db.as(uid, `delete from public.customer_consents where customer_id = $1`, [c]), 'permission denied');
  }
});

test('M3 · consentimento: a linha não é adulterável nem por quem tem acesso ao banco; revogar vale uma vez só', async () => {
  const c = await customer();
  const id = await rpc(w.dave, 'record_consent', w.tA, c, 'marketing');
  assert.ok(id);
  assert.equal(await rpc(w.dave, 'record_consent', w.tA, c, 'marketing'), id, 'conceder de novo devolve o mesmo aceite');
  const antes = (await consents(c))[0];
  assert.equal(antes.source, 'staff');
  assert.equal(antes.policy_version, await db.scalar(null, `select app.policy_version()`));

  // travas do próprio banco (valem até para o administrador do banco)
  for (const set of [`granted_at = granted_at - interval '1 day'`, `source = 'import'`, `policy_version = 'outra'`, `purpose = 'whatsapp'`]) {
    await fails(db.sql(`update public.customer_consents set ${set} where id = $1`, [id]), 'consent_immutable');
  }
  await fails(db.sql(`delete from public.customer_consents where id = $1`, [id]), 'consent_immutable');

  assert.equal(await rpc(w.dave, 'revoke_consent', w.tA, c, 'marketing'), true);
  assert.equal(await rpc(w.dave, 'revoke_consent', w.tA, c, 'marketing'), false, 'sem aceite ativo não há o que revogar');
  const depois = (await consents(c))[0];
  assert.ok(depois.revoked_at, 'a revogação fica registrada na própria linha, com o histórico do aceite');
  assert.equal(new Date(depois.granted_at).getTime(), new Date(antes.granted_at).getTime());
  await fails(db.sql(`update public.customer_consents set revoked_at = null where id = $1`, [id]), 'consent_immutable');
  await fails(db.sql(`update public.customer_consents set revoked_at = revoked_at + interval '1 day' where id = $1`, [id]), 'consent_immutable');

  const novo = await rpc(w.dave, 'record_consent', w.tA, c, 'marketing');           // dar de novo depois de revogar cria outra linha
  assert.notEqual(novo, id);
  assert.equal((await consents(c)).length, 2);
});

test('M3 · funções de consentimento e de pedido de titular: permissão, restaurante certo e valores válidos', async () => {
  const c = await customer();
  for (const [nome, uid] of [['financeiro', w.fin], ['cozinha', w.kai], ['entregador', w.lia], ['outro restaurante', w.bob]]) {
    await fails(rpc(uid, 'record_consent', w.tA, c, 'marketing'), 'forbidden');
    await fails(rpc(uid, 'revoke_consent', w.tA, c, 'marketing'), 'forbidden');
    await fails(rpc(uid, 'open_data_request', w.tA, c, 'access'), 'forbidden');
  }
  await fails(db.anon(`select public.record_consent($1,$2,'marketing')`, [w.tA, c]), 'permission denied');
  await fails(db.anon(`select public.open_data_request($1,$2,'access')`, [w.tA, c]), 'permission denied');
  await fails(rpc(w.dave, 'record_consent', w.tA, c, 'spam'), 'invalid_purpose');
  await fails(db.as(w.dave, `select public.record_consent($1,$2,'marketing','storefront')`, [w.tA, c]), 'invalid_source');   // só a vitrine registra «storefront»
  await fails(rpc(w.dave, 'record_consent', w.tA, '00000000-0000-0000-0000-000000000000', 'marketing'), 'customer_not_found');
  const deOutro = await db.scalar(w.bob, `insert into public.customers (tenant_id, name) values ($1,'Do Outro') returning id`, [w.tB]);
  await fails(rpc(w.dave, 'record_consent', w.tA, deOutro, 'marketing'), 'customer_not_found');   // cliente de outro restaurante
  await fails(rpc(w.dave, 'open_data_request', w.tA, c, 'fofoca'), 'invalid_type');
});

// ───────────── M3 · pedidos de titulares ─────────────

test('M3 · pedido de titular: nasce aberto, só anda para frente, fechado é final, eliminação só fecha anonimizando', async () => {
  const c = await customer('Titular Teste');
  const id = await rpc(w.dave, 'open_data_request', w.tA, c, 'correction', '  corrigir o nome  ');
  const abre = (await db.sql(`select status, closed_at, handled_by, note, opened_at from public.data_subject_requests where id = $1`, [id])).rows[0];
  assert.deepEqual([abre.status, abre.closed_at, abre.handled_by, abre.note], ['open', null, null, 'corrigir o nome']);

  // ninguém mexe direto
  await fails(db.as(w.dave, `update public.data_subject_requests set status = 'done', closed_at = now() where id = $1`, [id]), 'permission denied');
  await fails(db.as(w.ana, `insert into public.data_subject_requests (tenant_id, customer_id, type) values ($1,$2,'access')`, [w.tA, c]), 'permission denied');

  await rpc(w.dave, 'update_data_request', w.tA, id, 'in_progress');
  assert.equal(await db.scalar(null, `select handled_by from public.data_subject_requests where id = $1`, [id]), w.dave);
  await fails(db.sql(`update public.data_subject_requests set status = 'open' where id = $1`, [id]), 'request_status_backwards');
  await fails(db.sql(`update public.data_subject_requests set type = 'access' where id = $1`, [id]), 'request_immutable');
  await fails(db.sql(`update public.data_subject_requests set customer_id = $2 where id = $1`, [id, await customer()]), 'request_immutable');
  await fails(db.sql(`update public.data_subject_requests set opened_at = opened_at - interval '9 days' where id = $1`, [id]), 'request_immutable');

  await fails(rpc(w.dave, 'update_data_request', w.tA, id, 'rejected'), 'note_required');                 // recusa precisa de justificativa
  await fails(rpc(w.dave, 'update_data_request', w.tA, id, 'qualquer'), 'invalid_status');
  await fails(rpc(w.fin, 'update_data_request', w.tA, id, 'done'), 'forbidden');
  await fails(rpc(w.bob, 'update_data_request', w.tA, id, 'done'), 'forbidden');
  await rpc(w.erin, 'update_data_request', w.tA, id, 'rejected', 'dado já está correto');
  const fecha = (await db.sql(`select status, closed_at, handled_by, note from public.data_subject_requests where id = $1`, [id])).rows[0];
  assert.deepEqual([fecha.status, fecha.closed_at !== null, fecha.handled_by, fecha.note], ['rejected', true, w.erin, 'corrigir o nome\ndado já está correto'],
    'a justificativa entra depois do texto do pedido, que não se perde');

  // fechado é final: nem pela função nem por quem tem acesso ao banco
  await fails(rpc(w.dave, 'update_data_request', w.tA, id, 'done'), 'request_closed');
  await fails(db.sql(`update public.data_subject_requests set status = 'in_progress', closed_at = null where id = $1`, [id]), 'request_closed|check');
  await fails(db.sql(`update public.data_subject_requests set note = 'reescrita' where id = $1`, [id]), 'request_closed');
  await fails(db.sql(`delete from public.data_subject_requests where id = $1`, [id]), 'request_immutable');

  // eliminação: concluir «à mão» seria dizer que apagou sem apagar
  const del = await rpc(w.dave, 'open_data_request', w.tA, c, 'deletion');
  await fails(rpc(w.dave, 'update_data_request', w.tA, del, 'done'), 'use_anonymize');
  await rpc(w.erin, 'anonymize_customer', w.tA, c, del);
  assert.equal(await db.scalar(null, `select status from public.data_subject_requests where id = $1`, [del]), 'done');
  // acesso/correção/portabilidade podem ser concluídos por quem atendeu
  const acc = await rpc(w.dave, 'open_data_request', w.tA, await customer(), 'access');
  await rpc(w.dave, 'update_data_request', w.tA, acc, 'done');
  assert.equal(await db.scalar(null, `select status from public.data_subject_requests where id = $1`, [acc]), 'done');
});

test('M3 · auditoria: cada aceite, revogação e andamento de pedido de titular deixa rastro (quem e o que mudou, sem os valores)', async () => {
  const c = await customer('Rastro Teste');
  const id = await rpc(w.dave, 'record_consent', w.tA, c, 'whatsapp');
  await rpc(w.dave, 'revoke_consent', w.tA, c, 'whatsapp');
  const a = await audit('customer_consents', id);
  assert.deepEqual(a.map(r => r.action), ['insert', 'update']);
  assert.ok(a.every(r => r.actor_id === w.dave && r.actor_type === 'user'));
  assert.deepEqual(a[1].after.changed_fields, ['revoked_at']);

  const req = await rpc(w.erin, 'open_data_request', w.tA, c, 'portability');
  await rpc(w.erin, 'update_data_request', w.tA, req, 'in_progress');
  await rpc(w.erin, 'update_data_request', w.tA, req, 'done');
  const b = await audit('data_subject_requests', req);
  assert.deepEqual(b.map(r => r.action), ['insert', 'update', 'update']);
  assert.ok(b.every(r => r.actor_id === w.erin));
  assert.ok(b[1].after.changed_fields.includes('status') && b[2].after.changed_fields.includes('closed_at'));

  // a auditoria não guarda dado pessoal
  const vaza = await db.scalar(null, `select count(*)::int from public.audit_logs where entity_type in ('customer_consents','data_subject_requests') and (before::text like '%Rastro%' or after::text like '%Rastro%')`);
  assert.equal(vaza, 0);
});

// ───────────── M4 · contato do cliente ─────────────

test('M4 · financeiro e cozinha leem o pedido sem telefone completo, e-mail nem endereço; quem atende e quem entrega continuam vendo tudo', async () => {
  const FONE = '988887777', EMAIL = 'maria.souza@exemplo.com', RUA = 'Rua das Flores Secretas';
  const o = (await db.anon(`select public.create_order('marmitas-ana', $1::jsonb) as r`, [JSON.stringify({
    modality: 'delivery', customer: { name: 'Maria Souza', phone: `41${FONE}`, email: EMAIL },
    address: { street: RUA, number: '10', district: 'Centro', city: 'Curitiba', state: 'PR', postal_code: '80000000' },
    items: [{ product_id: x.simple, quantity: 1 }], payment_method: 'pix', consent: { whatsapp: true } })])).rows[0].r;
  const ver = (uid, col = 'customer_snapshot, address_snapshot') => db.as(uid, `select ${col} from public.orders_visible where id = $1`, [o.order_id]).then(r => r.rows[0]);

  // quem atende (customers.read) e o dono veem o contato inteiro
  for (const uid of [w.dave, w.erin, w.ana]) {
    const v = await ver(uid);
    assert.equal(v.customer_snapshot.email, EMAIL);
    assert.match(v.customer_snapshot.phone, new RegExp(FONE));
    assert.equal(v.address_snapshot.street, RUA);
    assert.equal(v.customer_snapshot.masked, undefined);
  }
  // o financeiro vê nome, final do telefone e a região; nada além
  const f = await ver(w.fin);
  assert.deepEqual(f.customer_snapshot, { name: 'Maria Souza', phone: '•••• 7777', masked: true });
  assert.deepEqual(f.address_snapshot, { zone: 'Centro', masked: true });
  // ele continua vendo o que precisa para conciliar: valor, status, forma de pagamento
  const fin = await ver(w.fin, 'status, total_cents, display_number, payment_reference');
  assert.equal(fin.total_cents, o.total_cents);

  // nem pela tabela: as colunas de contato não são legíveis, com nenhum papel
  for (const uid of [w.dave, w.ana, w.fin]) {
    await fails(db.as(uid, `select customer_snapshot from public.orders`), 'permission denied');
    await fails(db.as(uid, `select address_snapshot from public.orders`), 'permission denied');
    await fails(db.as(uid, `select * from public.orders`), 'permission denied');
  }
  // a visão respeita a mesma regra de linhas da tabela: outro restaurante e quem não lê pedidos não veem nada, e o visitante não entra
  for (const uid of [w.dave, w.erin, w.ana, w.fin, w.kai, w.lia, w.bob]) {
    const dela = await db.scalar(uid, `select count(*)::int from public.orders_visible`);
    const tabela = await db.scalar(uid, `select count(*)::int from public.orders`);
    assert.equal(dela, tabela, 'a visão mostra exatamente as linhas que a política da tabela deixa ler');
  }
  assert.equal(await db.scalar(w.bob, `select count(*)::int from public.orders_visible`), 0);
  assert.equal(await db.scalar(w.kai, `select count(*)::int from public.orders_visible`), 0);
  await fails(db.anon(`select count(*) from public.orders_visible`), 'permission denied');

  // varredura de TODA coluna que cada papel lê (tabelas e visões): o contato do cliente não aparece para financeiro nem cozinha
  for (const [nome, uid] of [['financeiro', w.fin], ['cozinha', w.kai]]) {
    for (const [o2, texto] of [['telefone', FONE], ['e-mail', EMAIL], ['endereço', RUA]]) {
      assert.deepEqual(await ondeAparece(uid, texto), [], `${o2} do cliente apareceu em coluna legível pelo papel ${nome}`);
    }
  }
  // e continua aparecendo para quem atende (a varredura enxerga de verdade)
  assert.ok((await ondeAparece(w.dave, FONE)).length > 0);
});

test('M4 · máscara: pedido sem endereço e cliente sem telefone não quebram; o telefone aparece só pelo final', async () => {
  assert.equal(await db.scalar(null, `select app.mask_phone('(41) 98888-7777')`), '•••• 7777');
  assert.equal(await db.scalar(null, `select app.mask_phone('5541988887777')`), '•••• 7777');
  assert.equal(await db.scalar(null, `select app.mask_phone(null)`), null);
  assert.equal(await db.scalar(null, `select app.mask_phone('')`), null);
  const o = (await db.anon(`select public.create_order('marmitas-ana', $1::jsonb) as r`, [JSON.stringify({
    modality: 'pickup', customer: { name: 'Sem Endereco', phone: phone() }, items: [{ product_id: x.simple, quantity: 1 }], payment_method: 'pix' })])).rows[0].r;
  const f = (await db.as(w.fin, `select customer_snapshot, address_snapshot from public.orders_visible where id = $1`, [o.order_id])).rows[0];
  assert.equal(f.address_snapshot, null, 'retirada: sem endereço, continua sem endereço');
  assert.equal(f.customer_snapshot.masked, true);
  assert.match(f.customer_snapshot.phone, /^•••• \d{4}$/);
  // permissão que decide é customers.read ou deliveries.read, não o papel pelo nome
  assert.equal(await db.scalar(w.dave, `select app.can_see_contact($1, null)`, [w.tA]), true);
  assert.equal(await db.scalar(w.lia, `select app.can_see_contact($1, null)`, [w.tA]), true);
  assert.equal(await db.scalar(w.fin, `select app.can_see_contact($1, null)`, [w.tA]), false);
  assert.equal(await db.scalar(w.kai, `select app.can_see_contact($1, null)`, [w.tA]), false);
  assert.equal(await db.scalar(w.bob, `select app.can_see_contact($1, null)`, [w.tA]), false);
});
