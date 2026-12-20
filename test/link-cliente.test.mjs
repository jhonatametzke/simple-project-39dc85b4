// Auditoria A1 · o link do cliente (orders.public_token) não pode ser lido por quem só lê pedidos.
// Antes: o financeiro lia o token, usava a rota aberta customer_cancel_order e cancelava com reembolso sem ter orders.cancel.
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { newDb } from './helpers.mjs';
import { world, shop } from './fixtures.mjs';

let db, w, x, seq = 0;
const BASE = 'https://pedidos.exemplo.com.br';
const SECRETS = ['public_token', 'checkout_token'];

before(async () => {
  db = await newDb();
  w = await world(db, { hours: [0, 1440] });
  x = await shop(db, w);
  await db.as(w.ana, `update public.tenant_settings set public_base_url = $2, accept_mode = 'auto' where tenant_id = $1`, [w.tA, BASE]);
  await db.as(w.ana, `select public.set_whatsapp_connection($1, null, 'link', '(41) 99999-0000')`, [w.tA]);   // sem conexão ativa nenhuma mensagem é gerada
});
after(() => db.close());

const fails = (p, re) => assert.rejects(p, e => { assert.match(e.message, new RegExp(re)); return true; });
const phone = () => `4197${String(5000000 + (++seq))}`;
const place = async (over = {}) => (await db.anon(`select public.create_order('marmitas-ana', $1::jsonb) as r`, [JSON.stringify({
  modality: 'pickup', customer: { name: 'Cliente do Link', phone: phone() }, items: [{ product_id: x.simple, quantity: 1 }], payment_method: 'pix',
  consent: { whatsapp: true }, ...over })])).rows[0].r;
// aprovar = a loja confirma o pedido e registra o recebimento (antes: o provedor aprovava o pagamento)
const approve = async o => { if (await db.scalar(null, `select status = 'pending_confirmation' from public.orders where id = $1`, [o.order_id])) await db.as(w.ana, `select public.transition_order($1,$2,'confirmed')`, [w.tA, o.order_id]); return db.as(w.ana, `select public.register_payment($1,$2)`, [w.tA, o.order_id]); };
const link = (uid, tenant, order) => db.as(uid, `select public.order_customer_link($1,$2) as r`, [tenant, order]).then(r => r.rows[0].r);

/** Procura o texto em TODA coluna que o papel `authenticated` pode ler, nas linhas que o usuário enxerga (RLS). Devolve onde achou. */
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
    const n = await db.scalar(uid, `select count(*)::int from public.${t} x where ${cond}`, [texto]).catch(() => 0);   // sem acesso à tabela = não achou
    if (n > 0) achou.push(t);
  }
  return achou;
}

test('o ataque da auditoria: o financeiro não lê o token (coluna nem mensagem) e portanto não cancela pela rota do cliente', async () => {
  const o = await place();                                    // aceite automático: já confirmado, sem nada recebido
  assert.equal(await db.scalar(null, `select status from public.orders where id = $1`, [o.order_id]), 'confirmed');
  assert.ok((await db.sql(`select count(*)::int c from public.message_logs where order_id = $1 and body like '%' || $2 || '%'`, [o.order_id, o.public_token])).rows[0].c > 0,
    'pré-condição: a mensagem ao cliente guarda o link com o token');

  for (const col of SECRETS) {
    await fails(db.as(w.fin, `select ${col} from public.orders where id = $1`, [o.order_id]), 'permission denied');
    await fails(db.as(w.dave, `select ${col} from public.orders where id = $1`, [o.order_id]), 'permission denied');
  }
  await fails(db.as(w.fin, `select * from public.orders`), 'permission denied');
  assert.equal(await db.scalar(w.fin, `select status from public.orders where id = $1`, [o.order_id]), 'confirmed', 'o resto do pedido continua legível');
  assert.equal(await db.scalar(w.fin, `select count(*)::int from public.message_logs`), 0, 'o texto das mensagens (com o link) não é do financeiro');

  for (const [nome, uid] of [['financeiro', w.fin], ['cozinha', w.kai], ['entregador', w.lia]]) {
    assert.deepEqual(await ondeAparece(uid, o.public_token), [], `o token apareceu em coluna legível pelo ${nome}`);
  }
  await fails(db.as(w.fin, `select public.cancel_order($1,$2,'other','tentativa',null,null)`, [w.tA, o.order_id]), 'forbidden');
  assert.equal(await db.scalar(null, `select status from public.orders where id = $1`, [o.order_id]), 'confirmed', 'o pedido segue de pé');

  // quem opera pedidos continua vendo o texto das mensagens; e o cliente continua cancelando pelo link dele
  assert.ok(await db.scalar(w.dave, `select count(*)::int from public.message_logs`) > 0);
  assert.ok(await db.scalar(w.erin, `select count(*)::int from public.message_logs`) > 0);
  const c = (await db.anon(`select public.customer_cancel_order($1,'mudei de ideia') as r`, [o.public_token])).rows[0].r;
  assert.equal(c.status, 'cancelled');
});

test('colunas legíveis de orders: a tabela não entrega tokens nem contato; a visão entrega as colunas que o painel usa', async () => {
  const CONTATO = ['customer_snapshot', 'address_snapshot'];                      // só pela visão orders_visible (migração 0019)
  const colunas = async rel => (await db.sql(`select attname from pg_attribute where attrelid = $1::regclass and attnum > 0 and not attisdropped order by attnum`, [rel])).rows.map(r => r.attname);
  const todas = await colunas('public.orders');
  const legiveis = (await db.sql(`select attname from pg_attribute where attrelid = 'public.orders'::regclass and attnum > 0 and not attisdropped
                                   and has_column_privilege('authenticated', 'public.orders', attname, 'select') order by attnum`)).rows.map(r => r.attname);
  assert.deepEqual(legiveis, todas.filter(c => !SECRETS.includes(c) && !CONTATO.includes(c)),
    'coluna nova em orders precisa de GRANT próprio e de entrar na visão orders_visible; tokens e contato ficam de fora da tabela');
  const visao = await colunas('public.orders_visible');
  assert.deepEqual(visao, todas.filter(c => !SECRETS.includes(c)), 'a visão tem as colunas da tabela, menos os tokens');
  const api = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '..', 'panel', 'js', 'api.mjs'), 'utf8');
  const doPainel = api.match(/SAFE\s*=\s*\{[\s\S]*?\borders:\s*'([^']+)'/)?.[1].split(',');
  assert.deepEqual(doPainel, visao, 'a lista SAFE.orders do painel tem de ser igual ao que a visão entrega');
  for (const col of SECRETS) assert.equal(await db.scalar(null, `select has_column_privilege('anon', 'public.orders', $1, 'select')`, [col]), false);
});

test('order_customer_link: só quem opera pedidos (orders.update), com o link certo e registro na auditoria', async () => {
  const o = await place(); await approve(o);
  for (const [nome, uid] of [['atendente', w.dave], ['gerente', w.erin], ['dono', w.ana]]) {
    const r = await link(uid, w.tA, o.order_id);
    assert.equal(r.token, o.public_token, nome);
    assert.equal(r.url, `${BASE}/marmitas-ana/pedido/${o.public_token}`, nome);
  }
  const visto = (await db.anon(`select public.track_order($1) as t`, [(await link(w.dave, w.tA, o.order_id)).token])).rows[0].t;
  assert.equal(visto.number, o.display_number, 'o token devolvido abre o acompanhamento do cliente');

  for (const [nome, uid] of [['financeiro', w.fin], ['cozinha', w.kai], ['entregador', w.lia], ['dono de outro restaurante', w.bob]]) {
    await fails(link(uid, w.tA, o.order_id), 'forbidden');
    assert.ok(nome);
  }
  await fails(link(w.dave, w.tA, '00000000-0000-0000-0000-000000000000'), 'forbidden');     // pedido que não existe: mesma resposta, sem pista
  await fails(db.anon(`select public.order_customer_link($1,$2)`, [w.tA, o.order_id]), 'permission denied');

  const reg = (await db.sql(`select actor_type, actor_id from public.audit_logs where action = 'customer_link' and entity_type = 'orders' and entity_id = $1 order by at`, [o.order_id])).rows;
  assert.equal(reg.length, 4, 'cada pedido de link fica registrado (3 primeiros + 1 do atendente)');
  assert.ok(reg.every(r => r.actor_type === 'user') && reg[0].actor_id === w.dave && reg[1].actor_id === w.erin && reg[2].actor_id === w.ana);

  await db.as(w.ana, `update public.tenant_settings set public_base_url = null where tenant_id = $1`, [w.tA]);
  const sem = await link(w.dave, w.tA, o.order_id);
  assert.equal(sem.url, null, 'sem endereço público da loja não há link completo');
  assert.equal(sem.token, o.public_token);
  await db.as(w.ana, `update public.tenant_settings set public_base_url = $2 where tenant_id = $1`, [w.tA, BASE]);
});

test('a auditoria de pedidos não guarda o token (mascarada)', async () => {
  const o = await place();
  const n = (await db.sql(`select count(*)::int c from public.audit_logs where entity_id = $1 and (coalesce(before::text, '') || coalesce(after::text, '')) like '%' || $2 || '%'`,
    [o.order_id, o.public_token])).rows[0].c;
  assert.equal(n, 0);
});
