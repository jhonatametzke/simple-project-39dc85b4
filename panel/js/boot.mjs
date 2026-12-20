// Sobe o banco de demonstração dentro do navegador (PGlite = Postgres em WebAssembly) e guarda no IndexedDB deste navegador.
// Nada sai desta máquina. O nome do banco leva a versão das migrações: se elas mudarem (ou o usuário pedir "refazer"), nasce um banco novo
// e os antigos são apagados em segundo plano.
import { PGlite } from '/vendor/pglite/index.js';
import { btree_gist } from '/vendor/pglite/contrib/btree_gist.js';
import { pgcrypto } from '/vendor/pglite/contrib/pgcrypto.js';
import { createDriver, installSchema } from './driver.mjs';
import { createApi } from './api.mjs';
import { seedDemo } from './seed.mjs';

const say = t => { console.info('[boot]', t); const el = document.getElementById('boot-msg'); if (el) el.textContent = t; };
const open = persistName => new PGlite(persistName ? `idb://${persistName}` : undefined, { extensions: { btree_gist, pgcrypto }, relaxedDurability: true });

/** Pede para refazer a demonstração do zero na próxima abertura. */
export const requestReset = () => {
  localStorage.setItem('mf-db-n', String(Number(localStorage.getItem('mf-db-n') ?? 0) + 1));
  for (const k of ['mf-session', 'mf-user', 'mf-tenant', 'mf-branch']) localStorage.removeItem(k);
};

async function dropOldDatabases(keep) {
  try {
    for (const d of (await indexedDB.databases?.()) ?? []) {
      if (d.name?.startsWith('/pglite/marmitaflow-') && d.name !== `/pglite/${keep}`) indexedDB.deleteDatabase(d.name);
    }
  } catch { /* a limpeza é opcional */ }
}

export async function bootDatabase() {
  say('Lendo a versão do banco…');
  const info = await (await fetch('/boot.json')).json();
  const name = `marmitaflow-${info.version.slice(0, 8)}-${localStorage.getItem('mf-db-n') ?? 0}`;
  say('Abrindo o banco no navegador…');
  let persisted = true, pg = open(name);
  try { await pg.waitReady; }
  catch (e) { console.warn('IndexedDB indisponível, usando memória:', e.message); persisted = false; pg = open(null); await pg.waitReady; }
  const driver = createDriver(pg);
  const has = (await pg.query(`select to_regclass('public.tenants') is not null as ok`)).rows[0].ok;
  if (!has) {
    say('Criando o banco (migrações)…');
    await installSchema(pg, info);
    say('Criando o restaurante de demonstração…');
    await seedDemo(driver);
    for (const k of ['mf-session', 'mf-user', 'mf-tenant', 'mf-branch']) localStorage.removeItem(k);
  }
  if (persisted) dropOldDatabases(name);
  return { driver, api: createApi(driver), persisted, fresh: !has };
}
