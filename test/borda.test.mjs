// Borda · rotinas de operação (expirar pedidos sem confirmação, enviar WhatsApp) e criptografia, contra o banco real em memória.
// Não há mais webhook nem adaptador de pagamento: o pagamento é na entrega ou na retirada (docs/PAGAMENTO-NA-ENTREGA.md).
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { newDb } from './helpers.mjs';
import { world, shop } from './fixtures.mjs';
import { createMockMessenger } from '../edge/_shared/adapters/mock.mjs';
import { runJobs } from '../edge/_shared/jobs.mjs';
import { hmacHex, safeEqual } from '../edge/_shared/crypto.mjs';

let db, w, x, seq = 0, calls;
const BASE = 'https://pedidos.exemplo.com.br';

// Ponte entre a borda e o banco: só o que o service_role pode chamar, com argumentos nomeados.
const rpc = async (fn, args = {}) => {
  calls.push(fn);
  const keys = Object.keys(args);
  const vals = keys.map(k => (args[k] !== null && typeof args[k] === 'object') ? JSON.stringify(args[k]) : args[k]);
  const r = await db.svc(`select public.${fn}(${keys.map((k, i) => `${k} => $${i + 1}`).join(', ')}) as r`, vals);
  return r.rows[0].r;
};

before(async () => {
  db = await newDb();
  w = await world(db, { hours: [0, 1440] });
  x = await shop(db, w);
  await db.as(w.ana, `update public.tenant_settings set public_base_url = $2, accept_mode = 'auto' where tenant_id = $1`, [w.tA, BASE]);
  calls = [];
});
after(() => db.close());

const phone = () => `4197${String(5000000 + (++seq))}`;
const place = async (over = {}) => (await db.anon(`select public.create_order('marmitas-ana', $1::jsonb) as r`, [JSON.stringify({
  modality: 'pickup', customer: { name: 'Cliente Borda', phone: phone() }, items: [{ product_id: x.simple, quantity: 2 }], payment_method: 'pix', ...over })])).rows[0].r;
const statusOf = id => db.scalar(null, `select status from public.orders where id = $1`, [id]);
const approve = async o => db.as(w.ana, `select public.register_payment($1,$2)`, [w.tA, o.order_id]);   // aceite automático: já confirmado; a loja registra o recebimento
const messenger = () => createMockMessenger();
const aged = async (id, interval = '3 hours') => {
  await db.sql(`alter table public.orders disable trigger orders_guard`);
  await db.sql(`update public.orders set created_at = now() - $2::interval where id = $1`, [id, interval]);
  await db.sql(`alter table public.orders enable trigger orders_guard`);
};

// ───────────── criptografia ─────────────
test('HMAC-SHA256 confere com o vetor público da RFC 4231 e a comparação não aceita tamanhos diferentes', async () => {
  assert.equal(await hmacHex('Jefe', 'what do ya want for nothing?'), '5bdcc146bf60754e6a042426089575c75a003f089d2739839dec58b964ec3843');
  assert.equal(safeEqual('abc', 'abc'), true); assert.equal(safeEqual('abc', 'abd'), false);
  assert.equal(safeEqual('abc', 'abcd'), false); assert.equal(safeEqual('abc', undefined), false);
});

test('as funções de borda só existem para o service_role (nem restaurante, nem cliente, nem a internet)', async () => {
  for (const sql of [`select public.expire_unconfirmed_orders(10)`, `select public.claim_outbound_messages(10)`, `select public.anonymize_unconfirmed_customers(7, 100)`]) {
    await assert.rejects(db.as(w.ana, sql), /permission denied/);
    await assert.rejects(db.anon(sql), /permission denied/);
  }
});

// ───────────── rotinas de operação ─────────────
test('pedido sem confirmação: a rotina cancela depois do prazo, uma vez só, e não toca no que a loja já confirmou', async () => {
  await db.as(w.ana, `update public.tenant_settings set accept_mode = 'manual', confirm_expire_minutes = 30 where tenant_id = $1`, [w.tA]);
  const velho = await place(); const novo = await place(); const confirmado = await place();
  await db.as(w.dave, `select public.transition_order($1,$2,'confirmed')`, [w.tA, confirmado.order_id]);
  await aged(velho.order_id, '45 minutes'); await aged(confirmado.order_id, '5 hours');
  const out = await runJobs({ rpc, messengers: {}, limits: { messages: 100 } });
  assert.equal(out.expired, 1); assert.equal(out.errors, 0);
  assert.equal(await statusOf(velho.order_id), 'cancelled');
  assert.equal(await statusOf(novo.order_id), 'pending_confirmation');
  assert.equal(await statusOf(confirmado.order_id), 'confirmed');
  assert.equal((await runJobs({ rpc, messengers: {} })).expired, 0, 'rodar de novo não repete');
  assert.ok(calls.includes('expire_unconfirmed_orders'));
  await db.as(w.ana, `update public.tenant_settings set accept_mode = 'auto', confirm_expire_minutes = 60 where tenant_id = $1`, [w.tA]);
});

test('WhatsApp automático: a rotina envia, registra o resultado e esgota em 3 tentativas', async () => {
  await runJobs({ rpc, messengers: { meta: messenger() }, limits: { messages: 100 } });         // esvazia a fila de testes anteriores
  const api = await db.scalar(w.ana, `select public.set_whatsapp_connection($1,null,'api','(41) 99999-0000','meta','vault:wa/ana')`, [w.tA]);
  await db.as(w.ana, `select public.disable_whatsapp_connection($1,$2)`, [w.tA, api]);
  await db.sql(`update public.whatsapp_connections set is_active = true, status = 'connected' where id = $1`, [api]);
  const o = await place({ customer: { name: 'Zeca Borda', phone: phone() }, consent: { whatsapp: true } }); await approve(o);
  const m = (await db.sql(`select id, to_phone from public.message_logs where order_id = $1 and mode = 'api'`, [o.order_id])).rows[0];
  assert.ok(m);
  const wa = messenger();
  const out = await runJobs({ rpc, messengers: { meta: wa }, limits: { messages: 100 } });
  assert.equal(out.messages_sent, 1);
  assert.equal(wa.sent.length, 1);
  assert.deepEqual([wa.sent[0].to, wa.sent[0].from, wa.sent[0].credentials_ref], [m.to_phone, '5541999990000', 'vault:wa/ana']);
  assert.match(wa.sent[0].body, new RegExp(BASE));
  assert.deepEqual((await db.sql(`select status, provider_message_id from public.message_logs where id = $1`, [m.id])).rows[0], { status: 'sent', provider_message_id: 'mock-wamid-1' });
  assert.equal((await runJobs({ rpc, messengers: { meta: messenger() } })).messages_sent, 0, 'já enviada: não reenvia');

  const o2 = await place({ customer: { name: 'Nina Borda', phone: phone() }, consent: { whatsapp: true } }); await approve(o2);
  const m2 = (await db.sql(`select id from public.message_logs where order_id = $1 and mode = 'api'`, [o2.order_id])).rows[0].id;
  const quebrado = { send: async () => { throw new Error('503 do provedor'); } };
  const results = [];
  for (let i = 0; i < 3; i++) {
    await db.sql(`update public.message_logs set next_attempt_at = now() - interval '1 minute' where id = $1`, [m2]);
    results.push(await runJobs({ rpc, messengers: { meta: quebrado }, limits: { messages: 100 } }));
  }
  assert.deepEqual(results.map(r => [r.messages_retry, r.messages_failed]), [[1, 0], [1, 0], [0, 1]]);
  assert.deepEqual((await db.sql(`select status, attempts from public.message_logs where id = $1`, [m2])).rows[0], { status: 'failed', attempts: 3 });
  const sem = createMockMessenger();
  const o3 = await place({ customer: { name: 'Teca Borda', phone: phone() }, consent: { whatsapp: true } }); await approve(o3);
  const r3 = await runJobs({ rpc, messengers: {}, limits: { messages: 100 } });                 // sem adaptador para «meta»
  assert.equal(r3.messages_retry, 1); assert.equal(sem.sent.length, 0);
});

test('rotina resiliente: falha ao consultar o banco não derruba a execução e é contada', async () => {
  const logs = [];
  const out = await runJobs({ rpc: async () => { throw new Error('banco fora do ar'); }, log: (...a) => logs.push(a) });
  assert.equal(out.errors, 2);                                                                                   // expirar e fila de mensagens
  assert.equal(out.expired + out.messages_sent, 0);
  assert.ok(logs.every(l => l[0] === 'error'));
});
