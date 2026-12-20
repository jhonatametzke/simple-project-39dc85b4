// Rotina de operação (roda a cada minuto, por agendador):
//  1. cancela os pedidos que a loja não confirmou a tempo (o banco cancela e o cliente é avisado);
//  2. envia os avisos de WhatsApp do modo automático.
// Cada item é isolado: o erro de um não derruba os outros. Erro «permanente» fecha o item; os demais ficam para a próxima rodada.
// Tudo é idempotente no banco, então rodar duas vezes não duplica nada. Não há mais nada a fazer com provedor de pagamento.

const msg = e => String(e?.message ?? e).slice(0, 300);

export async function runJobs({ rpc, messengers = {}, log = () => {}, limits = {} }) {
  const out = { expired: 0, messages_sent: 0, messages_retry: 0, messages_failed: 0, errors: 0 };
  const guard = async (label, ctx, fn) => { try { await fn(); } catch (e) { out.errors++; log('error', label, { ...ctx, error: msg(e) }); } };

  await guard('expire_failed', {}, async () => {
    const r = await rpc('expire_unconfirmed_orders', { p_limit: limits.expire ?? 200 });
    out.expired = Number(r?.expired ?? 0);
  });

  let batch = [];
  await guard('claim_messages_failed', {}, async () => { batch = await rpc('claim_outbound_messages', { p_limit: limits.messages ?? 20 }); });
  for (const m of batch) {
    const messenger = Object.hasOwn(messengers, m.provider) ? messengers[m.provider] : null;
    await guard('message_failed', { message_id: m.message_id }, async () => {
      if (!messenger) { await rpc('report_message_result', { p_message: m.message_id, p_ok: false, p_provider_message_id: null, p_error: `provedor sem adaptador: ${m.provider}` }); out.messages_retry++; return; }
      try {
        const r = await messenger.send({ to: m.to_phone, from: m.from_phone, body: m.body, credentials_ref: m.credentials_ref });
        await rpc('report_message_result', { p_message: m.message_id, p_ok: true, p_provider_message_id: r.provider_message_id, p_error: null });
        out.messages_sent++;
      } catch (e) {
        const res = await rpc('report_message_result', { p_message: m.message_id, p_ok: false, p_provider_message_id: null, p_error: msg(e) });
        if (res === 'failed') out.messages_failed++; else out.messages_retry++;
      }
    });
  }
  return out;
}
