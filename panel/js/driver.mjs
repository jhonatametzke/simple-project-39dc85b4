// Driver do banco local (PGlite). Roda igual no navegador e no Node: recebe uma instância PGlite pronta.
// Simula o que o Supabase faz na frente do Postgres: cada chamada roda com o papel (anon, authenticated, service_role) e o usuário
// (auth.uid()) do chamador, então a RLS e as permissões do banco valem exatamente como valeriam em produção.

export function createDriver(pg) {
  let queue = Promise.resolve();                       // uma conexão só: serializa para não misturar papel/usuário entre chamadas
  function run(role, uid, sql, params) {
    const job = queue.then(async () => {
      if (role !== 'postgres') {
        await pg.exec(`set role ${role}`);
        await pg.query(`select set_config('request.jwt.claim.sub', $1, false)`, [uid ?? '']);
      }
      try { return await pg.query(sql, params); }
      finally {
        await pg.exec(`reset role`);
        await pg.query(`select set_config('request.jwt.claim.sub', '', false)`);
      }
    });
    queue = job.catch(() => {});
    return job;
  }
  return {
    pg,
    sql: (sql, params) => run('postgres', null, sql, params),              // administração do banco (instalação, demonstração)
    as: (uid, sql, params) => run('authenticated', uid, sql, params),
    svc: (sql, params) => run('service_role', null, sql, params),
    anon: (sql, params) => run('anon', null, sql, params),
    async user(name, email, password) {
      const r = await run('postgres', null, `insert into auth.users (email, raw_user_meta_data) values ($1, $2) returning id`,
        [email ?? `${name.toLowerCase().replace(/\s+/g, '.')}@demo.local`, JSON.stringify({ name })]);
      if (password) await run('postgres', null, `select auth.set_password($1, $2)`, [r.rows[0].id, password]);   // só o hash fica no banco
      return r.rows[0].id;
    },
    async scalar(uid, sql, params) {
      const r = uid === null ? await run('postgres', null, sql, params) : await run('authenticated', uid, sql, params);
      return r.rows[0] ? Object.values(r.rows[0])[0] : undefined;
    },
  };
}

/** Instala o ambiente de demonstração: substituto do Supabase + migrações em ordem. `boot` = { stub, migrations: [{ name, sql }] }. */
export async function installSchema(pg, boot) {
  await pg.exec(boot.stub);
  for (const m of boot.migrations) {
    try { await pg.exec(m.sql); }
    catch (e) { e.message = `[${m.name}] ${e.message}`; throw e; }
  }
}
