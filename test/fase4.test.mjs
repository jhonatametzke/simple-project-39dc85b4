// Fase 4 · cozinha (testes 12 e 13 do Documento Mestre e a invariante I2)
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { newDb } from './helpers.mjs';
import { world, shop } from './fixtures.mjs';

let db, w, x, seq = 0;
const code = re => new RegExp(re);

before(async () => {
  db = await newDb();
  w = await world(db, { hours: [0, 1440] });
  x = await shop(db, w);
  await db.as(w.ana, `update public.tenant_settings set modalities_enabled = array['delivery','pickup','dine_in'], accept_mode = 'auto' where tenant_id = $1`, [w.tA]);
});
after(() => db.close());

const phone = () => `4198${String(2000000 + (++seq))}`;
const place = async (over = {}) => (await db.anon(`select public.create_order('marmitas-ana', $1::jsonb) as r`, [JSON.stringify({
  modality: 'pickup', customer: { name: 'Cliente Teste', phone: phone() }, items: [{ product_id: x.simple, quantity: 1 }], notes: 'sem pimenta', ...over })])).rows[0].r;
// aprovar = a loja confirma o pedido e registra o recebimento (antes: o provedor aprovava o pagamento)
const approve = async o => { if (await db.scalar(null, `select status = 'pending_confirmation' from public.orders where id = $1`, [o.order_id])) await db.as(w.ana, `select public.transition_order($1,$2,'confirmed')`, [w.tA, o.order_id]); return db.as(w.ana, `select public.register_payment($1,$2)`, [w.tA, o.order_id]); };
const move = (uid, o, to) => db.as(uid, `select public.transition_order($1,$2,$3)`, [w.tA, o.order_id, to]);
const queue = async (uid, branch = null) => (await db.as(uid, `select public.kitchen_queue($1,$2) as q`, [w.tA, branch])).rows[0].q;
const code2 = (p, re) => assert.rejects(p, e => { assert.match(e.message, new RegExp(re)); return true; });

test('I2: a cozinha só vê pedido depois de Confirmado; pedido aguardando a loja confirmar não aparece', async () => {
  await db.as(w.ana, `update public.tenant_settings set accept_mode = 'manual' where tenant_id = $1`, [w.tA]);
  const aguardando = await place();
  const confirmado = await place(); await move(w.dave, confirmado, 'confirmed');
  const ids = (await queue(w.kai)).map(o => o.order_id);
  assert.ok(!ids.includes(aguardando.order_id), 'pedido aguardando a loja confirmar apareceu na cozinha');
  assert.ok(ids.includes(confirmado.order_id));
  await db.as(w.ana, `update public.tenant_settings set accept_mode = 'auto' where tenant_id = $1`, [w.tA]);
  // cancelado e concluído saem da fila
  const c = await place(); await approve(c);
  assert.ok((await queue(w.kai)).some(o => o.order_id === c.order_id));
  await db.as(w.erin, `select public.cancel_order($1,$2,'teste','sem estoque','full',null)`, [w.tA, c.order_id]);
  assert.ok(!(await queue(w.kai)).some(o => o.order_id === c.order_id));
});

test('a cozinha não lê pedidos nem pagamentos direto: só a fila, sem telefone, endereço, e-mail nem valores', async () => {
  const o = await place({ modality: 'delivery', address: { street: 'Rua Sigilosa', number: '9', district: 'Centro', city: 'Curitiba', state: 'PR' },
                          customer: { name: 'Beatriz Reservada', phone: '41987654321', email: 'bia@reservada.com' } });
  await approve(o);
  for (const t of ['orders', 'order_items', 'payments', 'customers', 'order_notes', 'refunds']) {
    assert.equal(await db.scalar(w.kai, `select count(*)::int from public.${t}`), 0, `a cozinha leu ${t}`);
  }
  const q = await queue(w.kai);
  const mine = q.find(r => r.order_id === o.order_id);
  assert.equal(mine.customer_name, 'Beatriz Reservada');                         // nota 5: nome e observações
  assert.equal(mine.notes, 'sem pimenta');
  assert.equal(mine.label, 'Pedido confirmado');
  assert.equal(mine.items[0].name, 'Marmita Tradicional');
  const text = JSON.stringify(q);
  for (const secret of ['41987654321', '5541987654321', 'Sigilosa', 'bia@', 'total_cents', 'price', 'phone', 'address']) {
    assert.ok(!text.includes(secret), `a fila vazou: ${secret}`);
  }
});

test('marcos da cozinha: recebido, iniciado e pronto, com quem fez; só inclusão', async () => {
  const o = await place(); await approve(o);
  await move(w.kai, o, 'preparing'); await move(w.kai, o, 'ready');
  const ev = (await db.sql(`select type, user_id from public.kitchen_events where order_id = $1 order by at`, [o.order_id])).rows;
  assert.deepEqual(ev.map(e => e.type), ['received', 'started', 'ready']);
  assert.equal(ev[0].user_id, null, 'o aceite automático é do sistema');
  assert.equal(ev[1].user_id, w.kai); assert.equal(ev[2].user_id, w.kai);
  assert.equal(await db.scalar(w.kai, `select count(*)::int from public.kitchen_events where order_id = $1`, [o.order_id]), 3);
  assert.equal(await db.scalar(w.dave, `select count(*)::int from public.kitchen_events where order_id = $1`, [o.order_id]), 3, 'atendente também vê');
  assert.equal(await db.scalar(w.fin, `select count(*)::int from public.kitchen_events where order_id = $1`, [o.order_id]), 0);
  assert.equal(await db.scalar(w.bob, `select count(*)::int from public.kitchen_events where order_id = $1`, [o.order_id]), 0);
  await assert.rejects(db.sql(`update public.kitchen_events set type = 'ready'`), code('append_only'));
  await assert.rejects(db.sql(`delete from public.kitchen_events`), code('append_only'));
  await assert.rejects(db.as(w.kai, `insert into public.kitchen_events (tenant_id, branch_id, order_id, type) values ($1,$2,$3,'ready')`, [w.tA, w.brA, o.order_id]), code('permission denied'));
});

test('retirada (teste 12): nasce sem entrega, passa por preparo e pronto e conclui no balcão (T5, T8)', async () => {
  const o = await place(); await approve(o);
  await move(w.kai, o, 'preparing'); await move(w.kai, o, 'ready');
  const q = (await queue(w.kai)).find(r => r.order_id === o.order_id);
  assert.equal(q.label, 'Aguardando retirada');
  await code2(move(w.kai, o, 'completed'), 'forbidden');                        // cozinha não entrega o pedido ao cliente
  await move(w.dave, o, 'completed');
  assert.equal(await db.scalar(null, `select status from public.orders where id = $1`, [o.order_id]), 'completed');
  assert.ok(!(await queue(w.kai)).some(r => r.order_id === o.order_id));
});

test('presencial (teste 13): pedido do balcão passa pela cozinha e termina «Servido»', async () => {
  await db.as(w.ana, `update public.tenant_settings set accept_mode = 'manual' where tenant_id = $1`, [w.tA]);
  const o = (await db.as(w.dave, `select public.create_order_staff($1,'counter',$2::jsonb) as r`, [w.tA, JSON.stringify({
    modality: 'dine_in', customer: { name: 'Mesa 4', phone: phone() }, items: [{ product_id: x.simple, quantity: 2 }] })])).rows[0].r;
  assert.equal(o.status, 'pending_confirmation');
  assert.ok(!(await queue(w.kai)).some(r => r.order_id === o.order_id));
  await approve(o);
  await move(w.kai, o, 'preparing'); await move(w.kai, o, 'ready');
  assert.equal((await queue(w.kai)).find(r => r.order_id === o.order_id).label, 'Pronto para servir');
  await move(w.dave, o, 'completed');
  const hist = (await db.sql(`select to_status from public.order_status_history where order_id = $1 order by created_at`, [o.order_id])).rows.map(r => r.to_status);
  assert.deepEqual(hist, ['pending_confirmation', 'confirmed', 'preparing', 'ready', 'completed']);
  await db.as(w.ana, `update public.tenant_settings set accept_mode = 'auto' where tenant_id = $1`, [w.tA]);
});

test('atraso é derivado, não é estado: promessa vencida aparece como atrasado na fila e nos alertas', async () => {
  const o = await place(); await approve(o);
  assert.equal((await queue(w.kai)).find(r => r.order_id === o.order_id).late, false);
  await db.sql(`update public.orders set promised_at = now() - interval '30 minutes' where id = $1`, [o.order_id]);
  assert.equal((await queue(w.kai)).find(r => r.order_id === o.order_id).late, true);
  const alerts = (await db.as(w.dave, `select public.order_alerts($1,null) as a`, [w.tA])).rows[0].a;
  assert.ok(alerts.some(a => a.type === 'late' && a.order_id === o.order_id));
  await db.as(w.kai, `select public.flag_order_delay($1,$2,'forno quebrou')`, [w.tA, o.order_id]);
  assert.equal((await queue(w.kai)).find(r => r.order_id === o.order_id).delay_flagged, true);
  await code2(db.as(w.dave, `select public.flag_order_delay($1,$2)`, [w.tA, o.order_id]), 'forbidden');
  await code2(db.as(w.bob, `select public.flag_order_delay($1,$2)`, [w.tA, o.order_id]), 'forbidden');
  assert.equal(await db.scalar(null, `select status from public.orders where id = $1`, [o.order_id]), 'confirmed', 'atraso não muda o status');
});

const track = async o => (await db.anon(`select public.track_order($1) as t`, [o.public_token])).rows[0].t;

test('«vai atrasar» da cozinha chega ao cliente no acompanhamento: só o horário do aviso, sem a observação interna, e só enquanto vale', async () => {
  await db.as(w.ana, `update public.tenant_settings set accept_mode = 'auto' where tenant_id = $1`, [w.tA]);
  const o = await place(), outro = await place(); await approve(o); await approve(outro);
  assert.equal((await track(o)).delay, null, 'sem aviso, o cliente não vê nada');
  await db.as(w.kai, `select public.flag_order_delay($1,$2,'forno quebrou, segredo da cozinha')`, [w.tA, o.order_id]);
  const t = await track(o);
  assert.deepEqual(Object.keys(t.delay), ['flagged_at']);
  assert.ok(Math.abs(Date.parse(t.delay.flagged_at) - Date.now()) < 60000, 'o horário do aviso é o de agora');
  assert.ok(!JSON.stringify(t).includes('forno quebrou') && !JSON.stringify(t).includes('segredo'), 'a observação interna não vaza para o cliente');
  assert.equal((await track(outro)).delay, null, 'o aviso é só daquele pedido');
  assert.equal(t.status, 'confirmed', 'avisar atraso não muda o pedido');
  await move(w.kai, o, 'preparing');
  assert.ok((await track(o)).delay, 'continua valendo em preparo');
  await move(w.kai, o, 'ready');
  assert.equal((await track(o)).delay, null, 'depois de pronto, o aviso de atraso já não vale');
  await move(w.dave, o, 'completed');
  assert.equal((await track(o)).delay, null);
});

test('fila por unidade: quem tem vínculo só com a Filial Norte não vê os pedidos da matriz', async () => {
  const brN = await db.scalar(w.ana, `insert into public.branches (tenant_id, name) values ($1,'Filial Norte') returning id`, [w.tA]);
  const kN = await db.user('cozinha-norte');
  await db.as(w.ana, `select public.add_member($1,$2,'kitchen',$3)`, [w.tA, kN, brN]);
  await approve(await place());
  assert.equal((await queue(kN)).length, 0);
  assert.ok((await queue(w.kai)).length > 0);
  assert.equal((await queue(w.ana, brN)).length, 0);
});

test('a fila é negada a quem não deve: outro restaurante, entregador, financeiro e visitante', async () => {
  await code2(db.as(w.bob, `select public.kitchen_queue($1,null)`, [w.tA]), 'forbidden');
  await code2(db.as(w.lia, `select public.kitchen_queue($1,null)`, [w.tA]), 'forbidden');
  await code2(db.as(w.fin, `select public.kitchen_queue($1,null)`, [w.tA]), 'forbidden');
  await code2(db.anon(`select public.kitchen_queue($1,null)`, [w.tA]), 'permission denied');
  assert.ok((await queue(w.dave)).length >= 0, 'atendente enxerga a fila (leitura)');
});

test('tempo de preparo: média e p90 do início ao pronto, a partir dos marcos', async () => {
  const mk = async (minutes) => {
    const o = await place(); await approve(o); await move(w.kai, o, 'preparing'); await move(w.kai, o, 'ready');
    await db.pg.exec(`alter table public.kitchen_events disable trigger user`);          // só no teste: simula o relógio andando
    await db.sql(`update public.kitchen_events set at = at - make_interval(mins => $2) where order_id = $1 and type = 'started'`, [o.order_id, minutes]);
    await db.pg.exec(`alter table public.kitchen_events enable trigger user`);
    return o;
  };
  await mk(10); await mk(20); await mk(30);
  const today = await db.scalar(null, `select (now() at time zone 'America/Sao_Paulo')::date::text`);
  // dois dias (ontem e hoje): o teste recua o início em até 30 min, e logo depois da meia-noite isso cairia no dia anterior
  const st = (await db.as(w.erin, `select public.kitchen_prep_stats($1,$2::date - 1,$2::date) as s`, [w.tA, today])).rows[0].s;
  assert.ok(st.orders >= 3);
  // o dia tem outros pedidos de preparo imediato; os três de 10, 20 e 30 min puxam a média e o p90 para cima
  const direct = (await db.sql(`select round(avg(extract(epoch from (f.at - i.at)) / 60)::numeric, 1) as a, count(*)::int as n
                                  from public.kitchen_events i join public.kitchen_events f on f.order_id = i.order_id and f.type = 'ready'
                                 where i.type = 'started' and i.tenant_id = $1`, [w.tA])).rows[0];
  assert.equal(Number(st.avg_minutes), Number(direct.a));
  assert.equal(st.orders, direct.n);
  assert.ok(Number(st.avg_minutes) >= 3, `média ${st.avg_minutes}`);
  assert.ok(Number(st.p90_minutes) > 15, `p90 ${st.p90_minutes}`);
  await code2(db.as(w.kai, `select public.kitchen_prep_stats($1,$2::date,$2::date)`, [w.tA, today]), 'forbidden');
  await code2(db.as(w.bob, `select public.kitchen_prep_stats($1,$2::date,$2::date)`, [w.tA, today]), 'forbidden');
});
