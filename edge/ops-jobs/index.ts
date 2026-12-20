// Edge Function «ops-jobs» (Supabase / Deno): rotina de operação, chamada a cada minuto por um agendador (pg_cron + pg_net ou similar).
// Não publicada: só existe localmente. A lógica está em ../_shared/jobs.mjs (testada em test/borda.test.mjs).
//
// Variáveis de ambiente: SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, MARMITAFLOW_ENV, OPS_JOBS_SECRET (cabeçalho x-ops-secret)
// Provedores reais de WhatsApp entram no mapa `messengers`. Não há provedor de pagamento (pagamento na entrega ou na retirada).
import { createClient } from 'npm:@supabase/supabase-js@2';
import { runJobs } from '../_shared/jobs.mjs';
import { safeEqual } from '../_shared/crypto.mjs';
import { createMockMessenger } from '../_shared/adapters/mock.mjs';

const supabase = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, { auth: { persistSession: false } });
const opsSecret = Deno.env.get('OPS_JOBS_SECRET') ?? '';

const messengers: Record<string, unknown> = {};
if (Deno.env.get('MARMITAFLOW_ENV') !== 'production') {
  messengers.mock = createMockMessenger();
}

const rpc = async (fn: string, args: Record<string, unknown>) => {
  const { data, error } = await supabase.rpc(fn, args);
  if (error) throw new Error(`${fn}: ${error.message}`);
  return data;
};
const log = (level: string, event: string, meta: unknown) => console.log(JSON.stringify({ level, event, meta }));

Deno.serve(async (req: Request) => {
  if (req.method !== 'POST') return new Response('method not allowed', { status: 405 });
  // Sem segredo configurado, a função recusa tudo: nunca fica aberta por esquecimento.
  if (opsSecret.length < 24 || !safeEqual(req.headers.get('x-ops-secret') ?? '', opsSecret)) return new Response('unauthorized', { status: 401 });
  const result = await runJobs({ rpc, messengers, log });
  return new Response(JSON.stringify(result), { headers: { 'content-type': 'application/json' } });
});
