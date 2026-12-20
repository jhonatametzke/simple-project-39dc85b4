// Sobe o banco de demonstração no Node (mesmo código do navegador). Usado pelo teste do painel e por scripts de exploração.
import { PGlite } from '@electric-sql/pglite';
import { btree_gist } from '@electric-sql/pglite/contrib/btree_gist';
import { pgcrypto } from '@electric-sql/pglite/contrib/pgcrypto';
import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { SUPABASE_STUB } from '../../test/helpers.mjs';
import { createDriver, installSchema } from '../js/driver.mjs';
import { createApi } from '../js/api.mjs';
import { seedDemo } from '../js/seed.mjs';

const dir = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'db', 'migrations');

export async function bootDemo({ seed = true } = {}) {
  const pg = new PGlite({ extensions: { btree_gist, pgcrypto } });
  const migrations = readdirSync(dir).filter(f => f.endsWith('.sql')).sort().map(name => ({ name, sql: readFileSync(join(dir, name), 'utf8') }));
  await installSchema(pg, { stub: SUPABASE_STUB, migrations });
  const driver = createDriver(pg);
  const api = createApi(driver);
  const demo = seed ? await seedDemo(driver) : null;
  return { pg, driver, api, demo, close: () => pg.close() };
}
