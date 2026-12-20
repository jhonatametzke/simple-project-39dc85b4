import { createClient } from 'npm:@supabase/supabase-js@2';
import { createAccount, AccountError } from '../_shared/accounts.mjs';

const url = Deno.env.get('SUPABASE_URL')!;
const anonKey = Deno.env.get('SUPABASE_ANON_KEY')!;
const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, apikey, content-type, x-client-info',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};
const reply = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { ...cors, 'content-type': 'application/json' } });
const log = (level: string, event: string, meta: unknown) => console.log(JSON.stringify({ level, event, meta }));

Deno.serve(async (req: Request) => {
  if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors });
  if (req.method !== 'POST') return reply(405, { error: 'method_not_allowed' });
  const auth = req.headers.get('Authorization') ?? '';
  if (!auth.startsWith('Bearer ')) return reply(401, { error: 'unauthenticated' });
  let input: unknown;
  try { input = await req.json(); } catch { return reply(400, { error: 'invalid_json' }); }

  const asCaller = createClient(url, anonKey, { global: { headers: { Authorization: auth } }, auth: { persistSession: false } });
  const admin = createClient(url, serviceKey, { auth: { persistSession: false } }).auth.admin;
  const caller = {
    async isPlatformAdmin() {
      const { data, error } = await asCaller.rpc('my_access');
      return !error && data?.platform_admin === 'admin';
    },
    async recordCreated(id: string) {
      const { error } = await asCaller.rpc('platform_record_account_created', { p_user: id });
      if (error) throw new Error(error.message);
    },
  };
  try {
    return reply(201, await createAccount({ caller, admin, input, log }));
  } catch (e) {
    if (e instanceof AccountError) return reply(e.status, { error: e.code });
    log('error', 'unexpected', { message: String((e as Error)?.message ?? e) });
    return reply(500, { error: 'internal' });
  }
});
