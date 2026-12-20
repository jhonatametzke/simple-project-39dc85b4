// Adaptador de mensagens «mock»: serve ao desenvolvimento e aos testes (sandbox).
// NUNCA entra em produção: a Edge Function só o registra quando MARMITAFLOW_ENV não for «production».
// Não há adaptador de pagamento: o sistema não cobra online (a loja registra o recebimento na entrega ou na retirada).
// Um provedor real de WhatsApp implementa o contrato:  { name, send({to, from, body, credentials_ref}) }
// Erros de rede devem lançar { permanent: true } quando repetir não adianta (dados inválidos) e
// qualquer outro erro quando vale tentar de novo (falha de rede, 5xx).

export function createMockMessenger({ overrides = {} } = {}) {
  const sent = [];
  return {
    name: 'mock', sent,
    async send(msg) {
      if (overrides.send) return overrides.send(msg);
      sent.push(msg);
      return { provider_message_id: `mock-wamid-${sent.length}` };
    },
  };
}
