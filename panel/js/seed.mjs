// Dados de demonstração do painel. Tudo é criado pelas MESMAS funções que o sistema usa de verdade (create_order, eventos do provedor,
// transições), então o painel já abre com pedidos reais em cada etapa. Roda no navegador e no Node (o teste usa o mesmo arquivo).
// Os usuários são de mentira (auth.users do ambiente local). Nenhum dado pessoal real.

const ADDR = (district, street, number, complement) => ({ street, number, district, city: 'Curitiba', state: 'PR', complement });

/** Senha das contas de demonstração (só existe no ambiente local; o banco guarda apenas o hash). Em produção não há conta assim. */
export const DEMO_PASSWORD = 'marmita-demo-2026';

export async function seedDemo(driver) {
  const { as, sql, svc, anon, scalar } = driver;
  const U = {};
  for (const [key, name] of [['ana', 'Ana Souza'], ['erin', 'Érica Costa'], ['dave', 'Davi Lima'], ['kai', 'Kaique Rocha'], ['lia', 'Lia Prado'],
                             ['tiago', 'Tiago Neves'], ['fin', 'Fabiana Alves'], ['bob', 'Roberto Campos'], ['root', 'Administração MarmitaFlow']]) {
    U[key] = await driver.user(name, `${key}@demo.local`, DEMO_PASSWORD);
  }
  await sql(`insert into public.platform_admins (user_id, level) values ($1, 'admin')`, [U.root]);

  // restaurantes
  const tA = await scalar(U.ana, `select public.create_tenant('Marmitaria da Ana','marmitaria-da-ana','Matriz')`);
  const tB = await scalar(U.bob, `select public.create_tenant('Sabor do Bob','sabor-do-bob')`);
  const brA = await scalar(null, `select id from public.branches where tenant_id = $1`, [tA]);
  const brB = await scalar(null, `select id from public.branches where tenant_id = $1`, [tB]);
  for (const [owner, t, br, street] of [[U.ana, tA, brA, 'Rua das Flores'], [U.bob, tB, brB, 'Avenida Central']]) {
    await as(owner, `update public.branches set street=$2, number='120', district='Centro', city='Curitiba', state='PR', phone='41999990000' where id = $1`, [br, street]);
    await as(U.root, `select public.admin_set_subscription($1,'active','pro')`, [t]);
    for (let d = 0; d < 7; d++) await as(owner, `insert into public.business_hours (tenant_id, branch_id, weekday, opens_min, closes_min) values ($1,$2,$3,0,1440)`, [t, br, d]);
    await as(owner, `select public.activate_tenant($1)`, [t]);
  }
  await as(U.ana, `update public.tenant_settings set public_base_url = 'https://pedidos.marmitaria-da-ana.example', contact_phone = '41999990000', description = 'Comida caseira feita todo dia, entregue quentinha.', modalities_enabled = array['delivery','pickup','dine_in'] where tenant_id = $1`, [tA]);
  await as(U.ana, `select public.set_whatsapp_connection($1,null,'link','(41) 99999-0000')`, [tA]);

  // equipe
  for (const [u, role] of [['erin', 'manager'], ['dave', 'attendant'], ['kai', 'kitchen'], ['lia', 'driver'], ['tiago', 'driver'], ['fin', 'finance']]) {
    await as(U.ana, `select public.add_member($1,$2,$3)`, [tA, U[u], role]);
  }
  const driverLia = await scalar(U.erin, `insert into public.delivery_drivers (tenant_id, name, phone, user_id) values ($1,'Lia Prado','(41) 99888-7766',$2) returning id`, [tA, U.lia]);
  const driverTiago = await scalar(U.erin, `insert into public.delivery_drivers (tenant_id, name, phone, user_id) values ($1,'Tiago Neves','(41) 99777-1122',$2) returning id`, [tA, U.tiago]);
  await scalar(U.erin, `insert into public.delivery_drivers (tenant_id, name, phone, notes) values ($1,'Zé da Moto','(41) 99666-3344','Só fim de semana') returning id`, [tA]);

  // cardápio
  const cat = async (name, order) => scalar(U.ana, `insert into public.categories (tenant_id, name, sort_order) values ($1,$2,$3) returning id`, [tA, name, order]);
  const cMar = await cat('Marmitas', 1), cMonte = await cat('Monte a sua', 2), cBeb = await cat('Bebidas', 3), cSob = await cat('Sobremesas', 4);
  const prod = async (c, name, price, description, kind = 'simple', featured = false) => {
    const id = await scalar(U.ana, `insert into public.products (tenant_id, category_id, name, description, kind, is_featured) values ($1,$2,$3,$4,$5,$6) returning id`, [tA, c, name, description, kind, featured]);
    await as(U.ana, `select public.set_product_price($1,$2,null,$3)`, [tA, id, price]);
    return id;
  };
  const P = {
    trad: await prod(cMar, 'Marmita Tradicional', 2500, 'Arroz, feijão, bife acebolado, farofa e salada.', 'simple', true),
    fit: await prod(cMar, 'Marmita Fit', 2900, 'Arroz integral, frango grelhado, legumes no vapor.'),
    strog: await prod(cMar, 'Strogonoff de frango', 2700, 'Com arroz branco e batata palha.'),
    feij: await prod(cMar, 'Feijoada completa', 3200, 'Feijoada, couve, laranja, arroz e farofa.'),
    monte: await prod(cMonte, 'Monte a sua marmita', 2200, 'Escolha a proteína e os acompanhamentos.', 'customizable', true),
    refri: await prod(cBeb, 'Refrigerante lata', 600, null),
    suco: await prod(cBeb, 'Suco natural 400ml', 800, 'Laranja, limão ou maracujá.'),
    agua: await prod(cBeb, 'Água mineral', 400, null),
    pudim: await prod(cSob, 'Pudim de leite', 900, 'Fatia generosa com calda de caramelo.'),
    brig: await prod(cSob, 'Brigadeiro', 400, null),
  };
  const group = async (name, role, min, max, opts) => {
    const g = await scalar(U.ana, `insert into public.product_option_groups (tenant_id, product_id, name, role, min_choices, max_choices) values ($1,$2,$3,$4,$5,$6) returning id`, [tA, P.monte, name, role, min, max]);
    const ids = [];
    for (const [n, d] of opts) ids.push(await scalar(U.ana, `insert into public.product_options (tenant_id, group_id, name, price_delta_cents) values ($1,$2,$3,$4) returning id`, [tA, g, n, d]));
    return ids;
  };
  const prot = await group('Proteína', 'protein', 1, 1, [['Frango grelhado', 0], ['Bife acebolado', 500], ['Carne de panela', 400], ['Filé de peixe', 600]]);
  const side = await group('Acompanhamentos', 'side', 0, 3, [['Arroz', 0], ['Feijão', 0], ['Farofa', 150], ['Purê de batata', 200], ['Salada', 0]]);

  // entrega
  const zone = async (name, districts, fee, free = null) => {
    const z = await scalar(U.erin, `insert into public.delivery_zones (tenant_id, branch_id, name, districts) values ($1,$2,$3,$4) returning id`, [tA, brA, name, districts]);
    await as(U.erin, `select public.set_delivery_fee($1,$2,$3,0,$4)`, [tA, z, fee, free]);
  };
  await zone('Centro', ['Centro', 'São Francisco'], 600, 8000);
  await zone('Bairros próximos', ['Batel', 'Água Verde', 'Bigorrilho'], 900);
  await zone('Zona sul', ['Portão', 'Santa Quitéria'], 1400);

  // estoque e fichas técnicas
  const item = async (name, unit, min, cost) => scalar(U.erin, `insert into public.inventory_items (tenant_id, name, unit, min_quantity, unit_cost_cents) values ($1,$2,$3,$4,$5) returning id`, [tA, name, unit, min, cost]);
  const I = { arroz: await item('Arroz', 'g', 5000, 0.8), feijao: await item('Feijão', 'g', 3000, 1.1), frango: await item('Peito de frango', 'g', 4000, 2.2),
              carne: await item('Carne bovina', 'g', 4000, 4.2), batata: await item('Batata', 'g', 2000, 0.6), farinha: await item('Farinha de mandioca', 'g', 1000, 0.7) };
  for (const [k, qty] of [['arroz', 30000], ['feijao', 12000], ['frango', 9000], ['carne', 5200], ['batata', 8000], ['farinha', 4000]]) {
    await as(U.erin, `select public.record_stock_movement($1,$2,$3,'purchase',$4,'compra inicial',null)`, [tA, brA, I[k], qty]);
  }
  const recipe = (product, itm, qty, option = null) => as(U.erin, `insert into public.recipe_items (tenant_id, product_id, option_id, item_id, quantity) values ($1,$2,$3,$4,$5)`, [tA, product, option, itm, qty]);
  await recipe(P.trad, I.arroz, 150); await recipe(P.trad, I.feijao, 100); await recipe(P.trad, I.carne, 120); await recipe(P.trad, I.farinha, 20);
  await recipe(P.fit, I.arroz, 120); await recipe(P.fit, I.frango, 160);
  await recipe(P.strog, I.arroz, 150); await recipe(P.strog, I.frango, 150); await recipe(P.strog, I.batata, 80);
  await recipe(P.monte, I.arroz, 120); await recipe(P.monte, I.frango, 150, prot[0]); await recipe(P.monte, I.carne, 150, prot[1]);

  // cupons
  await as(U.erin, `insert into public.coupons (tenant_id, code, kind, value, max_discount_cents, first_order_only, description) values ($1,'BEMVINDO10','percent',10,1500,true,'10% na primeira compra')`, [tA]);
  await as(U.erin, `insert into public.coupons (tenant_id, code, kind, value, min_order_cents, max_uses, description) values ($1,'MARMITA5','fixed',500,6000,100,'R$ 5 em pedidos a partir de R$ 60')`, [tA]);

  // pedidos reais, um em cada etapa
  let n = 0;
  const place = async (cust, items, over = {}) => (await anon(`select public.create_order('marmitaria-da-ana', $1::jsonb) as r`, [JSON.stringify({
    modality: 'pickup', payment_method: ['cash', 'pix', 'debit_card'][n % 3], customer: { name: cust[0], phone: cust[1], email: cust[2] ?? undefined }, items, ...over })])).rows[0].r;
  // «pagar» = a loja confirma o pedido e registra o recebimento (não há pagamento online)
  const pay = async (o, uid = U.dave, tenant = tA) => { n++; await as(uid, `select public.transition_order($1,$2,'confirmed')`, [tenant, o.order_id]); await as(uid, `select public.register_payment($1,$2)`, [tenant, o.order_id]); };
  const move = (uid, o, to) => as(uid, `select public.transition_order($1,$2,$3)`, [tA, o.order_id, to]);
  const line = (product, quantity = 1, extra = {}) => ({ product_id: product, quantity, ...extra });
  const mk = (id, qty, notes) => line(id, qty, notes ? { notes } : {});
  const delivery = (district, street, number, complement) => ({ modality: 'delivery', address: ADDR(district, street, number, complement) });
  const deliveryOf = async o => scalar(null, `select id from public.deliveries where order_id = $1`, [o.order_id]);
  const customize = (qty, protein, sides) => line(P.monte, qty, { options: [prot[protein], ...sides.map(i => side[i])] });

  // concluídos (movimentam o financeiro)
  const done = async (cust, items, over, to = 'completed') => {
    const o = await place(cust, items, over); await pay(o); await move(U.kai, o, 'preparing'); await move(U.kai, o, 'ready');
    if (over?.modality === 'delivery') {
      const d = await deliveryOf(o);
      await as(U.erin, `select public.assign_driver($1,$2,$3)`, [tA, d, driverLia]);
      await as(U.lia, `select public.delivery_depart($1,$2)`, [tA, d]); await as(U.lia, `select public.delivery_complete($1,$2)`, [tA, d]);
    } else await move(U.dave, o, to);
    return o;
  };
  await done(['Helena Martins', '41991110001'], [mk(P.trad, 2), mk(P.refri, 2)]);
  await done(['Marcos Vinícius', '41991110002', 'marcos@exemplo.com'], [customize(1, 1, [0, 1, 2]), mk(P.pudim, 1)], delivery('Centro', 'Rua XV de Novembro', '800', 'sala 3'));
  await done(['Patrícia Gomes', '41991110003'], [mk(P.fit, 1), mk(P.suco, 1)]);
  await done(['Sérgio Almeida', '41991110004'], [mk(P.feij, 2), mk(P.agua, 2)], delivery('Batel', 'Avenida do Batel', '1500', 'ap 41'));
  const cancelled = await place(['Luciana Prates', '41991110005'], [mk(P.strog, 1)]); await pay(cancelled);
  await as(U.erin, `select public.cancel_order($1,$2,'motivo','cliente ligou desistindo','full',null) as r`, [tA, cancelled.order_id]);

  // em andamento
  const aguardando = await place(['Fernanda Lima', '41991110006'], [mk(P.trad, 1), mk(P.suco, 1)], { coupon_code: 'BEMVINDO10' });
  const confirmado = await place(['Maria Oliveira', '41991110007'], [mk(P.strog, 2), mk(P.refri, 2)], delivery('Centro', 'Rua Marechal Deodoro', '455', 'casa dos fundos')); await pay(confirmado);
  const preparo1 = await place(['João Pedro', '41991110008'], [customize(2, 0, [0, 1, 4])]); await pay(preparo1); await move(U.kai, preparo1, 'preparing');
  const preparo2 = await place(['Carla Mendes', '41991110009'], [mk(P.fit, 2, 'sem sal, por favor')], delivery('São Francisco', 'Rua Saldanha Marinho', '90', null)); await pay(preparo2); await move(U.kai, preparo2, 'preparing');
  const pronto1 = await place(['Roberto Dias', '41991110010'], [mk(P.trad, 1)]); await pay(pronto1); await move(U.kai, pronto1, 'preparing'); await move(U.kai, pronto1, 'ready');
  const pronto2 = await place(['Paulo Souza', '41991110011'], [mk(P.feij, 1), mk(P.pudim, 1)], delivery('Água Verde', 'Rua Padre Anchieta', '2200', 'bloco B ap 12')); await pay(pronto2); await move(U.kai, pronto2, 'preparing'); await move(U.kai, pronto2, 'ready');
  const rota = await place(['Juliana Reis', '41991110012'], [mk(P.trad, 2), mk(P.agua, 2)], delivery('Centro', 'Alameda Dr. Carlos de Carvalho', '300', 'ap 82')); await pay(rota); await move(U.kai, rota, 'preparing'); await move(U.kai, rota, 'ready');
  const dRota = await deliveryOf(rota); await as(U.erin, `select public.assign_driver($1,$2,$3)`, [tA, dRota, driverLia]); await as(U.lia, `select public.delivery_depart($1,$2)`, [tA, dRota]);
  const problema = await place(['André Barros', '41991110013'], [customize(1, 2, [0, 1])], delivery('Batel', 'Rua Bruno Filgueira', '77', 'portaria 24h')); await pay(problema); await move(U.kai, problema, 'preparing'); await move(U.kai, problema, 'ready');
  const dProb = await deliveryOf(problema); await as(U.erin, `select public.assign_driver($1,$2,$3)`, [tA, dProb, driverTiago]); await as(U.tiago, `select public.delivery_depart($1,$2)`, [tA, dProb]);
  await as(U.tiago, `select public.report_delivery_problem($1,$2,'customer_absent','Toquei o interfone três vezes e ninguém atendeu.')`, [tA, dProb]);
  const aguardaEntregador = pronto2;

  // ── histórico de vendas (só na demonstração) ──
  // Os pedidos passam pelo caminho normal (criar, pagar, preparar, concluir); no fim, o calendário deles é recuado alguns dias
  // para o dashboard ter o que comparar. É a única parte do seed que mexe em datas, e só roda em banco de demonstração.
  const people = [['Helena Martins', '41991110001'], ['Patrícia Gomes', '41991110003'], ['Rafael Teixeira', '41992220001'], ['Beatriz Nunes', '41992220002'],
                  ['Gustavo Pires', '41992220003'], ['Camila Duarte', '41992220004'], ['Eduardo Faria', '41992220005'], ['Larissa Moura', '41992220006'],
                  ['Thiago Ramos', '41992220007'], ['Vanessa Lopes', '41992220008']];
  const mixes = [() => [mk(P.trad, 1)], () => [mk(P.trad, 2), mk(P.refri, 2)], () => [mk(P.fit, 1), mk(P.suco, 1)], () => [mk(P.strog, 1)],
                 () => [mk(P.feij, 2), mk(P.agua, 2)], () => [mk(P.trad, 1), mk(P.agua, 1)], () => [customize(1, 0, [0, 1])], () => [mk(P.fit, 2)], () => [mk(P.feij, 1), mk(P.pudim, 1)]];
  const perDay = [3, 2, 3, 1, 2, 2, 3, 2, 1, 2];                      // pedidos concluídos de 1 a 10 dias atrás
  const hourOf = [12, 12, 13, 11, 19, 12, 20, 13, 14];
  const past = [];
  const seen = new Set(people.slice(0, 2).map(p => p[1]));            // já compraram hoje: não podem usar cupom de primeira compra
  let seq = 0;
  for (let k = 1; k <= perDay.length; k++) {
    for (let i = 0; i < perDay[k - 1]; i++, seq++) {
      const who = people[(seq * 3 + k) % people.length], mix = (seq * 5 + k) % mixes.length;
      const over = {};
      if (!seen.has(who[1])) { over.coupon_code = 'BEMVINDO10'; seen.add(who[1]); } else if (mix === 4) over.coupon_code = 'MARMITA5';
      const o = await done(who, mixes[mix](), over);
      past.push({ id: o.order_id, day: k, hour: hourOf[seq % hourOf.length], min: (seq * 11 + k * 7) % 55 });
    }
  }
  for (const [k, who, mix] of [[2, people[5], 3], [5, people[6], 0]]) {          // pagos e depois cancelados, com reembolso
    const c = await place(who, mixes[mix](), {}); await pay(c);
    await as(U.erin, `select public.cancel_order($1,$2,'motivo','cliente desistiu depois de pagar','full',null) as r`, [tA, c.order_id]);
    past.push({ id: c.order_id, day: k, hour: 13, min: 20 + k });
  }

  // Segundo restaurante vendendo, para a visão da plataforma comparar restaurantes.
  const cB = await scalar(U.bob, `insert into public.categories (tenant_id, name, sort_order) values ($1,'Pratos do dia',1) returning id`, [tB]);
  const pB = {};
  for (const [key, name, price] of [['file', 'Filé à parmegiana', 3400], ['bife', 'Bife com fritas', 2900], ['suco', 'Suco de laranja', 700]]) {
    pB[key] = await scalar(U.bob, `insert into public.products (tenant_id, category_id, name, kind) values ($1,$2,$3,'simple') returning id`, [tB, cB, name]);
    await as(U.bob, `select public.set_product_price($1,$2,null,$3)`, [tB, pB[key], price]);
  }
  const bobOrders = [[0, 'file', 1, 'suco', 1], [0, 'bife', 2, null, 0], [1, 'file', 2, 'suco', 2], [2, 'bife', 1, null, 0], [3, 'file', 1, null, 0], [4, 'bife', 1, 'suco', 1], [6, 'file', 2, null, 0], [8, 'bife', 2, 'suco', 2]];
  for (const [k, a, qa, b, qb] of bobOrders) {
    const items = [{ product_id: pB[a], quantity: qa }, ...(b ? [{ product_id: pB[b], quantity: qb }] : [])];
    const o = (await anon(`select public.create_order('sabor-do-bob', $1::jsonb) as r`, [JSON.stringify({ modality: 'pickup', payment_method: 'pix',
      customer: { name: `Cliente do Bob ${n + 1}`, phone: `4193330${String(n + 1).padStart(4, '0')}` }, items })])).rows[0].r;
    await pay(o, U.bob, tB);
    for (const to of ['preparing', 'ready', 'completed']) await as(U.bob, `select public.transition_order($1,$2,$3)`, [tB, o.order_id, to]);
    if (k) past.push({ id: o.order_id, day: k, hour: [12, 13, 19, 12][k % 4], min: (k * 13) % 50 });
  }

  // Recuar o calendário dos pedidos de histórico (triggers desligados só aqui; tudo anda junto, na mesma distância).
  await sql(`set session_replication_role = replica`);
  try {
    await sql(`create temp table _shift (order_id uuid primary key, delta interval not null)`);
    for (const o of past) {
      await sql(`insert into _shift select o.id, ((date_trunc('day', o.created_at at time zone t.timezone) - $2::int * interval '1 day' + make_interval(hours => $3::int, mins => $4::int)) at time zone t.timezone) - o.created_at
                   from public.orders o join public.tenants t on t.id = o.tenant_id where o.id = $1`, [o.id, o.day, o.hour, o.min]);
    }
    await sql(`update public.orders o set created_at = o.created_at + s.delta, updated_at = o.updated_at + s.delta, paid_at = o.paid_at + s.delta, confirmed_at = o.confirmed_at + s.delta,
                 preparing_at = o.preparing_at + s.delta, out_for_delivery_at = o.out_for_delivery_at + s.delta,
                 ready_at = o.ready_at + s.delta + make_interval(mins => 10 + o.display_number % 16),                  -- na demo tudo anda em segundos: dá um tempo de preparo realista
                 completed_at = o.completed_at + s.delta + make_interval(mins => 16 + o.display_number % 16 + o.display_number % 9),
                 cancelled_at = o.cancelled_at + s.delta, promised_at = o.promised_at + s.delta,
                 local_date = ((o.created_at + s.delta) at time zone (select timezone from public.tenants where id = o.tenant_id))::date
               from _shift s where s.order_id = o.id`);
    await sql(`update public.order_status_history x set created_at = x.created_at + s.delta from _shift s where s.order_id = x.order_id`);
    await sql(`update public.payments x set created_at = x.created_at + s.delta, updated_at = x.updated_at + s.delta, approved_at = x.approved_at + s.delta from _shift s where s.order_id = x.order_id`);
    await sql(`update public.refunds x set created_at = x.created_at + s.delta, updated_at = x.updated_at + s.delta, completed_at = x.completed_at + s.delta from _shift s where s.order_id = x.order_id`);
    await sql(`update public.coupon_redemptions x set created_at = x.created_at + s.delta, redeemed_at = x.redeemed_at + s.delta, released_at = x.released_at + s.delta from _shift s where s.order_id = x.order_id`);
    await sql(`update public.financial_transactions x set occurred_at = x.occurred_at + s.delta,
                 local_date = ((x.occurred_at + s.delta) at time zone (select timezone from public.tenants where id = x.tenant_id))::date from _shift s where s.order_id = x.order_id`);
    // na demo a entrega sai e chega em segundos: dá às entregas concluídas um tempo em rota realista (14 a 28 min)
    await sql(`update public.deliveries set left_at = delivered_at - make_interval(mins => 14 + abs(hashtext(id::text)) % 15),
                                           assigned_at = least(assigned_at, delivered_at - make_interval(mins => 20 + abs(hashtext(id::text)) % 15))
               where status = 'delivered' and delivered_at is not null`);
    await sql(`drop table _shift`);
  } finally { await sql(`set session_replication_role = origin`); }

  return { users: U, tenantA: tA, tenantB: tB, branchA: brA, branchB: brB, products: P, orders: { aguardando, confirmado, preparo1, preparo2, pronto1, aguardaEntregador, rota, problema } };
}

/** Lista os usuários de demonstração e o papel de cada um, para a tela de entrada do ambiente local. */
export async function listDemoLogins(driver) {
  const r = await driver.sql(`
    select u.id, u.name, (select a.email from auth.users a where a.id = u.id) as email,
           coalesce((select pa.level from public.platform_admins pa where pa.user_id = u.id), '') as platform,
           coalesce((select string_agg(distinct t.name || ' · ' || ro.name, ', ') from public.tenant_memberships m
                       join public.tenants t on t.id = m.tenant_id join public.roles ro on ro.id = m.role_id
                      where m.user_id = u.id and m.status = 'active'), '') as roles
      from public.users u order by (select count(*) from public.platform_admins pa where pa.user_id = u.id) desc, u.created_at`);
  return r.rows;
}
