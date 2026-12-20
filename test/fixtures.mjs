// Cenário comum dos testes: dois restaurantes ativos (A e B), equipe do A, administrador do SaaS.
//   Ana = dona do A · Bob = dono do B · Dave = atendente do A · Erin = gerente do A
//   Kai = cozinha do A · Lia = entregadora do A (usuário) · Fin = financeiro do A
// Horário: todos os dias, das 11h às 22h (hora de Brasília).

export async function world(db, { hours = [660, 1320] } = {}) {
  const w = {};
  const names = ['ana', 'bob', 'dave', 'erin', 'kai', 'lia', 'fin', 'root'];
  const ids = await Promise.all(names.map(n => db.user(n)));
  names.forEach((n, i) => { w[n] = ids[i]; });
  await db.sql(`insert into public.platform_admins (user_id, level) values ($1, 'admin')`, [w.root]);

  w.tA = await db.scalar(w.ana, `select public.create_tenant('Marmitas da Ana','marmitas-ana')`);
  w.tB = await db.scalar(w.bob, `select public.create_tenant('Sabor do Bob','sabor-do-bob')`);
  w.brA = await db.scalar(null, `select id from public.branches where tenant_id = $1`, [w.tA]);
  w.brB = await db.scalar(null, `select id from public.branches where tenant_id = $1`, [w.tB]);

  for (const [owner, t, br] of [[w.ana, w.tA, w.brA], [w.bob, w.tB, w.brB]]) {
    await db.as(owner, `update public.branches set street='Rua das Flores', number='10', district='Centro', city='Curitiba', state='PR' where id = $1`, [br]);
    await db.as(w.root, `select public.admin_set_subscription($1,'active','pro')`, [t]);
    for (let d = 0; d < 7; d++) {
      await db.as(owner, `insert into public.business_hours (tenant_id, branch_id, weekday, opens_min, closes_min) values ($1,$2,$3,$4,$5)`, [t, br, d, hours[0], hours[1]]);
    }
    await db.as(owner, `select public.activate_tenant($1)`, [t]);
  }
  await db.as(w.ana, `select public.add_member($1,$2,'attendant')`, [w.tA, w.dave]);
  await db.as(w.ana, `select public.add_member($1,$2,'manager')`, [w.tA, w.erin]);
  await db.as(w.ana, `select public.add_member($1,$2,'kitchen')`, [w.tA, w.kai]);
  await db.as(w.ana, `select public.add_member($1,$2,'driver')`, [w.tA, w.lia]);
  await db.as(w.ana, `select public.add_member($1,$2,'finance')`, [w.tA, w.fin]);
  return w;
}

export const cat = (db, uid, tenant, name) =>
  db.scalar(uid, `insert into public.categories (tenant_id, name) values ($1,$2) returning id`, [tenant, name]);

export async function prod(db, uid, tenant, category, name, priceCents, extra = {}) {
  const id = await db.scalar(uid,
    `insert into public.products (tenant_id, category_id, name, kind) values ($1,$2,$3,$4) returning id`,
    [tenant, category, name, extra.kind ?? 'simple']);
  if (priceCents !== null) await db.as(uid, `select public.set_product_price($1,$2,null,$3)`, [tenant, id, priceCents]);
  return id;
}

/** grupo de opções com opções; devolve { group, options: [ids] } */
export async function group(db, uid, tenant, product, name, { min = 0, max = 1, role = 'extra', options = [] } = {}) {
  const g = await db.scalar(uid,
    `insert into public.product_option_groups (tenant_id, product_id, name, role, min_choices, max_choices) values ($1,$2,$3,$4,$5,$6) returning id`,
    [tenant, product, name, role, min, max]);
  const ids = [];
  for (const [oname, delta] of options) {
    ids.push(await db.scalar(uid,
      `insert into public.product_options (tenant_id, group_id, name, price_delta_cents) values ($1,$2,$3,$4) returning id`,
      [tenant, g, oname, delta ?? 0]));
  }
  return { group: g, options: ids };
}

/** Cenário de vendas do restaurante A: produtos, opções e região de entrega. */
export async function shop(db, w) {
  const x = {};
  x.cat = await cat(db, w.ana, w.tA, 'Marmitas');
  x.simple = await prod(db, w.ana, w.tA, x.cat, 'Marmita Tradicional', 2500);
  x.build = await prod(db, w.ana, w.tA, x.cat, 'Monte sua marmita', 2200, { kind: 'customizable' });
  x.prot = await group(db, w.ana, w.tA, x.build, 'Proteína', { min: 1, max: 1, role: 'protein', options: [['Frango', 0], ['Bife', 500]] });
  x.sides = await group(db, w.ana, w.tA, x.build, 'Acompanhamentos', { min: 0, max: 2, role: 'side', options: [['Arroz', 0], ['Feijão', 0], ['Farofa', 150]] });
  x.other = await prod(db, w.ana, w.tA, x.cat, 'Outro prato', 1800);
  const otherGroup = await group(db, w.ana, w.tA, x.other, 'Molho', { min: 0, max: 1, options: [['Barbecue', 100]] });
  x.foreignOption = otherGroup.options[0];
  x.zone = await db.scalar(w.ana, `insert into public.delivery_zones (tenant_id, branch_id, name, districts) values ($1,$2,'Centro',array['Centro','São Francisco']) returning id`, [w.tA, w.brA]);
  await db.as(w.ana, `select public.set_delivery_fee($1,$2,600,0,null)`, [w.tA, x.zone]);
  return x;
}
