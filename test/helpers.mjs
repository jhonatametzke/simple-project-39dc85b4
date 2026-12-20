// Ambiente de teste: Postgres 17 em memória (PGlite) com um substituto do ambiente Supabase
// (papéis anon/authenticated/service_role, schema auth, auth.uid()) e as migrações aplicadas em ordem.
import { PGlite } from '@electric-sql/pglite';
import { btree_gist } from '@electric-sql/pglite/contrib/btree_gist';
import { pgcrypto } from '@electric-sql/pglite/contrib/pgcrypto';
import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url));
const MIGRATIONS = join(here, '..', 'db', 'migrations');

const BASE_STUB = `
create role anon nologin;
create role authenticated nologin;
create role service_role nologin bypassrls;
create schema auth;
create table auth.users (
  id uuid primary key default gen_random_uuid(),
  email text unique,
  raw_user_meta_data jsonb not null default '{}'::jsonb
);
create function auth.uid() returns uuid language sql stable as $$
  select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid
$$;
grant usage on schema auth, public to anon, authenticated, service_role;
grant execute on function auth.uid() to anon, authenticated, service_role;
alter default privileges in schema public grant all on tables to anon, authenticated, service_role;
alter default privileges in schema public grant all on functions to anon, authenticated, service_role;
alter default privileges in schema public grant all on sequences to anon, authenticated, service_role;
`;
// o login (GoTrue) fica num arquivo à parte: db/local/auth_stub.sql
export const SUPABASE_STUB = BASE_STUB + readFileSync(join(here, '..', 'db', 'local', 'auth_stub.sql'), 'utf8');

export async function newDb(opts = {}) {
  const pg = new PGlite({ extensions: { btree_gist, pgcrypto } });
  await pg.exec(SUPABASE_STUB);
  const files = readdirSync(MIGRATIONS).filter(f => f.endsWith('.sql')).sort();
  for (const f of files) {
    if (opts.upTo && f > opts.upTo) break;
    try { await pg.exec(readFileSync(join(MIGRATIONS, f), 'utf8')); }
    catch (e) { e.message = `[${f}] ${e.message}`; throw e; }
  }
  let n = 0;

  async function run(role, uid, sql, params) {
    if (role !== 'postgres') {
      await pg.exec(`set role ${role}`);
      await pg.query(`select set_config('request.jwt.claim.sub', $1, false)`, [uid ?? '']);
    }
    try { return await pg.query(sql, params); }
    finally {
      await pg.exec(`reset role`);
      await pg.query(`select set_config('request.jwt.claim.sub', '', false)`);
    }
  }

  return {
    pg,
    /** consulta como superusuário (preparar dados, conferir o estado real) */
    sql: (sql, params) => run('postgres', null, sql, params),
    /** consulta como usuário autenticado, sujeita a RLS */
    as: (uid, sql, params) => run('authenticated', uid, sql, params),
    /** consulta como service_role (funções de servidor: webhook, rotinas) */
    svc: (sql, params) => run('service_role', null, sql, params),
    /** consulta sem login */
    anon: (sql, params) => run('anon', null, sql, params),
    /** cria um usuário de autenticação e devolve o id */
    async user(name) {
      n += 1;
      const r = await pg.query(
        `insert into auth.users (email, raw_user_meta_data) values ($1, $2) returning id`,
        [`${name}${n}@teste.local`, JSON.stringify({ name })]);
      return r.rows[0].id;
    },
    /** primeira linha da primeira coluna */
    async scalar(uid, sql, params) {
      const r = uid === null ? await run('postgres', null, sql, params) : await run('authenticated', uid, sql, params);
      return r.rows[0] ? Object.values(r.rows[0])[0] : undefined;
    },
    async close() { await pg.close(); },
  };
}
