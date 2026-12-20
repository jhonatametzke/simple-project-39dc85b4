// Auditoria do catálogo do banco: lê o que o Postgres realmente tem (não o que as migrações dizem) e imprime achados.
// Uso: node scripts/auditoria-catalogo.mjs   (sobe o banco de demonstração em memória; nada é gravado em disco nem enviado a lugar nenhum)
import { bootDemo } from '../panel/dev/node-boot.mjs';

const { pg, close } = await bootDemo({ seed: false });
const q = async (sql, params) => (await pg.query(sql, params)).rows;
const out = {};

// 1. tabelas de public: RLS ligado? tem política? tem tenant_id?
out.tabelas = await q(`
  select c.relname as tabela, c.relrowsecurity as rls, c.relforcerowsecurity as forcado,
         (select count(*)::int from pg_policy p where p.polrelid = c.oid) as politicas,
         exists (select 1 from pg_attribute a where a.attrelid = c.oid and a.attname = 'tenant_id' and not a.attisdropped) as tem_tenant,
         has_table_privilege('anon', c.oid, 'select,insert,update,delete') as anon_acessa,
         (has_table_privilege('authenticated', c.oid, 'insert') or has_table_privilege('authenticated', c.oid, 'update') or has_table_privilege('authenticated', c.oid, 'delete')) as auth_escreve,
         has_table_privilege('authenticated', c.oid, 'select') as auth_le
    from pg_class c join pg_namespace n on n.oid = c.relnamespace
   where n.nspname = 'public' and c.relkind in ('r','p') order by 1`);

// 2. visões em public e se respeitam o RLS de quem consulta
out.visoes = await q(`
  select c.relname as visao, coalesce((select option_value from pg_options_to_table(c.reloptions) where option_name = 'security_invoker'), 'false') as security_invoker,
         has_table_privilege('anon', c.oid, 'select') as anon_le, has_table_privilege('authenticated', c.oid, 'select') as auth_le
    from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname = 'public' and c.relkind in ('v','m') order by 1`);

// 3. funções expostas (public): definer? search_path fixo? quem executa?
out.funcoes = await q(`
  select p.proname as funcao, p.prosecdef as definer,
         coalesce(exists (select 1 from unnest(coalesce(p.proconfig, '{}')) cfg where cfg like 'search_path=%'), false) as search_path_fixo,
         has_function_privilege('anon', p.oid, 'execute') as anon_executa,
         has_function_privilege('authenticated', p.oid, 'execute') as auth_executa,
         has_function_privilege('service_role', p.oid, 'execute') as service_executa,
         has_function_privilege('public', p.oid, 'execute') as publico_executa
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' and p.prokind = 'f' order by 1`);

// 4. funções do schema app (internas): não deveriam ser chamáveis por anon
out.app_expostas = await q(`
  select p.proname as funcao, p.prosecdef as definer,
         coalesce(exists (select 1 from unnest(coalesce(p.proconfig, '{}')) cfg where cfg like 'search_path=%'), false) as search_path_fixo,
         has_function_privilege('anon', p.oid, 'execute') as anon_executa, has_function_privilege('authenticated', p.oid, 'execute') as auth_executa,
         has_schema_privilege('anon', 'app', 'usage') as anon_usa_schema
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'app' and p.prokind = 'f' order by 1`);

// 5. dinheiro e tempo: tipos
out.tipos_dinheiro = await q(`
  select table_name as tabela, column_name as coluna, data_type as tipo from information_schema.columns
   where table_schema = 'public' and (column_name ~ '(cents|amount|price|total|fee|cost|value)' ) and data_type not in ('bigint','integer','smallint') order by 1,2`);
out.cents_sem_check = await q(`
  select c.relname as tabela, a.attname as coluna from pg_attribute a join pg_class c on c.oid = a.attrelid join pg_namespace n on n.oid = c.relnamespace
   where n.nspname = 'public' and c.relkind = 'r' and a.attname ~ '_cents$' and not a.attisdropped
     and not exists (select 1 from pg_constraint k where k.conrelid = c.oid and k.contype = 'c' and pg_get_constraintdef(k.oid) like '%' || a.attname || '%') order by 1,2`);
out.tempo_sem_fuso = await q(`
  select table_name as tabela, column_name as coluna from information_schema.columns
   where table_schema = 'public' and data_type = 'timestamp without time zone' order by 1,2`);

// 6. chaves estrangeiras sem índice de apoio (custo de DELETE/JOIN) e FKs que não carregam tenant_id
out.fk_sem_indice = await q(`
  select c.conrelid::regclass::text as tabela, c.conname as fk, pg_get_constraintdef(c.oid) as def
    from pg_constraint c join pg_namespace n on n.oid = c.connamespace
   where c.contype = 'f' and n.nspname = 'public'
     and not exists (select 1 from pg_index i where i.indrelid = c.conrelid and (i.indkey::int2[])[0:cardinality(c.conkey)-1] = c.conkey)
   order by 1,2`);
out.fk_sem_tenant = await q(`
  select c.conrelid::regclass::text as tabela, c.conname as fk, pg_get_constraintdef(c.oid) as def
    from pg_constraint c join pg_namespace n on n.oid = c.connamespace
   where c.contype = 'f' and n.nspname = 'public'
     and exists (select 1 from pg_attribute a where a.attrelid = c.conrelid and a.attname = 'tenant_id' and not a.attisdropped)
     and pg_get_constraintdef(c.oid) not like '%tenant_id%' and c.confrelid::regclass::text <> 'tenants'
   order by 1,2`);

// 7. trilha de auditoria e tabelas só de inclusão
out.gatilhos = await q(`
  select c.relname as tabela, string_agg(t.tgname, ', ' order by t.tgname) as gatilhos
    from pg_trigger t join pg_class c on c.oid = t.tgrelid join pg_namespace n on n.oid = c.relnamespace
   where n.nspname = 'public' and not t.tgisinternal group by 1 order by 1`);

// 8. extensões e papéis
out.extensoes = await q(`select extname from pg_extension order by 1`);
out.papeis = await q(`select rolname, rolsuper, rolbypassrls from pg_roles where rolname in ('anon','authenticated','service_role','postgres') order by 1`);

console.log(JSON.stringify(out));
await close();
