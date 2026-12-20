// Camada mínima de Vite, só para o preview do Lovable (e para quem preferir `npm run dev`).
// O MarmitaFlow em si não depende de Vite: o painel e a vitrine são arquivos únicos gerados por
// scripts/build-*-standalone.mjs em dist/, e o Vite apenas os serve como arquivos estáticos.
import { defineConfig } from 'vite';

export default defineConfig({
  publicDir: 'dist',                              // painel e vitrine gerados ficam em /marmitaflow-*.html
  build: { outDir: 'site', emptyOutDir: true },   // fora de dist/ para não sobrepor publicDir
  server: { host: '::', port: 8080, allowedHosts: true },   // o preview do Lovable abre por outro domínio
  preview: { host: '::', port: 8080, allowedHosts: true },
});
