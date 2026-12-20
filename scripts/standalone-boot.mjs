// «boot.mjs» da página única do painel (scripts/build-panel-standalone.mjs troca o panel/js/boot.mjs por este).
// Aqui não há servidor nem rede: o motor do banco (PGlite = Postgres em WebAssembly), os arquivos dele e as migrações vêm DENTRO da página
// (variáveis BIN e BOOT_INFO, preparadas pelo construtor), e o banco fica só na memória da aba: ao fechar a página, some. Nada sai do computador.
import { PGlite } from 'pglite/index.js';
import { createDriver, installSchema } from './driver.mjs';
import { createApi } from './api.mjs';
import { seedDemo } from './seed.mjs';

const say = t => { console.info('[boot]', t); const el = document.getElementById('boot-msg'); if (el) el.textContent = t; };
const pause = () => new Promise(r => setTimeout(r, 30));                       // deixa o navegador desenhar a mensagem antes do trabalho pesado

/** Sem banco guardado, «refazer do zero» é só recarregar a página. */
export const requestReset = () => {};

const b64 = s => { const bin = atob(s); const u = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i); return u; };
const gunzip = async u8 => new Uint8Array(await new Response(new Blob([u8]).stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer());

// O PGlite busca os pacotes das extensões com fetch(). Aqui eles já estão na página: um endereço de mentira (mf-virtual:) devolve os bytes
// sem rede; qualquer outro endereço segue para o fetch de verdade.
const VIRTUAL = {};
const realFetch = window.fetch.bind(window);
window.fetch = (input, init) => {
  const url = String(input?.url ?? input);
  return url.startsWith('mf-virtual:') ? Promise.resolve(new Response(VIRTUAL[url.slice('mf-virtual:'.length)])) : realFetch(input, init);
};
const extension = (name, bytes) => { VIRTUAL[name] = bytes; return { name, setup: async () => ({ bundlePath: `mf-virtual:${name}` }) }; };

export async function bootDatabase() {
  say('Abrindo o motor do banco (1 de 3)…'); await pause();
  const [wasm, data] = await Promise.all([gunzip(b64(BIN.wasm)), gunzip(b64(BIN.data))]);
  const wasmModule = await WebAssembly.compile(wasm);
  const pg = new PGlite({                                                      // sem dataDir: o banco fica só na memória
    wasmModule, fsBundle: new Blob([data]), relaxedDurability: true,
    extensions: { btree_gist: extension('btree_gist', b64(BIN.btree_gist)), pgcrypto: extension('pgcrypto', b64(BIN.pgcrypto)) },
  });
  await pg.waitReady;
  const driver = createDriver(pg);
  say('Criando as tabelas (2 de 3)…'); await pause();
  await installSchema(pg, BOOT_INFO);
  say('Criando o restaurante de demonstração (3 de 3)…'); await pause();
  await seedDemo(driver);
  return { driver, api: createApi(driver), persisted: false, fresh: true };
}
