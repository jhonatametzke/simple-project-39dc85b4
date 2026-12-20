// Auditoria M1 e M2 (migração 0020, refeita na 0023 sem pagamento online) · abuso da vitrine aberta.
// A barreira passou a ser a confirmação da loja: os limites contam pedidos ainda não confirmados.
// M1: 25 pedidos anônimos com 25 telefones inventados foram aceitos e a lista de clientes passou de 29 para 54.
// M2: 3 pedidos pendentes com o telefone da vítima bastavam para ela não conseguir pedir.
// O banco não enxerga a origem da requisição: limite por origem e anti-robô continuam sendo do gateway (ver docs/AUDITORIA.md).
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
const digits = () => `4196${String(3000000 + (++seq))}`;
const body = over => JSON.stringify({ modality: 'pickup', customer: { name: 'Cliente Abuso', phone: digits() }, items: [{ product_id: x.simple, quantity: 1 }], payment_method: 'pix', ...over });
const place = async over => (await db.anon(`select public.create_order('marmitas-ana', $1::jsonb) as r`, [body(over)])).rows[0].r;
const placeStaff = async (uid, over) => (await db.as(uid, `select public.create_order_staff($1,'counter',$2::jsonb) as r`, [w.tA, body(over)])).rows[0].r;
// aprovar = a loja confirma o pedido e registra o recebimento (antes: o provedor aprovava o pagamento)
const approve = async o => { if (await db.scalar(null, `select status = 'pending_confirmation' from public.orders where id = $1`, [o.order_id])) await db.as(w.ana, `select public.transition_order($1,$2,'confirmed')`, [w.tA, o.order_id]); return db.as(w.ana, `select public.register_payment($1,$2)`, [w.tA, o.order_id]); };
const setCap = n => db.as(w.ana, `update public.tenant_settings set storefront_unconfirmed_per_hour = $2 where tenant_id = $1`, [w.tA, n]);
const customerOf = phone => db.sql(`select id, name, anonymized_at from public.customers where tenant_id = $1 and phone like '%' || $2`, [w.tA, phone]).then(r => r.rows[0]);
/** Recua a data de criação de um pedido (só o teste faz isso: a trava de identidade do pedido impede no uso normal). */
async function envelhecer(orderId, intervalo) {
  await db.sql(`alter table public.orders disable trigger orders_guard`);
  await db.sql(`update public.orders set created_at = created_at - $2::interval where id = $1`, [orderId, intervalo]);
  await db.sql(`alter table public.orders enable trigger orders_guard`);
}

test('M1 · teto de pedidos sem confirmação por hora: barra o visitante novo, não quem já teve pedido confirmado nem quem atende, e não deixa cliente fantasma', async () => {
  assert.equal(await db.scalar(null, `select storefront_unconfirmed_per_hour from public.tenant_settings where tenant_id = $1`, [w.tA]), 60, 'padrão generoso');
  // só quem pode mexer nas configurações muda o teto, e dentro de limites sensatos
  assert.equal((await db.as(w.fin, `update public.tenant_settings set storefront_unconfirmed_per_hour = 1 where tenant_id = $1 returning 1`, [w.tA])).rows.length, 0);
  await fails(setCap(0), 'check');
  await fails(setCap(5000), 'check');
  await setCap(4);

  // quem já teve um pedido confirmado nesta loja
  const fiel = digits(); const o1 = await place({ customer: { name: 'Cliente Fiel', phone: fiel } }); await approve(o1);
  assert.ok(await db.scalar(null, `select confirmed_at is not null and paid_at is not null from public.orders where id = $1`, [o1.order_id]));

  // quatro visitantes novos pedem e ninguém confirma: chegam ao teto (o pedido confirmado não conta)
  const novos = []; for (let i = 0; i < 4; i++) { const p = digits(); novos.push((await place({ customer: { name: `Fantasma ${i}`, phone: p } })).order_id); }
  const barrado = digits();
  await fails(place({ customer: { name: 'Mais Um Fantasma', phone: barrado } }), 'storefront_busy');
  assert.equal(await customerOf(barrado), undefined, 'o pedido barrado não deixa cliente cadastrado');

  // quem já teve pedido confirmado aqui continua pedindo; quem atende também (o balcão responde pelo pedido)
  assert.ok((await place({ customer: { name: 'Cliente Fiel', phone: fiel } })).order_id);
  assert.ok((await placeStaff(w.dave, { customer: { name: 'Cliente do Balcão', phone: digits() } })).order_id);

  // o teto vale pela última hora: passada a janela, a loja volta ao normal
  await fails(place({ customer: { name: 'Ainda Barrado', phone: digits() } }), 'storefront_busy');   // 3 fantasmas + o 2º pedido do cliente fiel = teto
  await envelhecer(novos[0], '2 hours'); await envelhecer(novos[1], '2 hours');
  assert.ok((await place({ customer: { name: 'Cliente Novo De Verdade', phone: digits() } })).order_id, 'passada a janela de uma hora, o visitante novo volta a pedir');
  await setCap(60);
});

test('M1 · a enxurrada da auditoria (25 telefones inventados) continua cabendo no padrão, e o teto a corta no limite configurado', async () => {
  const antes = await db.scalar(null, `select count(*)::int from public.customers where tenant_id = $1`, [w.tA]);
  await db.as(w.ana, `update public.tenant_settings set storefront_unconfirmed_per_hour = 10 where tenant_id = $1`, [w.tA]);
  // já existem pedidos sem pagamento na última hora (dos testes anteriores); conta o que falta para o teto
  const ja = await db.scalar(null, `select count(*)::int from public.orders where tenant_id = $1 and channel = 'storefront' and confirmed_at is null and created_at > now() - interval '1 hour'`, [w.tA]);
  let aceitos = 0, barrados = 0;
  for (let i = 0; i < 25; i++) {
    try { await place({ customer: { name: `Inventado ${i}`, phone: digits() } }); aceitos++; }
    catch (e) { assert.match(e.message, /storefront_busy/); barrados++; }
  }
  assert.equal(aceitos, Math.max(0, 10 - ja), 'aceita só até o teto');
  assert.equal(barrados, 25 - aceitos);
  const depois = await db.scalar(null, `select count(*)::int from public.customers where tenant_id = $1`, [w.tA]);
  assert.equal(depois - antes, aceitos, 'a lista de clientes só cresce pelo que foi aceito');
  await setCap(60);
});

test('M2 · o limite por telefone vale só para a vitrine: o dono do telefone consegue pedir por quem atende, e libera quando o atendente limpa o falso', async () => {
  const vitima = digits();
  const falsos = []; for (let i = 0; i < 3; i++) falsos.push(await place({ customer: { name: 'Atacante', phone: vitima } }));
  await fails(place({ customer: { name: 'Vítima Real', phone: vitima } }), 'too_many_pending_orders');   // continua protegendo o telefone contra enxurrada
  // outro telefone não é afetado
  assert.ok((await place({ customer: { name: 'Outra Pessoa', phone: digits() } })).order_id);
  // a vítima liga para a loja: o atendente faz o pedido por ela, sem esbarrar no limite
  const porTelefone = await placeStaff(w.dave, { customer: { name: 'Vítima Real', phone: vitima } });
  assert.equal(porTelefone.status, 'pending_confirmation');
  // e o atendente também pode cancelar os falsos (antes do pagamento), liberando a vitrine
  for (const f of falsos) await db.as(w.dave, `select public.cancel_order($1,$2,'other','pedido falso',null,null)`, [w.tA, f.order_id]);
  assert.ok((await place({ customer: { name: 'Vítima Real', phone: vitima } })).order_id, 'sem os falsos aguardando, a vitrine volta a aceitar');
});

test('M1 · limpeza: anonimiza só cliente que tem pedidos, nenhum nunca confirmado, nenhum em aberto e o último com mais de 7 dias', async () => {
  const mk = async (nome, { pagar = false, cancelar = false, dias = null, dsr = null } = {}) => {
    const p = digits(); const o = await place({ customer: { name: nome, phone: p } });
    if (pagar) await approve(o);
    if (cancelar) await db.anon(`select public.customer_cancel_order($1, 'desisti')`, [await db.scalar(null, `select public_token from public.orders where id = $1`, [o.order_id])]);
    if (dias) await envelhecer(o.order_id, `${dias} days`);
    const c = await customerOf(p);
    if (dsr) await db.as(w.dave, `select public.open_data_request($1,$2,$3)`, [w.tA, c.id, dsr]);
    return c.id;
  };
  const cancelado = await mk('Falso Cancelado', { cancelar: true, dias: 10 });
  const travado = await mk('Falso Pendente', { dias: 10 });
  const pagou = await mk('Pagou Há Tempos', { pagar: true, dias: 10 });
  const recente = await mk('Falso Recente', { cancelar: true });
  const comAcesso = await mk('Pediu Acesso', { cancelar: true, dias: 10, dsr: 'access' });
  const cadastrado = await db.scalar(w.dave, `insert into public.customers (tenant_id, name, phone) values ($1,'Cadastrado Sem Pedido',$2) returning id`, [w.tA, digits()]);

  await fails(db.anon(`select public.anonymize_unconfirmed_customers(7)`), 'permission denied');
  await fails(db.as(w.ana, `select public.anonymize_unconfirmed_customers(7)`), 'permission denied');
  const r = (await db.svc(`select public.anonymize_unconfirmed_customers(7) as r`)).rows[0].r;
  assert.equal(r.anonymized, 2);

  const anon = async id => (await db.sql(`select anonymized_at is not null a, name, phone from public.customers where id = $1`, [id])).rows[0];
  for (const id of [cancelado, travado]) { const c = await anon(id); assert.equal(c.a, true); assert.equal(c.name, 'Cliente anonimizado'); assert.equal(c.phone, null); }
  for (const [nome, id] of [['pagou', pagou], ['recente', recente], ['com pedido de acesso aberto', comAcesso], ['cadastrado sem pedido', cadastrado]]) {
    assert.equal((await anon(id)).a, false, `${nome}: não deveria ser anonimizado`);
  }
  // o pedido antigo perde os dados pessoais e o rastro diz de onde veio
  const snap = await db.scalar(null, `select customer_snapshot::text from public.orders where customer_id = $1 limit 1`, [cancelado]);
  assert.match(snap, /anonymized/); assert.ok(!/Falso Cancelado/.test(snap));
  const log = (await db.sql(`select after from public.audit_logs where action = 'customer_anonymized' and entity_id = $1`, [cancelado])).rows[0];
  assert.equal(log.after.source, 'unpaid_cleanup');
  assert.equal((await db.svc(`select public.anonymize_unconfirmed_customers(7) as r`)).rows[0].r.anonymized, 0, 'rodar de novo não acha mais nada');
});
