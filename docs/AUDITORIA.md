# Auditoria do MarmitaFlow · 19/12/2026

Escopo: banco (17 migrações), funções do servidor (`edge/`), painel e vitrine (`panel/`), servidor local, documentação de operação.
Estado auditado: 224 testes passando; tudo local, nada publicado. A auditoria só apontou; **A1, M3 e M4 foram corrigidos logo depois** (migrações 0018 e 0019) e **M1 e M2 foram mitigados** (migração 0020) e **M5 foi corrigido, com limites** (migração 0021). Em seguida os **baixos foram tratados** (migração 0022 e `panel/server.mjs`): 5 corrigidos, 1 em parte (B7) e 1 **em aberto** (B5). Ver os blocos «corrigido», «mitigado» e «Baixos · tratamento» abaixo. A suíte passou a ter 252 testes.


> **Atualização de 20/12/2026 · pagamento na entrega (migração 0023).** O texto abaixo é o da auditoria de 19/12 e **não foi reescrito**; o que mudou depois dele:
> - A decisão A1 (provedor de pagamento) foi **substituída**: não há pagamento online. O achado A1 (webhook aceitava evento sem prova) deixou de existir junto com o webhook; o que o protegia (assinatura, valor, idempotência) saiu do código, e no lugar entrou a regra «só quem tem `payments.register` registra o recebimento, uma vez, de pedido confirmado» (testes em `test/pagamento-na-entrega.test.mjs`).
> - **M1 e M2** passaram a contar pedidos **não confirmados** (e não mais «sem pagamento»): `storefront_unconfirmed_per_hour`, `too_many_pending_orders` e `anonymize_unconfirmed_customers`. A proteção equivalente: pedido falso não chega à cozinha sem alguém da loja confirmar, e some sozinho no prazo. O limite por origem e o anti-robô continuam pendentes no gateway.
> - **Risco novo, que esta auditoria não cobria:** sem provedor, o dinheiro recebido é só o que a equipe registra. Não há conciliação com banco nem maquininha, e o registro errado (ou esquecido) altera o caixa. A trilha de auditoria registra quem registrou, mas não impede o erro.

## Resumo

| | |
|---|---|
| Vazamento entre restaurantes | **Nenhum encontrado.** Leitura cruzada nas 56 tabelas com dados de restaurante, por 4 usuários, e escrita cruzada (editar, apagar, inserir, mover linha) nas 21 tabelas graváveis: 0 casos. As outras 6 tabelas (catálogos e `users`) foram verificadas à parte. |
| Visitante anônimo | Não lê nenhuma tabela. Executa só 8 funções, todas da vitrine. |
| Achados | **1 alto** (A1) e **2 médios** (M3, M4) **corrigidos**; **2 médios** (M1, M2) **mitigados** (o banco fez o que cabe a ele; falta gateway, anti-robô e verificação de telefone); **1 médio** (M5) **corrigido com limites** (o cliente exerce os direitos pela vitrine; falta o texto jurídico e a prova de identidade); **7 baixos**: B1, B2, B3, B4 e B6 corrigidos, B7 em parte, **B5 em aberto** (precisa de decisão e de infraestrutura). |
| O mais urgente | Era o A1: quem tinha permissão de ler pedidos (o financeiro inclusive) conseguia **cancelar pedido e gerar reembolso** pela rota do cliente. Corrigido. O que resta de maior efeito está fora do banco: limite por origem e anti-robô na porta de entrada da vitrine. |

Gravidade: **alto** = permite fazer o que a permissão da pessoa não permite, com efeito em dinheiro ou dado; **médio** = exposição ou abuso real, mas exige condição específica ou atinge só parte; **baixo** = endurecimento, desempenho ou higiene.

## Achados

### Alto

**A1 · Quem lê pedidos consegue cancelar e reembolsar pela rota do cliente** (quebra de separação de funções) · **corrigido em 19/12/2026**
- Evidência (executado): o financeiro chama `cancel_order` e recebe `forbidden`. Mas a coluna `orders.public_token` é legível por todo papel com `orders.read`; com ela, a rota anônima `customer_cancel_order` cancelou um pedido *Confirmado* e criou o reembolso integral (`policy: full`). O cancelamento fica registrado como pedido do cliente, sem identificar o funcionário (a rota do cliente não passa o usuário).
- Quem pode: financeiro, atendente, gerente, dono (todos têm `orders.read`). Pior no financeiro, que não tem `orders.cancel`.
- Além da coluna, o token também estava no texto das mensagens ao cliente (`message_logs.body` leva `{{link}}`), e o financeiro lê essa tabela. Fechar só a coluna deixaria essa porta aberta.

**A1 · corrigido** (migração `db/migrations/0018_customer_link.sql`):
1. `orders.public_token` e `orders.checkout_token` saíram do `SELECT` do papel `authenticated` (permissão por coluna).
2. `message_logs` (texto e telefone das mensagens) só é lida por quem tem `orders.update`, o mesmo critério de `pending_messages`. Isso também tira do financeiro o telefone e o texto das mensagens (parte do M4).
3. Nova função `order_customer_link(restaurante, pedido)`: exige `orders.update`, devolve `token` e `url` e grava cada pedido na auditoria (quem, quando, qual pedido). O painel só a chama ao clicar em «Copiar link» ou «Ver como o cliente vê» (`panel/js/views/_order.mjs`); `SAFE.orders` em `panel/js/api.mjs` lista as colunas legíveis.
- Conferido de novo, contra o banco da página do painel, como financeiro: `select public_token` e `select *` em `orders` dão `permission denied`; `message_logs` volta vazia; `order_customer_link` e `cancel_order` dão `forbidden`; o pedido segue Confirmado. Como atendente, o painel carrega pedidos, copia o link, abre a vitrine no pedido certo, e a auditoria registra os dois pedidos de link.
- Testes: `test/link-cliente.test.mjs` (4 testes). Um deles procura o token em **toda coluna** que o financeiro, a cozinha e o entregador conseguem ler. Sem a migração, os dois principais falham. Suíte completa: 228 de 228.
- **O que continua valendo (limites):**
  - Quem tem `orders.update` recebe o link, porque é quem envia a mensagem ao cliente, e com o link cancela como o cliente. Nos papéis padrão (atendente, gerente, dono) isso já vem junto com `orders.cancel`; só um papel personalizado com `orders.update` sem `orders.cancel` teria um poder a mais.
  - Coluna nova em `orders` nasce sem leitura: precisa de `GRANT` e de entrar em `SAFE.orders`. O teste das colunas legíveis falha se alguém esquecer.
  - **Não verificado:** o Realtime do Supabase (não existe no ambiente local). Ao ligá-lo em `orders`, conferir se a assinatura entrega as colunas sem permissão; se entregar, tirar `orders` da publicação ou mover os tokens para tabela própria.

### Médio

**M1 · Pedidos anônimos sem limite enchem a lista de clientes** (abuso da vitrine) · **mitigado em 19/12/2026 (a parte de infraestrutura continua pendente)**
- Evidência (executado): 25 pedidos anônimos com 25 telefones inventados foram todos aceitos; a lista de clientes do restaurante foi de 29 para 54.
- Não há limite por origem no banco. Pedido sem pagamento não chega à cozinha (I2), mas cria cliente, consentimentos e pedido pendente.
- Correção: limite de taxa na porta de entrada (gateway) e verificação anti-robô no fechamento do pedido; limite de pedidos pendentes por loja por hora; rotina que remove cliente sem pedido pago depois de um prazo.

**M1 · mitigado** (migração `db/migrations/0020_abuso_vitrine.sql`):
1. Teto por loja de pedidos da vitrine **sem pagamento** na última hora: `tenant_settings.storefront_unpaid_per_hour` (padrão 60, de 1 a 1000; muda quem tem `settings.write`). Passou do teto, o banco recusa (`storefront_busy`) **só quem nunca pagou naquela loja**. Cliente que já pagou antes e pedido feito por quem atende (balcão, WhatsApp) nunca são barrados, para o teto não servir de alavanca contra quem já é cliente. O pedido recusado não deixa cliente cadastrado (a transação inteira é desfeita).
2. Limpeza: `anonymize_unpaid_customers(dias)` (padrão 7) anonimiza cliente que só tem pedidos nunca pagos, nenhum em aberto, o último com mais de 7 dias e sem pedido de acesso/portabilidade aberto. Cliente sem pedido (cadastrado por quem atende) e cliente que já pagou não entram. É rodada por SQL, com o papel de serviço, 1 vez por dia, como `run_retention` (ver `docs/OPERACAO.md`); **não há agendamento ligado**, porque nada é agendado neste ambiente local.
3. A vitrine mostra um texto próprio para o teto («tente em alguns minutos ou ligue para a loja»).
- Testes: [test/abuso-vitrine.test.mjs](../test/abuso-vitrine.test.mjs) reproduz a enxurrada de 25 telefones inventados e prova o corte no teto configurado, a lista de clientes crescendo só pelo que foi aceito e a limpeza. Mutações: sem a isenção de quem atende, ou sem a de quem já pagou, falham exatamente os testes que devem.
- **Limites (o que o banco não faz):**
  - Ele não enxerga a origem da requisição, então **não existe limite por IP ou dispositivo**: isso é do gateway (ou de uma Edge Function à frente da `create_order`). Também **não há verificação anti-robô** no fechamento do pedido.
  - O teto é uma troca consciente: quem mandar 60 pedidos falsos por hora impede **visitantes novos** daquela loja de pedir por até uma hora (cliente que já pagou e atendimento seguem normais). O padrão é generoso e configurável. Abaixo do teto, nada impede os pedidos falsos: eles só ficam limitados e são limpos depois.
  - O painel não tem tela para ajustar o teto (só SQL ou API).

**M2 · Dá para impedir uma pessoa de pedir usando o telefone dela** · **mitigado em 19/12/2026 (a causa raiz continua pendente)**
- Evidência (executado): 3 pedidos pendentes com o telefone da vítima bastam; o 4º recebe `too_many_pending_orders`, e quando a vítima real tenta pedir em seguida, recebe o mesmo erro. O limite é por telefone e o telefone não é verificado.
- O bloqueio dura até os pedidos vencerem, mas o atacante pode repetir.
- Correção: contar pedidos pendentes também por dispositivo/`checkout_token` e por origem; mensagem de erro que oriente ligar para a loja; verificação do telefone (código por mensagem) quando o limite for atingido.

**M2 · mitigado** (mesma migração 0020):
1. O limite de 3 pedidos aguardando pagamento por telefone passa a valer **só para a vitrine**. Antes, o atendente esbarrava no mesmo erro; agora o dono do telefone liga para a loja e o atendente faz o pedido por ele pelo painel, e pode cancelar os pedidos falsos antes do pagamento, o que libera a vitrine.
2. O texto da vitrine deixou de dizer «você já tem pedidos» (falso para a vítima) e passou a orientar: «Este telefone já tem pedidos aguardando pagamento… ligue para a loja».
- Teste: no mesmo arquivo; reproduz o ataque (3 pedidos falsos no telefone da vítima), mostra que outro telefone não é afetado, que o atendente atende a vítima e que cancelar os falsos libera a vitrine.
- **Limite (a causa raiz continua):** sem verificar o telefone (código por mensagem) o banco não sabe quem é o dono, então o atacante ainda consegue **fechar a vitrine para aquele telefone** enquanto os pedidos falsos aguardam (até o prazo de pagamento da loja, `payment_timeout_minutes`, ou até o atendente cancelar). Mitiga o efeito, não impede o ataque. A verificação por código depende do provedor de WhatsApp/SMS, que ainda não foi escolhido; não implementei.

**M3 · Consentimentos e pedidos de titulares (LGPD) podem ser reescritos por funcionário, sem registro** · **corrigido em 19/12/2026**
- Evidência (catálogo): `customer_consents` e `data_subject_requests` permitem `UPDATE` de qualquer coluna a quem tem `customers.write`, e nenhuma das duas tem gatilho de auditoria nem é só de inclusão. Dá para mudar `granted_at`, `source`, `policy_version` ou reabrir/fechar um pedido de titular sem deixar rastro.
- Além disso, `policy_version` vem do navegador do cliente (`0008_payments.sql`, linha ~428), então não prova qual texto a pessoa aceitou.
- O ônus de provar o consentimento é de quem trata os dados (LGPD, art. 8º, §2º).
- Correção: consentimento só de inclusão (revogar = novo registro, por função), versão da política definida no servidor, gatilho de auditoria nas duas tabelas, mudança de status do pedido de titular só por função.

**M3 · corrigido** (migração `db/migrations/0019_lgpd_privacidade.sql`):
1. Ninguém grava direto nas duas tabelas: `INSERT`/`UPDATE` saíram do papel `authenticated` e as políticas de escrita foram removidas. Só por quatro funções, todas exigindo `customers.write`: `record_consent`, `revoke_consent`, `open_data_request`, `update_data_request`.
2. O servidor define data e versão do aceite: o gatilho `guard_consents` grava `granted_at = now()` e `policy_version = app.policy_version()` (hoje `2026-12-19`) e ignora o que o navegador mandar. Provado: um pedido da vitrine com `policy_version: 'versao-forjada-pelo-navegador'` fica gravado com a versão do servidor.
3. O consentimento só muda para ser revogado, uma vez; apagar é bloqueado. A trava é do próprio banco e vale até para quem tem acesso ao banco. Decisão: a revogação continua sendo a data na própria linha (a linha guarda aceite e revogação, o histórico se mantém e o índice de «um aceite ativo por finalidade» segue valendo), em vez de criar um segundo registro.
4. Pedido de titular: nasce aberto; tipo, cliente e data de abertura não mudam; o status só avança; fechado é final; recusa exige justificativa dada na hora (a nota nova entra depois da nota do pedido, que não se perde); eliminação só se conclui anonimizando o cliente (`use_anonymize`), porque concluir «à mão» seria dizer que apagou sem apagar.
5. Auditoria nas duas tabelas (quem, quando, quais campos mudaram, sem os valores).
- Testes: [test/lgpd.test.mjs](../test/lgpd.test.mjs), 5 testes de M3. Os testes antigos que gravavam direto (`fase2`, `fase9`) passaram a usar as funções, e as duas tabelas entraram na lista de «só o servidor escreve» da `fase9`.
- **Limites:** a versão da política é uma constante da migração (mudou o texto, nova migração), e o texto que a vitrine mostra ainda é o de demonstração: alinhar com o texto jurídico junto com o M5. Atualização (M5): a ficha do cliente já conduz o pedido de titular; continua sem tela para o restaurante registrar ou revogar consentimento por conta própria (só as funções).

**M4 · Financeiro enxerga telefone e endereço dos clientes** (minimização de dados) · **corrigido em 19/12/2026**
- Evidência (executado): o financeiro lê `orders.customer_snapshot` (nome, telefone, e-mail) e `address_snapshot`; também lia `message_logs` (telefone e texto das mensagens), o que a migração 0018 já fechou. Por desenho, ele recebe `orders.read` (`0002_accounts.sql`, linha 228). Ele precisa de valores e forma de pagamento, não de contato.
- Correção: visão ou função de pedidos para o financeiro sem dados de contato (ou telefone mascarado). Mesma lógica vale para outros papéis que só precisam do número do pedido.

**M4 · corrigido** (mesma migração 0019):
1. `orders.customer_snapshot` e `orders.address_snapshot` saíram do `SELECT` da tabela, para todos os papéis. A leitura passa pela visão `orders_visible`, que repete a regra de linhas de `orders` (`orders.read`; a visão pertence ao dono do esquema, então a regra precisa estar escrita nela).
2. Quem tem `customers.read`, `deliveries.read` ou `deliveries.operate` (atendente, gerente, dono, quem entrega) vê o contato inteiro. Os demais (financeiro, e cozinha se algum dia receber `orders.read`) veem nome, final do telefone (`•••• 0007`), região e `masked: true`; e-mail e endereço completo ficam de fora. Valor, status e forma de pagamento seguem visíveis, que é o que a conciliação usa.
3. Painel: as leituras de `orders` vão pela visão (`READ_FROM` em `panel/js/api.mjs`; o `returning` das gravações usa a lista da tabela) e a janela do pedido mostra «Oculto para o seu papel» no lugar do contato.
- Prova: a varredura de **toda coluna legível** (tabelas e visões) pelo financeiro e pela cozinha não acha o telefone, o e-mail nem a rua do cliente; a mesma varredura acha para o atendente (então ela enxerga de verdade). Mutação: tirando só o `REVOKE` da migração, falham exatamente os dois testes de M4. No navegador, o financeiro abre o pedido #7 e vê `•••• 0007`, região e pagamento, e o atendente vê tudo.
- **Limites:** o nome do cliente continua visível ao financeiro (identifica o pedido na conciliação); se o restaurante preferir só o número do pedido, é uma troca de uma linha na visão. Coluna nova em `orders` precisa entrar na visão e no `GRANT` (um teste compara as listas). A visão chama a função de permissão por linha: sem problema no tamanho da demonstração, mas medir com milhares de pedidos. **Não verificado:** o Realtime do Supabase (mesmo ponto do A1).

**M5 · O cliente não consegue exercer os próprios direitos pela vitrine; caixas já marcadas** · **corrigido em 19/12/2026, com limites**
- Evidência (código): não existe função aberta ao cliente para revogar consentimento, pedir acesso ou eliminação; hoje só o restaurante faz isso pelo painel. A tela de fechamento já vem com «receber andamento por WhatsApp» e «lembrar meus dados neste aparelho» marcados (`loja.mjs` linhas 238 e 330 a 332). Promoções vêm desmarcadas, o que está certo.
- O texto de privacidade da vitrine é uma frase curta, sem link para aviso completo nem identificação de quem responde pelos dados.
- Correção: link de descadastro nas mensagens (função por token), página «Meus dados», caixas desmarcadas (ou base legal de execução do contrato explicada), aviso de privacidade versionado. A revisão jurídica já consta como pendência em `docs/OPERACAO.md` §7.

**M5 · corrigido** (migração `db/migrations/0021_privacidade_cliente.sql`; telas em `panel/js/loja/` e `panel/js/views/clientes.mjs`):
1. As três caixas do fechamento (avisos por WhatsApp, promoções, lembrar neste aparelho) nascem **desmarcadas** e só vêm marcadas se a pessoa já tiver escolhido antes; os rótulos dizem «(opcional)». O tratamento para fazer e entregar o pedido não é caixa: está explicado no aviso (execução do contrato).
2. **Aviso de privacidade** com quem responde (razão social ou nome da loja, telefone, endereço da unidade), quais dados, para quê, por quanto tempo (prazo de `retention_months`, ou «a loja ainda não definiu»), direitos e versão. Aparece no fechamento do pedido, no rodapé e na página do pedido (`privacy_notice`). A versão da política subiu para `2026-12-19.2`.
3. **«Meus dados e privacidade»** (`#/loja/<loja>/pedido/<token>/privacidade`), pelo link secreto do pedido e só com funções (`my_privacy`, `my_set_consent`, `my_open_request`; o visitante continua sem ler tabela): mostra o final do telefone (nunca nome, e-mail ou endereço), liga e desliga avisos por WhatsApp e promoções, abre pedido de acesso, correção, eliminação ou cópia dos dados e mostra a situação de cada um (sem as anotações da loja). «Esquecer neste aparelho» limpa o que a vitrine guardou no navegador.
4. **Descadastro de verdade:** retirar o aviso por WhatsApp cancela as mensagens automáticas que estavam na fila e faz as próximas serem puladas (`no_consent`); as mensagens automáticas levam no fim o link da página «Meus dados» (quando a loja tem `public_base_url`). Retirar nunca é barrado.
5. **O restaurante é avisado e responde:** o pedido gera um aviso no sino («Pedido do cliente: acesso aos dados. Veja em Clientes.», sem o nome), um banner e um selo «Pedido LGPD» na lista de clientes, e a ficha do cliente tem «Pedidos do titular»: iniciar, exportar os dados e concluir, corrigir nome e e-mail, anonimizar e concluir, recusar (motivo obrigatório) e registrar um pedido recebido por telefone. O aviso some quando o pedido fecha. Os rótulos de consentimento da ficha estavam trocados (mostravam finalidades que não existem) e foram corrigidos.
6. **Contra abuso:** no máximo 10 concessões por hora por cliente e finalidade; 5 pedidos por dia por cliente; repetir um pedido que já está aberto devolve o mesmo (`already_open`) em vez de criar outro.
- Prova: 5 testes de banco em [test/privacidade-cliente.test.mjs](../test/privacidade-cliente.test.mjs) (sem vazamento de dado pessoal, concessão e retirada com histórico e limite, fila cancelada e rodapé, pedido aberto, sino sem nome, fechamento e isolamento entre lojas) e 2 em [test/loja.test.mjs](../test/loja.test.mjs) (caixas desmarcadas; o caminho inteiro pelas mesmas chamadas das telas, inclusive o restaurante atendendo). Mutação: sem cancelar a fila, sem resolver o aviso ou expondo o nome em `my_privacy`, falha exatamente o teste que cobre cada um. Suíte: 246 de 246. No navegador, na página única: caixas desmarcadas, aviso aberto, pedido sem nenhum consentimento além do de executar o pedido, aviso por WhatsApp ligado e desligado, dois pedidos abertos pela vitrine, aviso no sino, banner e selo na lista, recusa sem motivo barrada, recusa com motivo, exportação com arquivo gerado e aviso resolvido; sem erro no console.
- **Limites (leia antes de contar com isso):**
  - O link do pedido prova que a pessoa tem o link, não quem ela é. Por isso a vitrine só **abre** pedidos; quem entrega a cópia dos dados ou apaga é o restaurante, depois de conferir quem pede (por exemplo, ligando para o telefone cadastrado). Ver `docs/OPERACAO.md` §6.
  - O texto do aviso é de demonstração. Precisa de revisão jurídica antes de valer para uma loja de verdade; mudou o texto, sobe a versão em nova migração.
  - Retirar o aviso cancela só as mensagens **automáticas**. A mensagem que o atendente manda pelo link do WhatsApp (modo manual) não passa por essa trava, e uma mensagem que já saiu não volta.
  - O motivo de uma recusa não aparece na página do cliente (ele vê «Recusado» e é orientado a ligar para a loja), para a anotação interna não vazar.
  - Não há tela para o restaurante definir o prazo de retenção (`tenant_settings.retention_months`) nem um campo de encarregado ou CNPJ; o aviso usa a razão social e o telefone da loja. A correção pela ficha cobre nome e e-mail (o telefone identifica o cliente).
  - **Não verificado:** envio real por WhatsApp (o rodapé foi testado no texto que entra na fila), Realtime do Supabase (mesmo ponto do A1) e o texto em telas pequenas de celular de verdade.

### Baixo

| # | Achado | Evidência | Correção |
|---|---|---|---|
| B1 | Preços sem auditoria e com autoria falsificável | `product_prices` não tem gatilho; `created_by` é preenchido pelo cliente; períodos passados são editáveis | Gatilho que grava `auth.uid()` e auditoria; proibir editar período encerrado. Pedidos antigos não mudam (guardam o preço) |
| B2 | Funcionários veem o telefone dos colegas | Cozinha lê `users.phone` dos 7 usuários do restaurante | Mostrar telefone só a dono e gerente |
| B3 | `btree_gist` instalada em `public` | ~270 funções `gbt_*`/`*_dist` expostas no schema público, executáveis pelo visitante (inofensivas, mas poluem) | `create extension btree_gist with schema extensions` |
| B4 | 81 chaves estrangeiras sem índice de apoio | Consulta ao catálogo; as de consulta frequente: `coupon_redemptions`, `financial_transactions`, `message_logs`, `deliveries` | Medir com `EXPLAIN` em volume real antes de criar; a maioria é de tabelas pequenas ou de colunas de usuário |
| B5 | Códigos de cupom podem ser descobertos | Motivos diferentes (`not_found`, `inactive`, `expired`, `min_order`) e sem limite de tentativas | Limite de taxa na cotação; manter os motivos só depois do limite |
| B6 | Sem cabeçalhos de segurança | `panel/index.html` não tem CSP; `panel/server.mjs` não manda CSP, `nosniff`, `Referrer-Policy` | Definir no host de produção. Não achei XSS: `h` escapa `& < > " '`, `raw()` só recebe ids e constantes, os 3 usos de `innerHTML` escapam |
| B7 | Pequenas arestas de dado | `payments.net_cents` sem `CHECK`; `bcrypt` com custo 8 no login local; `localStorage` guarda nome, telefone e endereço se «lembrar» estiver marcado | `CHECK (net_cents >= 0)`; produção usa o login do Supabase; ver M5 |

**Baixos · tratamento** (19/12/2026; migração `db/migrations/0022_baixos_auditoria.sql`, servidor local, [test/baixos.test.mjs](../test/baixos.test.mjs)):

| # | Situação | O que foi feito | O que fica de fora |
|---|---|---|---|
| B1 | **corrigido** | Gatilho em `product_prices`: o autor (`created_by`) é sempre o usuário da sessão (o que vier no comando é ignorado); o único `UPDATE` permitido é fechar o período vigente; período fechado não muda nem some; `DELETE` barrado (`price_history_locked`). Inserção sem sessão de usuário (serviço, importação) deixa um registro `price_inserted_direct`. O caminho normal continua auditado uma vez, por `set_product_price` | Quem tem acesso de superusuário ao banco pode desligar o gatilho (vale para qualquer gatilho) |
| B2 | **corrigido** | `users` não entrega mais a coluna `phone` a nenhum usuário logado. A visão `users_visible` entrega o telefone só para a própria pessoa, para quem tem `team.read` (dono e gerente) num restaurante a que a pessoa pertence, e para a administração da plataforma. Nome e foto seguem visíveis a quem divide restaurante. O painel lê `users` pela visão | O telefone de entregadores cadastrados em `delivery_drivers` é outro dado (cadastro de entrega) e segue como estava |
| B3 | **corrigido** | `btree_gist` movida para o schema `extensions`: as 188 funções saem do schema público (o exposto pela API). As restrições de exclusão (preço, horário, taxa de entrega) seguem valendo e testadas | A migração 0001 continua criando a extensão em `public` e a 0022 a move: migração já aplicada não se reescreve. Em outro banco, o `schema extensions` precisa existir (a 0022 o cria se faltar) |
| B4 | **corrigido, sem medir** | 29 índices nas chaves estrangeiras de consulta frequente (filhos de pedido, pagamento, cliente, entrega, cupom, mensagem, cardápio). Dos 86 sem índice sobraram 48, cada um com o motivo registrado em `SEM_INDICE` no teste, que **falha quando aparece uma chave nova sem índice** e não decidida. O teste confere que o planejador usa o novo índice | **Não medi com volume real**, como a auditoria pedia: confirme com `EXPLAIN` e carga de um restaurante de verdade antes de criar mais índices ou de remover algum. Índices custam escrita |
| B5 | **em aberto** | Nada mudou. O motivo certo de cada recusa de cupom (inexistente, inativo, vencido, canal, mínimo…) é exigido pelo teste 19 do Documento Mestre, então não dá para esconder. O limite de tentativas **não cabe no banco sem mudar o contrato**: uma recusa é um erro, e um erro desfaz tudo o que a chamada gravou, inclusive o contador de tentativas. Contar tentativas exigiria que a cotação e o pedido devolvessem a recusa como resposta normal (não como erro), com ajuste no painel, nos testes e na vitrine de demonstração | Decisão do responsável: (a) mudar o contrato e contar por loja no banco, ou (b) limitar por origem no gateway, junto com o limite do M1/M2. Hoje o risco é alguém descobrir um código de cupom por tentativa e erro, o que dá desconto em pedido que ele pagaria de qualquer forma |
| B6 | **corrigido no servidor local** | `panel/security-headers.mjs` define CSP (script só da própria origem, sem inline nem `eval`; objetos, `<base>` e moldura bloqueados; sem chamada a serviço externo), `nosniff`, `Referrer-Policy: no-referrer`, `Permissions-Policy` e COOP. Vale em toda resposta de `panel/server.mjs` (inclusive 403 e 404), e o teste confere os cabeçalhos e que a página e o código do painel obedecem à política (sem `<script>` embutido, sem manipulador inline, sem `eval`). Conferido no navegador: o painel abre e funciona sob a política, sem violação no console | **A concessão é `style-src 'unsafe-inline'`** (o painel usa atributos `style`); não libera script. **Produção:** os mesmos cabeçalhos precisam ser configurados no host real (lista em `docs/OPERACAO.md` §8), com a URL do Supabase em `connect-src`. A página única e o artefato não podem trazer cabeçalhos próprios: quem manda é o host onde estiverem |
| B7 | **em parte** | `CHECK` em `payments.net_cents`: entre 0 e o valor cobrado (reembolso não mexe nele). O `localStorage` foi tratado no M5 (caixas desmarcadas e «esquecer neste aparelho») | **bcrypt com custo 8 mantido de propósito**: é só do login local (`db/local/auth_stub.sql`, que não vai para produção) e custo maior faz o banco de demonstração demorar a abrir no navegador (cada conta é cifrada na criação). Produção usa o login do Supabase. Se o substituto local algum dia for exposto, suba o custo |

### Só existem na demonstração (não podem ir para produção)

Senha das contas de demonstração mostrada na tela de login; `window.mf` no console, que dá acesso total ao banco local (`driver.sql`); `/boot.json` com todas as migrações; `scripts/standalone-boot.mjs`. Precisa de um build de produção sem eles.

## O que está bem (com evidência)

- **Isolamento:** 62 de 62 tabelas com RLS; toda política de `INSERT`/`UPDATE` tem `WITH CHECK`; só `permissions` e `plans` ativos são legíveis sem filtro, e são catálogos públicos. Dois restaurantes de demonstração, 4 usuários lendo o outro restaurante: 0 linhas.
- **Funções:** 0 funções `SECURITY DEFINER` sem `search_path` fixo (schemas `public` e `app`); 14 funções internas só do `service_role`; o visitante executa apenas `create_order`, `customer_cancel_order`, `store_info`, `store_menu`, `store_quote`, `store_zones`, `store_delivery_quote`, `track_order`.
- **Segredos:** o banco guarda só referências (`vault:…`); a coluna de credenciais do WhatsApp tem leitura negada por coluna; `users` só deixa o próprio usuário mudar nome, telefone e foto.
- **Dinheiro:** tudo em centavos inteiros (`bigint`), 0 colunas de data sem fuso; total do pedido amarrado por `CHECK` (`total = subtotal − desconto + entrega`) e linha por `CHECK`; pagamento com valor diferente é ignorado e registrado; webhook idempotente.
- **Trilha:** `audit_logs` e mais 7 tabelas só de inclusão; 24 outras tabelas com gatilho de auditoria, com máscara em dados de cliente.
- **Cliente existente não é sobrescrito:** pedido com o telefone de outra pessoa não muda nome nem e-mail do cadastro (executado).
- **Login local:** bcrypt, mesma resposta para e-mail inexistente e senha errada, travamento por tentativas, token de 256 bits guardado só como hash, validade de 12 horas.
- **Código:** SQL dinâmico em 6 pontos, todos com `format(%I/%L)` sobre listas fixas internas; servidor local bloqueia `../` e escuta só em `127.0.0.1`; 1 dependência (PGlite, só de desenvolvimento), nenhuma biblioteca no painel; webhook confere a assinatura sobre o corpo bruto com comparação de tempo constante.
- **Documento Mestre §14:** os 20 testes obrigatórios existem, e `fase9` falha se algum título sumir (`docs/MATRIZ-TESTES.md`).

## O que esta auditoria não cobre

- **Concorrência real** (o banco de teste tem uma conexão só), **carga**, **backup e restauração reais**.
- **Provedor de pagamento real** e **Edge Functions em Deno** (nunca rodaram; só a lógica compartilhada é testada).
- **A API do Supabase na frente do banco** (PostgREST): os papéis `anon`/`authenticated` são emulados aqui; a exposição real precisa ser conferida no ambiente de testes.
- **Interface:** sem teste automatizado de tela; **acessibilidade** (leitor de tela, contraste, teclado) não foi auditada.
- **`npm audit`** não foi rodado, porque consulta a internet e o projeto é local; há uma só dependência, de desenvolvimento.
- **Revisão jurídica** (LGPD, reembolso, termos): é decisão do responsável com apoio jurídico.

## Ordem sugerida de correção

1. ~~**A1**~~ feito em 19/12/2026.
2. ~~**M3** e **M4**~~ feitos em 19/12/2026 (migração 0019).
3. ~~**M1** e **M2**~~ mitigados em 19/12/2026 (migração 0020). Falta a parte de infraestrutura: limite por origem no gateway, anti-robô no fechamento do pedido e verificação do telefone por código.
4. ~~**M5**~~ corrigido em 19/12/2026 (migração 0021). Falta o texto jurídico e, se a loja quiser, prova de identidade por código no telefone.
5. ~~Baixos~~ tratados em 19/12/2026 (migração 0022 e cabeçalhos do servidor local). Fica o **B5** (decisão: contrato ou gateway), os cabeçalhos no host de produção e a medição dos índices com volume real.

Cada correção entra como teste novo (A1, M3, M4, M1, M2, M5 e os baixos têm o caso exato descrito acima como teste).

## Como reproduzir

```
node scripts/auditoria-catalogo.mjs      # catálogo: RLS, permissões, funções, tipos, índices, gatilhos (imprime JSON)
node scripts/auditoria-isolamento.mjs    # isolamento: leitura e escrita cruzadas, o que cada papel enxerga, políticas (imprime JSON)
```

Os dois sobem o banco de demonstração em memória; as tentativas de escrita rodam em transação sempre desfeita. Nada é gravado em disco nem enviado a lugar nenhum.
