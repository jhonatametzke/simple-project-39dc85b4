// Fase 2 · cardápio, clientes e regiões de entrega
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { newDb } from './helpers.mjs';
import { world, cat, prod, group } from './fixtures.mjs';

let db, w;
const code = re => new RegExp(re);
const MON_NOON = '2026-12-14T15:00:00Z';   // segunda-feira, 12h em Brasília

before(async () => { db = await newDb(); w = await world(db); });
after(() => db.close());

// ───────────── cardápio ─────────────
test('cardápio: cada restaurante só enxerga e só mexe no seu', async () => {
  const cA = await cat(db, w.ana, w.tA, 'Marmitas');
  const pA = await prod(db, w.ana, w.tA, cA, 'Marmita Fit', 2490);
  const cB = await cat(db, w.bob, w.tB, 'Marmitas');               // mesmo nome em outro restaurante é permitido
  const pB = await prod(db, w.bob, w.tB, cB, 'Feijoada', 3290);
  assert.equal(await db.scalar(w.ana, `select count(*)::int from public.products where id = $1`, [pB]), 0);
  assert.equal(await db.scalar(w.ana, `select count(*)::int from public.categories where tenant_id = $1`, [w.tB]), 0);
  assert.equal(await db.scalar(w.ana, `select count(*)::int from public.product_prices where tenant_id = $1`, [w.tB]), 0);
  assert.equal((await db.as(w.ana, `update public.products set name = 'x' where id = $1`, [pB])).affectedRows, 0);
  await assert.rejects(db.as(w.ana, `insert into public.products (tenant_id, category_id, name) values ($1,$2,'Invasor')`, [w.tB, cB]), code('row-level security'));
  await assert.rejects(db.as(w.ana, `insert into public.products (tenant_id, category_id, name) values ($1,$2,'Mistura')`, [w.tA, cB]), code('foreign key'));
  await assert.rejects(db.as(w.ana, `insert into public.categories (tenant_id, name) values ($1,'MARMITAS')`, [w.tA]), code('duplicate key'));
  await assert.rejects(db.as(w.ana, `insert into public.categories (tenant_id, name) values ($1,'  marmitás ')`, [w.tA]), code('duplicate key'));
  // atendente vê o cardápio mas não edita; cozinha nem vê
  assert.equal(await db.scalar(w.dave, `select count(*)::int from public.products`), 1);
  await assert.rejects(db.as(w.dave, `insert into public.categories (tenant_id, name) values ($1,'Bebidas')`, [w.tA]), code('row-level security'));
  assert.equal(await db.scalar(w.kai, `select count(*)::int from public.products`), 0);
  // sem exclusão de produto: arquiva
  await assert.rejects(db.as(w.ana, `delete from public.products where id = $1`, [pA]), code('permission denied'));
  await db.as(w.ana, `update public.products set status = 'archived' where id = $1`, [pA]);
  assert.ok(await db.scalar(w.ana, `select archived_at from public.products where id = $1`, [pA]));
  await db.as(w.ana, `update public.products set status = 'active' where id = $1`, [pA]);
  assert.equal(await db.scalar(w.ana, `select archived_at from public.products where id = $1`, [pA]), null);
});

test('preço: histórico contíguo, preço por unidade vence o geral, ninguém grava direto', async () => {
  const c = await cat(db, w.ana, w.tA, 'Preços');
  const p = await prod(db, w.ana, w.tA, c, 'Prato com histórico', 2000);
  assert.equal(Number(await db.scalar(null, `select app.current_price($1,$2,$3)`, [w.tA, p, w.brA])), 2000);
  await db.as(w.ana, `select public.set_product_price($1,$2,null,2200)`, [w.tA, p]);
  await db.as(w.ana, `select public.set_product_price($1,$2,null,2200)`, [w.tA, p]);   // igual ao vigente: não duplica
  const hist = (await db.sql(`select price_cents, valid_from, valid_to from public.product_prices where product_id = $1 order by valid_from`, [p])).rows;
  assert.equal(hist.length, 2);
  assert.equal(hist[0].valid_to.getTime(), hist[1].valid_from.getTime(), 'sem lacuna entre períodos');
  assert.equal(hist[1].valid_to, null);
  assert.equal(Number(await db.scalar(null, `select app.current_price($1,$2,$3)`, [w.tA, p, w.brA])), 2200);
  // preço no passado devolve o antigo
  assert.equal(Number(await db.scalar(null, `select app.current_price($1,$2,$3,$4)`, [w.tA, p, w.brA, new Date(hist[0].valid_from.getTime() + 1)])), 2000);
  // preço específico da unidade vence o geral
  await db.as(w.ana, `select public.set_product_price($1,$2,$3,2500)`, [w.tA, p, w.brA]);
  assert.equal(Number(await db.scalar(null, `select app.current_price($1,$2,$3)`, [w.tA, p, w.brA])), 2500);
  // nem direto no banco se sobrepõe
  await assert.rejects(db.sql(`insert into public.product_prices (tenant_id, product_id, branch_id, price_cents, valid_from) values ($1,$2,null,900, now() - interval '1 day')`, [w.tA, p]), code('conflicting key|exclusion'));
  await assert.rejects(db.as(w.ana, `insert into public.product_prices (tenant_id, product_id, price_cents) values ($1,$2,1)`, [w.tA, p]), code('permission denied'));
  await assert.rejects(db.as(w.dave, `select public.set_product_price($1,$2,null,1)`, [w.tA, p]), code('forbidden'));
  await assert.rejects(db.as(w.ana, `select public.set_product_price($1,$2,null,-5)`, [w.tA, p]), code('invalid_price'));
  await assert.rejects(db.as(w.bob, `select public.set_product_price($1,$2,null,1)`, [w.tA, p]), code('forbidden'));
});

test('opções: limites de escolha e preço do adicional são validados no banco', async () => {
  const c = await cat(db, w.ana, w.tA, 'Montável');
  const p = await prod(db, w.ana, w.tA, c, 'Monte sua marmita', 2200, { kind: 'customizable' });
  const g = await group(db, w.ana, w.tA, p, 'Proteína', { min: 1, max: 1, role: 'protein', options: [['Frango', 0], ['Bife', 400]] });
  assert.equal(g.options.length, 2);
  await assert.rejects(group(db, w.ana, w.tA, p, 'Ruim', { min: 3, max: 2 }), code('check'));
  await assert.rejects(group(db, w.ana, w.tA, p, 'Zero', { min: 0, max: 0 }), code('check'));
  await assert.rejects(db.as(w.ana, `insert into public.product_options (tenant_id, group_id, name, price_delta_cents) values ($1,$2,'Desconto',-100)`, [w.tA, g.group]), code('check'));
  await assert.rejects(db.as(w.ana, `insert into public.product_option_groups (tenant_id, product_id, name, role) values ($1,$2,'Papel','coringa')`, [w.tA, p]), code('check'));
  // grupo de outro restaurante não aceita opção
  await assert.rejects(db.as(w.bob, `insert into public.product_options (tenant_id, group_id, name) values ($1,$2,'Infiltrada')`, [w.tB, g.group]), code('foreign key'));
  await assert.rejects(db.as(w.bob, `insert into public.product_options (tenant_id, group_id, name) values ($1,$2,'Infiltrada')`, [w.tA, g.group]), code('row-level security'));
});

test('imagens: o caminho precisa começar pelo id do restaurante', async () => {
  const c = await cat(db, w.ana, w.tA, 'Fotos');
  const p = await prod(db, w.ana, w.tA, c, 'Prato com foto', 1000);
  await db.as(w.ana, `insert into public.product_images (tenant_id, product_id, storage_path) values ($1,$2,$3)`, [w.tA, p, `${w.tA}/produtos/prato.jpg`]);
  await assert.rejects(db.as(w.ana, `insert into public.product_images (tenant_id, product_id, storage_path) values ($1,$2,$3)`, [w.tA, p, `${w.tB}/produtos/prato.jpg`]), code('check'));
  await assert.rejects(db.as(w.ana, `insert into public.product_images (tenant_id, product_id, storage_path) values ($1,$2,$3)`, [w.tA, p, `${w.tA}/../${w.tB}/x.jpg`]), code('check'));
});

test('disponibilidade: arquivado, pausado, janela, bloqueio e pausa temporária', async () => {
  const c = await cat(db, w.ana, w.tA, 'Disponibilidade');
  const ok = (p, at = MON_NOON) => db.scalar(null, `select app.product_orderable($1,$2,$3,$4::timestamptz)`, [w.tA, p, w.brA, at]);
  const p = await prod(db, w.ana, w.tA, c, 'Prato do dia', 2000);
  assert.equal(await ok(p), 'ok');
  await db.as(w.ana, `update public.products set status = 'paused' where id = $1`, [p]);
  assert.equal(await ok(p), 'product_paused');
  await db.as(w.ana, `update public.products set status = 'archived' where id = $1`, [p]);
  assert.equal(await ok(p), 'product_archived');
  await db.as(w.ana, `update public.products set status = 'active' where id = $1`, [p]);
  assert.equal(await ok(p), 'ok');
  assert.equal(await db.scalar(null, `select app.product_orderable($1,$2,$3)`, [w.tA, '00000000-0000-0000-0000-000000000000', w.brA]), 'product_not_found');
  // janela: só às segundas, das 11h às 15h (hora de Brasília)
  await db.as(w.ana, `insert into public.product_availability (tenant_id, product_id, weekdays, time_from_min, time_to_min) values ($1,$2,'{1}',660,900)`, [w.tA, p]);
  assert.equal(await ok(p, MON_NOON), 'ok');
  assert.equal(await ok(p, '2026-12-14T19:00:00Z'), 'outside_window');     // 16h
  assert.equal(await ok(p, '2026-12-15T15:00:00Z'), 'outside_window');     // terça
  // bloqueio: domingo nunca (vence a janela)
  await db.as(w.ana, `insert into public.product_availability (tenant_id, product_id, weekdays, is_available) values ($1,$2,'{0,1}',false)`, [w.tA, p]);
  assert.equal(await ok(p, MON_NOON), 'blocked');
  await db.sql(`delete from public.product_availability where product_id = $1`, [p]);
  // pausa temporária
  await db.as(w.ana, `insert into public.product_availability (tenant_id, product_id, paused_until) values ($1,$2,'2026-12-14T20:00:00Z')`, [w.tA, p]);
  assert.equal(await ok(p, MON_NOON), 'paused');
  assert.equal(await ok(p, '2026-12-14T21:00:00Z'), 'ok');
  // categoria desativada
  await db.sql(`delete from public.product_availability where product_id = $1`, [p]);
  await db.as(w.ana, `update public.categories set is_active = false where id = $1`, [c]);
  assert.equal(await ok(p), 'category_inactive');
  await assert.rejects(db.as(w.ana, `insert into public.product_availability (tenant_id, product_id, time_from_min) values ($1,$2,660)`, [w.tA, p]), code('check'));
  // dia da semana inválido não entra
  await assert.rejects(db.as(w.ana, `insert into public.product_availability (tenant_id, product_id, weekdays) values ($1,$2,'{9}')`, [w.tA, p]), code('check'));
});

test('loja aberta: horário no fuso do restaurante, feriado, horário especial e loja pausada', async () => {
  const open = (at, br = w.brA) => db.scalar(null, `select app.is_open($1,$2,$3::timestamptz)`, [w.tA, br, at]);
  assert.equal(await open(MON_NOON), true);                    // 12h
  assert.equal(await open('2026-12-14T13:30:00Z'), false);     // 10h30
  assert.equal(await open('2026-12-15T01:30:00Z'), false);     // 22h30
  assert.equal(await open('2026-12-15T00:59:00Z'), true);      // 21h59
  // 25/12 fechado
  await db.as(w.ana, `insert into public.business_hour_exceptions (tenant_id, branch_id, on_date, closed, reason) values ($1,$2,'2026-12-25',true,'Natal')`, [w.tA, w.brA]);
  assert.equal(await open('2026-12-25T15:00:00Z'), false);
  // 24/12 só até as 14h
  await db.as(w.ana, `insert into public.business_hour_exceptions (tenant_id, branch_id, on_date, closed, opens_min, closes_min) values ($1,$2,'2026-12-24',false,660,840)`, [w.tA, w.brA]);
  assert.equal(await open('2026-12-24T16:00:00Z'), true);      // 13h
  assert.equal(await open('2026-12-24T18:00:00Z'), false);     // 15h
  await assert.rejects(db.as(w.ana, `insert into public.business_hour_exceptions (tenant_id, branch_id, on_date, closed) values ($1,$2,'2026-12-31',false)`, [w.tA, w.brA]), code('check'));
  await assert.rejects(db.as(w.dave, `insert into public.business_hour_exceptions (tenant_id, branch_id, on_date) values ($1,$2,'2026-12-30')`, [w.tA, w.brA]), code('row-level security'));
  // loja pausada fecha tudo
  await db.as(w.ana, `update public.tenant_settings set store_paused = true where tenant_id = $1`, [w.tA]);
  assert.equal(await open(MON_NOON), false);
  await db.as(w.ana, `update public.tenant_settings set store_paused = false where tenant_id = $1`, [w.tA]);
  assert.equal(await open(MON_NOON), true);
});

test('vitrine pública: só pelo slug, só restaurante ativo, sem vazar nada de outro restaurante', async () => {
  const c = await cat(db, w.ana, w.tA, 'Vitrine');
  const vis = await prod(db, w.ana, w.tA, c, 'Visível', 2000);
  const pausado = await prod(db, w.ana, w.tA, c, 'Pausado', 2100);
  const arquivado = await prod(db, w.ana, w.tA, c, 'Arquivado', 2200);
  const semPreco = await prod(db, w.ana, w.tA, c, 'Sem preço', null);
  await db.as(w.ana, `update public.products set status = 'paused' where id = $1`, [pausado]);
  await db.as(w.ana, `update public.products set status = 'archived' where id = $1`, [arquivado]);
  const g = await group(db, w.ana, w.tA, vis, 'Extras', { min: 0, max: 2, options: [['Ovo', 300]] });
  await db.as(w.ana, `update public.product_options set is_available = false where id = $1`, [g.options[0]]);
  const cOculta = await cat(db, w.ana, w.tA, 'Oculta');
  await prod(db, w.ana, w.tA, cOculta, 'Na categoria oculta', 1000);
  await db.as(w.ana, `update public.categories set is_active = false where id = $1`, [cOculta]);

  const menu = (await db.anon(`select public.store_menu('MARMITAS-ANA') as m`)).rows[0].m;   // maiúsculas funcionam
  const cats = Object.fromEntries(menu.categories.map(x => [x.name, x]));
  assert.ok(!cats['Oculta'], 'categoria inativa não aparece');
  const prods = Object.fromEntries(cats['Vitrine'].products.map(x => [x.name, x]));
  assert.equal(prods['Visível'].available, true);
  assert.equal(prods['Visível'].price_cents, 2000);
  assert.equal(prods['Visível'].groups[0].options[0].available, false);
  assert.equal(prods['Pausado'].available, false);
  assert.equal(prods['Pausado'].unavailable_reason, 'product_paused');
  assert.ok(!prods['Arquivado'], 'arquivado não aparece');
  assert.equal(prods['Sem preço'].available, false);
  assert.equal(prods['Sem preço'].unavailable_reason, 'no_price');
  assert.ok(!JSON.stringify(menu).includes('Feijoada'), 'produto do outro restaurante vazou');
  assert.equal(menu.open !== undefined, true);

  const info = (await db.anon(`select public.store_info('marmitas-ana') as i`)).rows[0].i;
  assert.equal(info.name, 'Marmitas da Ana');
  assert.equal(info.branches.length, 1);
  assert.equal(info.hours.length, 7);
  assert.equal((await db.anon(`select public.store_menu('nao-existe') as m`)).rows[0].m, null);
  // unidade de outro restaurante não serve
  assert.equal((await db.anon(`select public.store_menu('marmitas-ana', $1) as m`, [w.brB])).rows[0].m, null);

  // restaurante em implantação e suspenso não aparecem
  const zed = await db.user('zed');
  await db.as(zed, `select public.create_tenant('Em Implantação','em-implantacao')`);
  assert.equal((await db.anon(`select public.store_info('em-implantacao') as i`)).rows[0].i, null);
  await db.as(w.root, `select public.admin_set_tenant_status($1,'suspended','teste de suspensão')`, [w.tB]);
  assert.equal((await db.anon(`select public.store_menu('sabor-do-bob') as m`)).rows[0].m, null);
  await db.as(w.root, `select public.admin_set_tenant_status($1,'active')`, [w.tB]);
  assert.notEqual((await db.anon(`select public.store_info('sabor-do-bob') as i`)).rows[0].i, null);
  // as tabelas continuam fechadas para o visitante
  for (const t of ['products', 'product_prices', 'categories', 'product_options', 'business_hours', 'tenant_settings', 'customers', 'delivery_zones']) {
    await assert.rejects(db.anon(`select * from public.${t}`), code('permission denied'), t);
  }
});

test('limite do plano: produtos acima do limite são recusados, arquivar libera espaço', async () => {
  const zed = await db.user('zed2');
  const t = await db.scalar(zed, `select public.create_tenant('Loja Limite','loja-limite')`);
  const c = await cat(db, zed, t, 'Geral');
  await db.sql(`insert into public.products (tenant_id, category_id, name) select $1, $2, 'P' || g from generate_series(1,59) g`, [t, c]);
  await db.as(zed, `insert into public.products (tenant_id, category_id, name) values ($1,$2,'P60')`, [t, c]);
  await assert.rejects(db.as(zed, `insert into public.products (tenant_id, category_id, name) values ($1,$2,'P61')`, [t, c]), code('plan_limit_products'));
  await db.as(zed, `update public.products set status = 'archived' where tenant_id = $1 and name = 'P1'`, [t]);
  await db.as(zed, `insert into public.products (tenant_id, category_id, name) values ($1,$2,'P61')`, [t, c]);
});

// ───────────── clientes ─────────────
test('clientes: telefone normalizado, único por restaurante; o mesmo número em outro restaurante é permitido', async () => {
  const ins = (uid, t, phone, name = 'João') =>
    db.scalar(uid, `insert into public.customers (tenant_id, name, phone) values ($1,$2,$3) returning id`, [t, name, phone]);
  const c1 = await ins(w.dave, w.tA, '(41) 99999-1234');
  assert.equal(await db.scalar(w.dave, `select phone from public.customers where id = $1`, [c1]), '5541999991234');
  await assert.rejects(ins(w.dave, w.tA, '+55 41 99999 1234', 'Duplicado'), code('duplicate key'));
  await ins(w.bob, w.tB, '41999991234', 'João do Bob');
  await assert.rejects(ins(w.dave, w.tA, '123', 'Curto'), code('check'));
  await assert.rejects(db.as(w.dave, `insert into public.customers (tenant_id, name, email) values ($1,'Mail','sem-arroba')`, [w.tA]), code('check'));
  // isolamento
  assert.equal(await db.scalar(w.ana, `select count(*)::int from public.customers where tenant_id = $1`, [w.tB]), 0);
  assert.equal((await db.as(w.ana, `update public.customers set name = 'X' where tenant_id = $1`, [w.tB])).affectedRows, 0);
  // cozinha e entregador não leem clientes
  assert.equal(await db.scalar(w.kai, `select count(*)::int from public.customers`), 0);
  assert.equal(await db.scalar(w.lia, `select count(*)::int from public.customers`), 0);
});

test('endereços e consentimentos: isolados por restaurante, um padrão por cliente, consentimento ativo único', async () => {
  const cA = await db.scalar(w.dave, `insert into public.customers (tenant_id, name, phone) values ($1,'Maria','41988880001') returning id`, [w.tA]);
  const cB = await db.scalar(w.bob, `insert into public.customers (tenant_id, name, phone) values ($1,'Pedro','41988880002') returning id`, [w.tB]);
  const addr = (uid, t, c, extra = '') => db.scalar(uid,
    `insert into public.customer_addresses (tenant_id, customer_id, street, district, city, state ${extra ? ', is_default' : ''}) values ($1,$2,'Rua A','Centro','Curitiba','PR' ${extra ? ', true' : ''}) returning id`, [t, c]);
  await addr(w.dave, w.tA, cA, 'default');
  await assert.rejects(addr(w.dave, w.tA, cA, 'default'), code('duplicate key'));
  await addr(w.dave, w.tA, cA);
  await assert.rejects(addr(w.dave, w.tA, cB), code('foreign key'));              // cliente de outro restaurante
  await assert.rejects(db.as(w.dave, `insert into public.customer_addresses (tenant_id, customer_id, street, district, city, state) values ($1,$2,'R','C','Curitiba','pr')`, [w.tA, cA]), code('check'));
  await assert.rejects(db.as(w.dave, `insert into public.customer_addresses (tenant_id, customer_id, street, district, city, state, postal_code) values ($1,$2,'R','C','Curitiba','PR','123')`, [w.tA, cA]), code('check'));
  // consentimento: só por função (migração 0019); o servidor define a data e a versão da política
  const cons = (purpose) => db.scalar(w.dave, `select public.record_consent($1,$2,$3)`, [w.tA, cA, purpose]);
  const primeiro = await cons('order_processing');
  assert.equal(await cons('order_processing'), primeiro, 'conceder de novo não duplica');
  await assert.rejects(cons('spam'), code('invalid_purpose'));
  assert.equal(await db.scalar(w.dave, `select public.revoke_consent($1,$2,'order_processing')`, [w.tA, cA]), true);
  assert.notEqual(await cons('order_processing'), primeiro);                       // pode conceder de novo depois de revogar
  assert.equal(await db.scalar(w.ana, `select count(*)::int from public.customer_addresses where tenant_id = $1`, [w.tB]), 0);
});

test('LGPD: eliminação anonimiza o cliente, apaga endereços, revoga consentimentos e a auditoria não guarda dados pessoais', async () => {
  const c = await db.scalar(w.dave, `insert into public.customers (tenant_id, name, phone, email) values ($1,'Carla Souza','41977770001','carla@exemplo.com') returning id`, [w.tA]);
  await db.as(w.dave, `insert into public.customer_addresses (tenant_id, customer_id, street, district, city, state) values ($1,$2,'Rua Secreta','Centro','Curitiba','PR')`, [w.tA, c]);
  await db.as(w.dave, `insert into public.customer_preferences (tenant_id, customer_id, key, value) values ($1,$2,'obs','sem cebola')`, [w.tA, c]);
  await db.scalar(w.dave, `select public.record_consent($1,$2,'marketing')`, [w.tA, c]);
  const dsr = await db.scalar(w.dave, `select public.open_data_request($1,$2,'deletion')`, [w.tA, c]);
  await db.as(w.dave, `update public.customers set name = 'Carla S. Souza' where id = $1`, [c]);
  await assert.rejects(db.as(w.dave, `select public.anonymize_customer($1,$2,$3)`, [w.tA, c, dsr]), code('forbidden'));
  await assert.rejects(db.as(w.bob, `select public.anonymize_customer($1,$2,$3)`, [w.tA, c, dsr]), code('forbidden'));
  await db.as(w.erin, `select public.anonymize_customer($1,$2,$3)`, [w.tA, c, dsr]);
  const row = (await db.sql(`select * from public.customers where id = $1`, [c])).rows[0];
  assert.equal(row.name, 'Cliente anonimizado');
  assert.equal(row.phone, null);
  assert.equal(row.email, null);
  assert.ok(row.anonymized_at);
  assert.equal(await db.scalar(null, `select count(*)::int from public.customer_addresses where customer_id = $1`, [c]), 0);
  assert.equal(await db.scalar(null, `select count(*)::int from public.customer_preferences where customer_id = $1`, [c]), 0);
  assert.equal(await db.scalar(null, `select count(*)::int from public.customer_consents where customer_id = $1 and revoked_at is null`, [c]), 0);
  assert.equal(await db.scalar(null, `select status from public.data_subject_requests where id = $1`, [dsr]), 'done');
  const leaks = await db.scalar(null, `select count(*)::int from public.audit_logs where before::text ~ '(77770001|carla|Carla|Secreta)' or after::text ~ '(77770001|carla|Carla|Secreta)'`);
  assert.equal(leaks, 0, 'o log de auditoria não pode conter dados pessoais de clientes');
  // o telefone fica livre para um novo cadastro
  await db.as(w.dave, `insert into public.customers (tenant_id, name, phone) values ($1,'Novo dono do número','41977770001')`, [w.tA]);
});

// ───────────── regiões e taxas ─────────────
test('regiões: bairro não repete em duas regiões ativas (sem acento nem caixa); atendente só lê', async () => {
  const zone = (uid, t, br, name, districts, active = true) => db.scalar(uid,
    `insert into public.delivery_zones (tenant_id, branch_id, name, districts, is_active) values ($1,$2,$3,$4,$5) returning id`, [t, br, name, districts, active]);
  const z1 = await zone(w.ana, w.tA, w.brA, 'Centro e arredores', ['Centro', 'São Francisco', 'Água Verde']);
  await assert.rejects(zone(w.ana, w.tA, w.brA, 'Outra', ['sao francisco']), code('zone_district_overlap'));
  await assert.rejects(zone(w.ana, w.tA, w.brA, 'CENTRO E ARREDORES', ['Batel']), code('duplicate key'));
  await zone(w.ana, w.tA, w.brA, 'Inativa', ['AGUA VERDE'], false);                      // inativa pode repetir
  await zone(w.bob, w.tB, w.brB, 'Centro e arredores', ['Centro']);                        // outro restaurante: livre
  await assert.rejects(zone(w.ana, w.tA, w.brB, 'Filial alheia', ['Batel']), code('row-level security|foreign key'));
  await assert.rejects(zone(w.dave, w.tA, w.brA, 'Do atendente', ['Batel']), code('row-level security'));
  await assert.rejects(zone(w.ana, w.tA, w.brA, 'Vazia', []), code('check'));
  assert.equal(await db.scalar(w.dave, `select count(*)::int from public.delivery_zones`), 2, 'atendente lê as regiões');
  assert.equal(await db.scalar(w.ana, `select count(*)::int from public.delivery_zones where tenant_id = $1`, [w.tB]), 0);
  assert.equal(await db.scalar(w.kai, `select count(*)::int from public.delivery_zones`), 0, 'cozinha não lê regiões');
  // cadastro de cliente não aceita região de outro restaurante
  const cu = await db.scalar(w.dave, `insert into public.customers (tenant_id, name, phone) values ($1,'Zona','41966660001') returning id`, [w.tA]);
  const zB = await db.scalar(null, `select id from public.delivery_zones where tenant_id = $1`, [w.tB]);
  await assert.rejects(db.as(w.dave, `insert into public.customer_addresses (tenant_id, customer_id, street, district, city, state, delivery_zone_id) values ($1,$2,'R','Centro','Curitiba','PR',$3)`, [w.tA, cu, zB]), code('foreign key'));
  w.z1 = z1;
});

test('taxas: histórico sem sobreposição, pedido mínimo, frete grátis, bairro com acento e quem pode configurar', async () => {
  const quote = (district, subtotal) => db.scalar(null, `select app.delivery_quote($1,$2,$3,$4)`, [w.tA, w.brA, district, subtotal]);
  assert.deepEqual(await quote('Centro', 5000), { deliverable: false, reason: 'district_not_served' }, 'região sem taxa não entrega');
  await assert.rejects(db.as(w.dave, `select public.set_delivery_fee($1,$2,500)`, [w.tA, w.z1]), code('forbidden'));
  await assert.rejects(db.as(w.ana, `select public.set_delivery_fee($1,$2,-1)`, [w.tA, w.z1]), code('invalid_fee'));
  await assert.rejects(db.as(w.bob, `select public.set_delivery_fee($1,$2,500)`, [w.tA, w.z1]), code('forbidden'));
  await assert.rejects(db.as(w.bob, `select public.set_delivery_fee($1,$2,500)`, [w.tB, w.z1]), code('zone_not_found'));
  await db.as(w.ana, `select public.set_delivery_fee($1,$2,500,3000,8000)`, [w.tA, w.z1]);
  let q = await quote('centro', 4000);
  assert.equal(q.deliverable, true); assert.equal(q.fee_cents, 500);
  q = await quote('SÃO FRANCISCO', 4000);
  assert.equal(q.deliverable, true); assert.equal(q.zone, 'Centro e arredores');
  q = await quote('Sao Francisco', 9000);
  assert.equal(q.fee_cents, 0, 'frete grátis acima do valor');
  q = await quote('Centro', 2000);
  assert.equal(q.deliverable, false); assert.equal(q.reason, 'below_zone_minimum'); assert.equal(q.min_order_cents, 3000);
  assert.equal((await quote('Batel', 5000)).reason, 'district_not_served');
  // histórico
  await db.as(w.ana, `select public.set_delivery_fee($1,$2,700)`, [w.tA, w.z1]);
  const h = (await db.sql(`select fee_cents, valid_from, valid_to from public.delivery_fees where zone_id = $1 order by valid_from`, [w.z1])).rows;
  assert.equal(h.length, 2);
  assert.equal(h[0].valid_to.getTime(), h[1].valid_from.getTime());
  assert.equal((await quote('Centro', 4000)).fee_cents, 700);
  await assert.rejects(db.sql(`insert into public.delivery_fees (tenant_id, zone_id, fee_cents, valid_from) values ($1,$2,1, now() - interval '1 hour')`, [w.tA, w.z1]), code('conflicting key|exclusion'));
  await assert.rejects(db.as(w.ana, `insert into public.delivery_fees (tenant_id, zone_id, fee_cents) values ($1,$2,0)`, [w.tA, w.z1]), code('permission denied'));
  // região desativada deixa de atender
  await db.as(w.ana, `update public.delivery_zones set is_active = false where id = $1`, [w.z1]);
  assert.equal((await quote('Centro', 4000)).reason, 'district_not_served');
  await db.as(w.ana, `update public.delivery_zones set is_active = true where id = $1`, [w.z1]);
});

test('vitrine: cotação e lista de regiões pelo slug, sem expor outro restaurante', async () => {
  const q = (await db.anon(`select public.store_delivery_quote('marmitas-ana', $1, 'Água Verde', 4000) as q`, [w.brA])).rows[0].q;
  assert.equal(q.deliverable, true); assert.equal(q.fee_cents, 700);
  assert.equal((await db.anon(`select public.store_delivery_quote('marmitas-ana', $1, 'Centro', 4000) as q`, [w.brB])).rows[0].q, null, 'unidade de outro restaurante');
  assert.equal((await db.anon(`select public.store_delivery_quote('nao-existe', $1, 'Centro', 4000) as q`, [w.brA])).rows[0].q, null);
  const zs = (await db.anon(`select public.store_zones('marmitas-ana', $1) as z`, [w.brA])).rows[0].z;
  assert.equal(zs.length, 1);
  assert.deepEqual(zs[0].districts, ['Centro', 'São Francisco', 'Água Verde']);
  assert.equal((await db.anon(`select public.store_zones('marmitas-ana', $1) as z`, [w.brB])).rows[0].z.length, 0);
});
