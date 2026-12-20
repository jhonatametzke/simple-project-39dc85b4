# Operação do MarmitaFlow

Procedimentos para quando houver um ambiente real. Nada daqui foi executado fora dos testes locais.

## 1. Rotinas agendadas

Todas usam a chave de serviço (`service_role`), que só existe no servidor.

| Rotina | Frequência | O que faz | Onde |
|---|---|---|---|
| `ops-jobs` | a cada minuto | Cancela os pedidos que a loja não confirmou no prazo (`expire_unconfirmed_orders`; o cliente é avisado) e envia o WhatsApp automático | `edge/ops-jobs` (lógica em `edge/_shared/jobs.mjs`) |
| `run_retention()` | 1 vez por dia | Anonimiza clientes parados há mais que o prazo de cada restaurante (só dos que definiram um prazo) | SQL (`select public.run_retention()`) |
| `anonymize_unconfirmed_customers(dias)` | 1 vez por dia | Anonimiza cliente que só tem pedidos nunca confirmados (rastro de pedido falso na vitrine), sem pedido em aberto e parado há mais de 7 dias (padrão). Não mexe em cliente que já teve pedido confirmado nem em cliente sem pedido | SQL, papel de serviço (`select public.anonymize_unconfirmed_customers(7)`) |
| `finance_backfill(tenant)` | 1 vez por dia, por restaurante | Conserta lançamentos financeiros que um gancho deixou de gravar; não duplica | SQL |

`ops-jobs` exige o cabeçalho `x-ops-secret` com a variável `OPS_JOBS_SECRET` (mínimo de 24 caracteres). Sem ela configurada, recusa tudo.
Cada item da fila é isolado: o erro de um não derruba os outros, e erro «permanente» (dado inválido) fecha o item enquanto erro de rede deixa para a rodada seguinte.
Rodar a rotina duas vezes não cancela nem avisa duas vezes: cada pedido só expira uma vez e cada aviso tem chave própria.

## 2. Pagamento: não há webhook nem provedor

O pagamento é na entrega ou na retirada (decisão de 20/12/2026; ver `docs/PAGAMENTO-NA-ENTREGA.md`). Rotina diária da loja:

1. **Confirmar os pedidos novos** (Pedidos → «Confirmar pedido»), em geral depois de falar com o cliente por telefone ou WhatsApp. Pedido que ninguém confirma é cancelado sozinho depois do prazo da loja (`confirm_expire_minutes`, padrão 60 min).
2. **Registrar o recebimento** na entrega ou na retirada («Registrar recebimento», permissão `payments.register`: dono, gerente, atendente, financeiro). É isso que lança a venda no caixa. Pode registrar uma forma diferente da escolhida pelo cliente.
3. **Devolução:** a loja devolve o dinheiro por fora e registra («Registrar devolução», permissão `payments.refund`). O sistema não manda dinheiro a ninguém.
4. **Fechar o caixa** por unidade (financeiro): confere dinheiro, cartão e Pix recebidos contra o que a equipe registrou. Não há conciliação automática com banco ou maquininha.

## 3. Backup e recuperação

Meta a definir com o responsável (§15 não fixa números). Procedimento recomendado:

1. **Backups automáticos diários** do provedor de banco com recuperação até um ponto no tempo (PITR) ligada, e cópia semanal fora do provedor (`pg_dump`).
2. **Teste de restauração todo mês:** restaurar numa instância descartável e conferir (a) contagem de pedidos, pagamentos e lançamentos financeiros contra a origem,
   (b) que o visitante continua sem acesso às tabelas, (c) que um pedido novo é aceito.
   O teste `backup e recuperação` em `test/fase9.test.mjs` faz exatamente isso, em pequeno, com uma cópia do banco de teste.
3. **Depois de restaurar:** rodar `ops-jobs` (ela retoma o que estava em andamento) e conferir a conciliação financeira (`finance_reconciliation`). Recebimentos que a equipe registrou no intervalo perdido precisam ser registrados de novo à mão.
4. Guardar fora do banco: as referências de segredo (cofre) e a lista de variáveis de ambiente. **Segredos nunca entram no banco nem no código**; o banco guarda só a referência (`vault:…`).

## 4. Monitoramento

`select public.platform_health()` (administrador ou suporte da plataforma) devolve contagens, sem nenhum dado de cliente. O que deve estar em zero ou pequeno:

| Campo | Se crescer, significa |
|---|---|
| `queues.unconfirmed_orders_overdue` | `ops-jobs` parou: pedidos sem confirmação além do prazo não estão sendo cancelados |
| `queues.refunds_failed` | sem uso no fluxo atual (devolução é registrada já concluída); deve ficar em zero |
| `queues.messages_stuck` | WhatsApp automático parado |
| `queues.delivery_incidents_open` | entregas com problema sem decisão |
| `last_24h.errors` | erros registrados em `system_events` |

Sugestão: chamar a função a cada 5 minutos e alertar quando uma fila ficar acima de zero por mais de 15 minutos.

## 5. Onboarding de um restaurante

1. Plataforma cria o restaurante (`create_tenant`) e o dono recebe o vínculo. A assinatura começa no plano de teste.
2. Dono preenche endereço da unidade, horários, regiões de entrega e cardápio com preços.
3. Dono marca as formas de pagamento aceitas na entrega ou na retirada, o prazo para confirmar pedidos e o endereço público da loja (`public_base_url`).
4. Dono ativa (`activate_tenant`: exige endereço da unidade). Só então a vitrine aceita pedidos.
5. Plataforma atribui o plano comercial (`admin_set_subscription`).
6. Dono convida a equipe com o papel certo (gerente, atendente, cozinha, entregador, financeiro).
7. **Pedido de teste de ponta a ponta:** pedir pela vitrine, confirmar, ver na cozinha, entregar, registrar o recebimento, registrar uma devolução e fechar o caixa.

## 6. Direitos dos titulares (LGPD)

- **Acesso e portabilidade:** `export_customer_data(restaurante, cliente, pedido_do_titular)` devolve tudo o que o restaurante guarda sobre a pessoa e fecha o pedido. O conteúdo exportado não vai para o log.
- **Eliminação:** `anonymize_customer` remove nome, telefone, e-mail, endereços e preferências, apaga os dados pessoais copiados nos pedidos e revoga consentimentos. Mantém valores e datas (obrigação fiscal e financeira).
- **Retenção:** `tenant_settings.retention_months` (6 a 120). Nulo = nunca automático. **Definir os prazos com apoio jurídico antes de ligar.**
- **Pedidos feitos pelo próprio cliente:** pela página «Meus dados e privacidade» (link do pedido) o cliente pode abrir acesso, correção, eliminação ou cópia dos dados. O sistema só **abre** o pedido: um aviso aparece no sino de quem tem permissão de escrever em clientes, com um banner e um selo «Pedido LGPD» na lista de Clientes. O link do pedido não prova quem é a pessoa.
  1. Abra a ficha do cliente, em «Pedidos do titular».
  2. **Confira quem está pedindo** antes de entregar ou apagar qualquer coisa (por exemplo, ligando para o telefone cadastrado). Se não conseguir confirmar, use «Recusar» e escreva o motivo; ele fica registrado, mas o cliente só vê «Recusado» e é orientado a ligar para a loja.
  3. Acesso ou cópia: «Exportar os dados e concluir» gera o arquivo (entregue por canal que a loja controle) e fecha o pedido. Correção: «Corrigir nome e e-mail» e depois «Marcar como concluído». Eliminação: «Anonimizar e concluir» (não tem volta; só quem tem permissão de anonimizar).
  4. Pedido recebido por telefone ou WhatsApp: «Registrar um pedido» na mesma ficha, para ficar com data e histórico.
  5. Prazo: o aviso fica no sino enquanto o pedido estiver aberto. **Definir com apoio jurídico o prazo de resposta da loja.**
- **Descadastro:** quem retira o aviso por WhatsApp na página do pedido deixa de receber as mensagens automáticas (a fila é cancelada). Mensagens enviadas pelo atendente pelo link do WhatsApp (modo manual) não passam por essa trava: respeite o pedido. O link da página vai no fim das mensagens automáticas só se a loja tiver o endereço público (`public_base_url`) configurado.
- **Suporte da plataforma** só enxerga dados de um restaurante com concessão temporária (motivo, validade e registro de cada acesso).

## 7. Lista antes de pedir autorização para publicar

Nada abaixo está feito. Cada item exige o responsável.

- [ ] Combinar com cada restaurante como conferir o dinheiro recebido (maquininha, Pix e caixa), já que não há conciliação automática.
- [ ] Revisão jurídica: textos de reembolso (A8), política de retenção e anonimização (A13), termos e aviso de privacidade da loja.
- [ ] Definir preços e limites dos planos (A5) e a cobrança do SaaS.
- [ ] Interface: o painel (restaurante, cozinha, entregador, plataforma) e a vitrine do cliente existem em modo de demonstração local (`panel/`). O login por e-mail e senha existe só como substituto local (`db/local/auth_stub.sql`, que não vai para produção). Falta a ligação com o Supabase Auth (recuperação de senha por e-mail, convite de membros, confirmação de e-mail, segundo fator, limite de taxa),  o provedor de pagamento (A1: hoje o pagamento é simulado numa caixa «Ambiente de teste», que deve sumir em produção), o endereço público `https://` da loja (`public_base_url`) e testar painel e vitrine em outros navegadores e com leitor de tela.
- [ ] Rodar a suíte num Postgres comum com carga para provar as corridas (ver `docs/MATRIZ-TESTES.md`).
- [ ] Configurar no host real os cabeçalhos de segurança da seção 8 e testá-los com o painel aberto.
- [ ] Medir os índices das chaves estrangeiras (seção 8) com o volume de um restaurante de verdade.
- [ ] Decidir o limite de tentativas de cupom (B5 da auditoria): no gateway, ou mudando o contrato da cotação e do pedido.
- [ ] Executar as Edge Functions em Deno (nunca rodaram) e fazer o teste de restauração num ambiente real.
- [ ] Definir domínio e endereço das lojas (decisão 2 da seção 19) e a conta do WhatsApp, se for usar o modo automático.
- [ ] Operação real controlada com 1 restaurante piloto (critério de conclusão da Fase 9).
- [ ] Aprovação explícita do responsável para publicar (§18).

## 8. Cabeçalhos de segurança e índices (auditoria, baixos B4 e B6)

**Cabeçalhos.** O servidor local (`panel/server.mjs`) já manda os cabeçalhos de `panel/security-headers.mjs`. O host de produção precisa mandar o mesmo conjunto em toda resposta, com um ajuste:

- `Content-Security-Policy`: copiar de `panel/security-headers.mjs` e **acrescentar a URL do projeto Supabase em `connect-src`** (e, se o login ou o armazenamento forem de outro endereço, também lá). Não afrouxar `script-src`: sem `unsafe-inline` e sem `unsafe-eval` (o `wasm-unsafe-eval` só existe por causa do banco que roda no navegador; sem o modo de demonstração, dá para tirar).
- `X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer`, `Permissions-Policy` e `Cross-Origin-Opener-Policy: same-origin`.
- Em produção, também `Strict-Transport-Security` (só HTTPS) e `Cache-Control` adequado aos arquivos com versão.
- Testar com o painel e a vitrine abertos e o console do navegador visível: qualquer bloqueio de CSP aparece lá.

**Índices.** A migração 0022 criou índices nas chaves estrangeiras de consulta frequente. As outras ficaram sem índice de propósito, com o motivo registrado em `test/baixos.test.mjs` (`SEM_INDICE`); o teste falha quando uma chave estrangeira nova aparece sem índice e sem decisão. Os índices **não foram medidos com volume real**: com os dados de um restaurante de verdade, rode `EXPLAIN` nas consultas lentas antes de criar outros e confira se algum dos novos nunca é usado (`pg_stat_user_indexes`).
