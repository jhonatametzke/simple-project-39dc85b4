// Cabeçalhos de segurança do painel (auditoria B6). Valem para o servidor local (panel/server.mjs) e servem de modelo para o
// host de produção: a lista pronta está em docs/OPERACAO.md.
//
// Política de conteúdo (CSP):
//  - script-src 'self' 'wasm-unsafe-eval': só código da própria origem (nenhum <script> embutido, nenhum eval); o 'wasm-unsafe-eval'
//    é o que o motor do banco (WebAssembly) precisa para abrir.
//  - style-src 'unsafe-inline': o painel usa atributos style (larguras de barra, colunas). É a única concessão, e não permite script.
//  - connect-src 'self': a demonstração local não chama nenhum serviço externo. Ao ligar o Supabase, acrescente a URL do projeto.
//  - frame-ancestors 'none', object-src 'none', base-uri 'none': não pode ser embutido em outra página, sem plugins, sem <base>.
export const CSP = [
  "default-src 'self'",
  "script-src 'self' 'wasm-unsafe-eval'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "font-src 'self' data:",
  "connect-src 'self'",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join('; ');

export const SECURITY_HEADERS = {
  'content-security-policy': CSP,
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'no-referrer',
  'permissions-policy': 'camera=(), microphone=(), geolocation=(), payment=()',
  'cross-origin-opener-policy': 'same-origin',
};
