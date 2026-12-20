// Auditoria de isolamento: com dois restaurantes de verdade (demonstração), tenta LER e ESCREVER dados do outro restaurante em todas as
// tabelas e mostra, por papel, o que cada pessoa enxerga. Toda tentativa de escrita roda numa transação que é sempre desfeita.
// Uso: node scripts/auditoria-isolamento.mjs   (banco em memória; nada é gravado em disco nem enviado a lugar nenhum)
import { bootDemo } from '../panel/dev/node-boot.mjs';

const { pg, driver, close } = await bootDemo({ seed: true });
const rows = async (sql, p) => (await pg.query(sql, p)).rows;
const uid = async email => (await rows(`select id from auth.users where email = $1`, [email]))[0].id;
const U = Object.fromEntries(await Promise.all(['ana', 'erin', 'dave', 'kai', 'lia', 'fin', 'bob', 'root'].map(async k => [k, await uid(`${k}@demo.local`)])));
const tA = (await rows(`select id from public.tenants where slug = 'marmitaria-da-ana'`))[0].id;
const tB = (await rows(`select id from public.tenants where slug = 'sabor-do-bob'`))[0].id;

/** Roda `sql` como `user` (ou anônimo) dentro de uma transação desfeita; devolve { n, error }. */
async function probe(user, sql, params = []) {
  await pg.exec('begin');
  try {
    await pg.exec(`set local role ${user ? 'authenticated' : 'anon'}`);
    await pg.query(`select set_config('request.jwt.claim.sub', $1, true)`, [user ?? '']);
    const r = await pg.query(sql, params);
    return { n: r.rows.length, rows: r.rows };
  } catch (e) { return { n: 0, error: e.message.slice(0, 140) }; }
  finally { await pg.exec('rollback').catch(() => {}); }
}

const tabelas = await rows(`
  select c.relname as t, exists (select 1 from pg_attribute a where a.attrelid = c.oid and a.attname = 'tenant_id' and not a.attisdropped) as tem_tenant,
         (has_table_privilege('authenticated', c.oid, 'insert') or has_table_privilege('authenticated', c.oid, 'update') or has_table_privilege('authenticated', c.oid, 'delete')) as escreve
    from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname = 'public' and c.relkind = 'r' order by 1`);
const doTenant = tabelas.filter(x => x.tem_tenant);
const out = { restaurantes: { A: 'Marmitaria da Ana', B: 'Sabor do Bob' } };

// 1. leitura cruzada: dono de B lê linhas de A, e vice-versa (esperado: 0 em todas as tabelas)
out.leitura_cruzada = [];
for (const [quem, user, alvo] of [['bob lê A', U.bob, tA], ['ana lê B', U.ana, tB], ['kai (cozinha de A) lê B', U.kai, tB], ['dave (atendente de A) lê B', U.dave, tB]]) {
  for (const t of doTenant) {
    const r = await probe(user, `select 1 from public.${t.t} where tenant_id = $1 limit 1`, [alvo]);
    if (r.n > 0) out.leitura_cruzada.push(`${quem}: ${t.t}`);
    if (r.error && !/permission denied/.test(r.error)) out.leitura_cruzada.push(`${quem}: ${t.t} ERRO ${r.error}`);
  }
}

// 2. escrita cruzada nas tabelas em que o usuário logado escreve direto: editar, apagar e inserir no outro restaurante
out.escrita_cruzada = [];
out.escrita_inconclusiva = [];
for (const t of doTenant.filter(x => x.escreve)) {
  const amostra = (await rows(`select row_to_json(x) as j from public.${t.t} x where tenant_id = $1 limit 1`, [tA]))[0];
  const up = await probe(U.bob, `update public.${t.t} set tenant_id = tenant_id where tenant_id = $1 returning 1`, [tA]);
  if (up.n > 0) out.escrita_cruzada.push(`UPDATE de bob em A: ${t.t} (${up.n} linhas)`);
  const del = await probe(U.bob, `delete from public.${t.t} where tenant_id = $1 returning 1`, [tA]);
  if (del.n > 0) out.escrita_cruzada.push(`DELETE de bob em A: ${t.t} (${del.n} linhas)`);
  if (amostra) {
    const ins = await probe(U.bob, `insert into public.${t.t} select * from json_populate_record(null::public.${t.t}, $1::json) returning 1`, [JSON.stringify(amostra.j)]);
    if (ins.n > 0) out.escrita_cruzada.push(`INSERT de bob em A: ${t.t}`);
    else if (!/row-level security|permission denied/.test(ins.error ?? '')) out.escrita_inconclusiva.push(`INSERT ${t.t}: ${ins.error}`);
    // mudar a própria linha de restaurante: ana move uma linha dela para B
    const mv = await probe(U.ana, `update public.${t.t} set tenant_id = $2 where tenant_id = $1 returning 1`, [tA, tB]);
    if (mv.n > 0) out.escrita_cruzada.push(`ana MOVEU linha de A para B: ${t.t}`);
    else if (mv.error && !/row-level security|permission denied|foreign key|violates/.test(mv.error)) out.escrita_inconclusiva.push(`MOVER ${t.t}: ${mv.error}`);
  }
}

// 3. visitante anônimo: nenhuma tabela
out.anonimo_le = [];
for (const t of tabelas) { const r = await probe(null, `select 1 from public.${t.t} limit 1`); if (r.n > 0 || (r.error && !/permission denied/.test(r.error))) out.anonimo_le.push(t.t); }

// 4. tabelas sem tenant_id: o que cada um enxerga
out.sem_tenant = {};
for (const t of ['users', 'tenants', 'platform_admins', 'plans', 'permissions', 'role_permissions']) {
  out.sem_tenant[t] = {};
  for (const [k, user] of Object.entries({ ana: U.ana, bob: U.bob, kai: U.kai, root: U.root })) { const r = await probe(user, `select count(*)::int as n from public.${t}`); out.sem_tenant[t][k] = r.error ? 'negado' : r.rows[0].n; }
  out.sem_tenant[t].total = (await rows(`select count(*)::int as n from public.${t}`))[0].n;
}

// 5. o que cada papel de A enxerga do PRÓPRIO restaurante (tabelas com pelo menos 1 linha visível)
out.visivel_por_papel = {};
for (const [k, user] of Object.entries({ ana: U.ana, erin: U.erin, dave: U.dave, kai: U.kai, lia: U.lia, fin: U.fin })) {
  const ok = [];
  for (const t of doTenant) { const r = await probe(user, `select 1 from public.${t.t} where tenant_id = $1 limit 1`, [tA]); if (r.n > 0) ok.push(t.t); }
  out.visivel_por_papel[k] = ok;
}

// 6. colunas sensíveis: quem lê telefone/e-mail/endereço de cliente (LGPD)
out.pii = {};
for (const [k, user] of Object.entries({ ana: U.ana, dave: U.dave, kai: U.kai, lia: U.lia, fin: U.fin })) {
  const c = await probe(user, `select phone, email from public.customers where tenant_id = $1 limit 1`, [tA]);
  out.pii[k] = { customers: c.error ? 'negado' : c.n ? 'lê' : 'vazio' };
  const o = await probe(user, `select customer_snapshot from public.orders where tenant_id = $1 limit 1`, [tA]);
  out.pii[k].orders = o.error ? 'negado' : o.n ? 'lê' : 'vazio';
}

// 7. políticas das tabelas com escrita direta
out.politicas = await rows(`
  select c.relname as tabela, p.polname as politica, case p.polcmd when 'r' then 'select' when 'a' then 'insert' when 'w' then 'update' when 'd' then 'delete' else 'all' end as cmd,
         pg_get_expr(p.polqual, p.polrelid) as using_expr, pg_get_expr(p.polwithcheck, p.polrelid) as check_expr
    from pg_policy p join pg_class c on c.oid = p.polrelid where c.relnamespace = 'public'::regnamespace order by 1, 3`);

console.log(JSON.stringify(out));
await close();
