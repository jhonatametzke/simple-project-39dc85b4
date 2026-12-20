import { bootDemo } from './node-boot.mjs';
const { pg, close } = await bootDemo({ seed: false });
const t = await pg.query(`select table_name from information_schema.tables where table_schema='public' order by 1`);
console.log('TABLES', t.rows.map(r=>r.table_name).join(' '));
const p = await pg.query(`select key, description from public.permissions order by key`).catch(e=>({rows:[{key:'err',description:e.message}]}));
console.log('PERMS', p.rows.map(r=>r.key).join(' '));
const c = async (tbl) => (await pg.query(`select column_name from information_schema.columns where table_schema='public' and table_name=$1 order by ordinal_position`,[tbl])).rows.map(r=>r.column_name).join(',');
for (const tbl of ['users','profiles','delivery_drivers','delivery_zones','delivery_fees','categories','product_option_groups','product_options','product_prices','business_hours','branches','tenant_memberships','roles','data_subject_requests','message_log','notifications','inventory_movements','recipe_items','payment_provider_accounts','platform_admins','support_access_grants','audit_logs','customer_addresses','plans','tenants'])
  console.log(tbl+':', await c(tbl) || '(nao existe)');
await close();
