import { bootDemo } from './node-boot.mjs';
const { pg, driver, close } = await bootDemo({ seed: false });
const f = await pg.query(`select p.proname, pg_get_function_identity_arguments(p.oid) as args, pg_get_function_result(p.oid) as res
  from pg_proc p join pg_namespace n on n.oid=p.pronamespace
  where n.nspname='public' and has_function_privilege('authenticated', p.oid, 'execute')
    and not exists (select 1 from pg_depend d where d.objid = p.oid and d.deptype = 'e') order by 1`);
for (const r of f.rows) console.log(`${r.proname}(${r.args.replace(/\bp_/g,'').replace(/ uuid/g,':u').replace(/ text/g,':t').replace(/ integer/g,':i').replace(/ jsonb/g,':j').replace(/ boolean/g,':b').replace(/timestamp with time zone/g,'ts')}) -> ${r.res.slice(0,40)}`);
const p = await pg.query(`select r.key, string_agg(rp.permission_key, ' ' order by rp.permission_key) perms from public.roles r join public.role_permissions rp on rp.role_id=r.id where r.tenant_id is null group by r.key`).catch(e=>({rows:[{key:'err',perms:e.message}]}));
console.log('\nROLES'); for (const r of p.rows) console.log(r.key, ':', r.perms);
const t = await pg.query(`select table_name from information_schema.tables where table_schema='public' order by 1`);
console.log('\nTABLES', t.rows.map(r=>r.table_name).join(' '));
await close();
