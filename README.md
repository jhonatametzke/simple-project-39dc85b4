# MarmitaFlow — banco e painel (local)

Banco de dados, regras de negócio, rotinas de borda e o **painel do restaurante** do MarmitaFlow, escritos conforme o Documento Mestre v1.0 e as decisões A1–A13.
**Tudo é local. Nada foi publicado, hospedado nem enviado a nenhum serviço** (pedido do responsável: "não publica em lugar nenhum").
O Documento Mestre (§18) exige aprovação explícita antes de qualquer publicação em produção; esse passo não foi dado.

## Como rodar

```powershell
npm install
npm test                   # 236 testes
node panel/server.mjs      # painel em http://127.0.0.1:5174 e vitrine em http://127.0.0.1:5174/#/loja/marmitaria-da-ana (só este computador)
```

Os testes rodam num Postgres 17 em memória (PGlite) com um substituto do ambiente Supabase (papéis `anon`, `authenticated`, `service_role`,
`auth.uid()`) e um substituto do login do Supabase (`db/local/auth_stub.sql`, ver «O login» abaixo), aplicando as migrações em ordem. Nenhum serviço externo é usado.

## Preview no navegador e no Lovable (`npm run dev`)

O MarmitaFlow não depende de Vite. O Vite está aqui só como camada mínima para servir a demonstração (por exemplo, no preview do Lovable):

- `dist/` já vem no repositório com o painel (`marmitaflow-painel.html`, 8,6 MB) e a vitrine (`marmitaflow-vitrine.html`) gerados, então `npm install` e `npm run dev` sobem o Vite na porta 8080 na hora.
- `/` é uma página com dois links: `/marmitaflow-painel.html` (contas de demonstração) e `/marmitaflow-vitrine.html`.
- Depois de mudar o código do painel, das migrações ou da vitrine, rode `npm run gera:site` para regenerar os dois arquivos de `dist/` (cerca de 20 s) e commite-os.
- `npm run build` copia o mesmo conteúdo para `site/`. O banco (PGlite) roda dentro do navegador, com dados fictícios.
- Não foi testado dentro do próprio Lovable, só com `npm run dev` e `vite build` num computador.

## O painel (`panel/`)

Interface em português para o dono, gerente, atendente, cozinha, financeiro e entregador, mais a administração da plataforma. É HTML, CSS e
JavaScript puros (sem build, sem biblioteca de terceiros). O servidor local (`panel/server.mjs`) só escuta em `127.0.0.1`, entrega os arquivos do painel e o
motor do banco; **não chama nenhum serviço de fora**.

O banco roda **dentro do navegador** (PGlite, o mesmo Postgres dos testes, guardado no IndexedDB), com as 23 migrações e dados de demonstração criados pelas mesmas
funções que o sistema usa (pedidos de verdade em todas as etapas). A primeira abertura demora cerca de 45 segundos para montar o banco; as seguintes são
imediatas. «Refazer a demonstração do zero», na tela de entrada, apaga tudo e recomeça.

A entrada é por **e-mail e senha** (ver «O login» abaixo). A tela de entrada também lista as contas de demonstração: clicar numa delas só preenche o e-mail e a senha de demonstração (`DEMO_PASSWORD`, em `panel/js/seed.mjs`); quem entra é verificado pelo banco do mesmo jeito. Traz ainda os cartões «Vitrine do cliente», que abrem a loja sem entrar.

| Conta de demonstração | Papel | Vê |
|---|---|---|
| Ana Souza | Proprietário | tudo do restaurante, incluindo configurações, plano e auditoria |
| Érica Costa | Gerente | operação, dashboard, cardápio, estoque, cupons, financeiro, equipe |
| Davi Lima | Atendente | pedidos (incluindo novo pedido de balcão), cozinha, entregas, clientes, cardápio |
| Kaique Rocha | Cozinha | só a fila de preparo |
| Lia Prado / Tiago Neves | Entregador | só as próprias entregas (pelo celular) |
| Fabiana Alves | Financeiro | início, dashboard, pedidos e financeiro |
| Roberto Campos | Proprietário de outro restaurante | prova o isolamento entre restaurantes |
| Administração MarmitaFlow | Plataforma | dashboard da plataforma, saúde, restaurantes, planos e acessos de suporte, sem ver dados de clientes |

Telas: Início, **Dashboard** (ver «O dashboard» abaixo), Pedidos (quadro por etapa e novo pedido), Cozinha, Entregas (fila, problemas, entregadores, regiões e taxas), Clientes (com exportação e
anonimização LGPD), Cardápio, Estoque e fichas técnicas, Cupons, Financeiro (caixa e conferência), Mensagens (WhatsApp por link, modelos e histórico), Equipe,
Configurações e **Laboratório**. O Laboratório existe só no ambiente de demonstração: faz o papel do cliente na loja online (cria um pedido de mentira e deixa rodar a rotina que cancela pedido sem confirmação).
Não há pagamento online: quem confirma e registra o recebimento é a equipe do restaurante, pelas telas de Pedidos.

## O dashboard (`panel/js/views/dashboard.mjs`)

Uma tela só, com até duas abas conforme quem entrou. Só leitura; os números vêm de duas funções novas (migração 0017) que conferem a permissão no banco, linha a linha:

- **Vendas e operação** (`dashboard_overview`, exige `reports.read`: dono, gerente e financeiro): faturamento, vendas, ticket médio e clientes (novos e que voltaram), cada um
  comparado com o período anterior do mesmo tamanho (seta e sinal, não só cor); faturamento por dia; pedidos abertos por etapa e atrasados agora; mais vendidos; pedidos por
  hora; modalidade, canal e forma de pagamento; do pedido à venda (pagos, cancelados depois de pagos, abandonados, esperando pagamento); tempo até ficar pronto e pedidos
  concluídos no prazo; financeiro (itens sem a taxa de entrega, taxas, descontos, reembolsado e recebido por forma de pagamento); média por dia da semana (a partir de 8 dias);
  entregas (situação, tempo em rota, no prazo, problemas e por entregador); estoque abaixo do mínimo e mais consumidos (exige `inventory.read` e uma filial escolhida);
  os 10 pedidos mais recentes (só o número, nunca o cliente); cupons usados. Respeita a unidade escolhida no topo.
- **Visão da plataforma** (`platform_overview`, só a administração): restaurantes ativos, quantos venderam, vendas dos restaurantes (o que eles venderam aos clientes deles,
  **não** a receita da MarmitaFlow), vendas por dia e por dia da semana, restaurantes que mais venderam, a lista de todos os restaurantes (situação, plano, pedidos, vendas), planos e
  assinaturas, pagamentos, do pedido à venda, entregas (só totais) e a saúde do sistema (reaproveita `platform_health`).
  Nenhum dado pessoal de cliente aparece, e o teste confere isso procurando nome, telefone e e-mail de cada cliente na resposta.

Período: Hoje, 7 ou 30 dias (até 92 no banco). Dia = o dia do restaurante, não o do servidor. «Venda» é pedido pago e não cancelado; cancelado depois de pago foi reembolsado.
Os gráficos são HTML e CSS puros (nada externo), com dica ao passar o mouse, versão em tabela, descrição para leitor de tela, modo escuro e layout de celular.

**Painel sem servidor:** `node scripts/build-panel-standalone.mjs` gera `dist/marmitaflow-painel.html` (~8,5 MB), o painel INTEIRO (login, as 15 telas, vitrine do cliente) numa página só. Dentro dela vão o motor do banco (PGlite, WebAssembly, comprimido), as migrações e o código das telas; ao abrir, a página cria o banco na memória da aba e o restaurante de demonstração (com datas de hoje; leva ~20 s). É o mesmo banco de verdade, com as mesmas permissões: um pedido feito na vitrine aparece no «Pedidos» do painel, e dá para atender, cozinhar, despachar e pagar de ponta a ponta. Ao fechar a página, tudo some. Um «ligador» de módulos (no próprio script) junta os arquivos; `scripts/standalone-boot.mjs` substitui o `boot.mjs`; a navegação `#/pedidos` fica por dentro (artefato só aceita `#nome`) e, se o navegador bloquear o armazenamento local, a sessão fica na memória. `node scripts/serve-dist.mjs` serve a pasta `dist/` em 127.0.0.1:5175 só para conferir no navegador (`?estrito` aplica as restrições de um artefato). O «Vai atrasar» da Cozinha (que antes só avisava o atendimento por dentro) agora também chega ao cliente: `track_order` devolve `delay` (só o horário do aviso, nunca a observação interna) enquanto o pedido está confirmado ou em preparo, e o acompanhamento mostra um aviso amarelo e «Previsão original». Na vitrine aberta de dentro do painel há uma faixa fixa «← Voltar ao painel do restaurante» no topo (no artefato o botão «voltar» do navegador não funciona, porque a navegação fica por dentro da página). Publicado como terceiro artefato privado do dono (a pedido dele, 2026-12-13). O teste `painel-standalone.test.mjs` confere o ligador, que a página compila, não usa rede, tem as 15 telas e que o motor do banco e as migrações embutidos são os de verdade.

**Vitrine sem servidor:** `node scripts/build-store-standalone.mjs` gera `dist/marmitaflow-vitrine.html`, outro arquivo só, com a MESMA tela da vitrine do cliente (`panel/js/loja/`) rodando sobre um «banco» de brinquedo (`scripts/demo-store.mjs`): cardápio, regiões de entrega e regras dos cupons vêm de uma foto do banco de demonstração, e o pedido é simulado na própria página (nada vai ao banco; o andamento é acelerado: ~1,5 min do pagamento à entrega). O teste `vitrine-standalone.test.mjs` compara 28 cotações com o `store_quote` de verdade (preço, taxa, cupom e erros) e confere formato de `create_order` e `track_order`, andamento, cancelamento, Pix vencido e envio repetido. Foi publicado como segundo artefato privado do dono (a pedido dele, 2026-12-13).

**Sem servidor:** `node scripts/build-standalone.mjs` gera `dist/marmitaflow-dashboard.html`, um arquivo só (CSS, a mesma tela e uma foto dos números da demonstração embutidos) que abre com duplo clique, sem rede. É uma foto: não atualiza sozinha. Foi o arquivo usado no artefato privado do dono (publicado a pedido dele em 2026-12-13); o teste confere que não há recurso externo nem dado pessoal nele.

Para o dashboard ter o que mostrar, a demonstração ganhou **histórico**: 21 vendas e 2 cancelamentos recuados até 10 dias no calendário, mais um segundo restaurante (Sabor do Bob)
vendendo. Os pedidos passam pelo caminho normal e só no fim têm as datas recuadas (única parte do seed que mexe em datas); o teste confere que a conciliação do financeiro continua fechando.

## A vitrine do cliente (`panel/js/loja/`)

A loja que o cliente final usa, ligada ao mesmo banco: `http://127.0.0.1:5174/#/loja/<endereço-da-loja>` (o painel tem o botão «Ver vitrine» e, em cada pedido,
«Ver como o cliente vê»). Roda na **mesma página e no mesmo banco** do painel (o IndexedDB só aceita uma aba por vez; uma segunda aba recebe um aviso).
Sem cadastro nem senha. O visitante só chama as funções públicas do banco (`store_info`, `store_menu`, `store_zones`, `store_quote`, `create_order`,
`track_order`, `customer_cancel_order`); preço, cupom, taxa, horário e estoque são sempre decididos no banco.

- **Cardápio** por categoria, busca, destaque e indisponíveis; produtos com opções obrigatórias e limites por grupo (a tela só libera «Adicionar» quando as escolhas valem).
- **Sacola** guardada no aparelho; se o cardápio mudar, os itens que não valem mais são apontados e bloqueiam o pedido.
- **Checkout:** entrega (bairro escolhido na lista de bairros atendidos, com a taxa de cada região) ou retirada; cupom; forma de pagamento **na entrega ou na retirada** (dinheiro com «troco para quanto», cartão na maquininha ou Pix direto para a loja), conforme o que a loja aceita. O total mostrado vem de `store_quote`, que roda o pedido inteiro por dentro do banco e desfaz tudo (nada é gravado), então prévia e pedido nunca divergem.
  Duplo clique ou rede lenta não duplicam o pedido (`checkout_token`); se o preço mudar no meio do caminho, o banco recusa e a tela cota de novo.
- **Acompanhamento** por link com código (`#/loja/<loja>/pedido/<código>`): etapas, previsão, itens, andamento, ligar para a loja e cancelar (até a loja preparar e enquanto nada foi recebido).
  Atualiza sozinho a cada 4 segundos. O acompanhamento público não mostra telefone, e-mail nem endereço do cliente.
- **Sem pagamento online:** o pedido nasce «aguardando a loja confirmar». A loja confirma (em geral por telefone ou WhatsApp), prepara e, na entrega ou na retirada, registra o recebimento.
  Na versão de demonstração da vitrine (arquivo único) a «loja» confirma sozinha depois de poucos segundos, só para dar para ver o acompanhamento andar.
- **Privacidade:** consentimentos separados (andamento por WhatsApp, promoções) e «lembrar meus dados» opcional, guardados só neste aparelho.

**Conferido à mão** no navegador do aplicativo (computador e celular): cardápio, opções, sacola, cupom válido e inválido, bairro sem entrega, retirada, escolha da forma de pagamento e do troco,
cada etapa vista pelo cliente depois de a loja avançar o pedido, cancelamento, loja pausada e loja inexistente. **Sem teste automatizado de tela**; `loja.test.mjs` cobre as regras e as
chamadas ao banco.

**Como a segurança funciona:** o painel só esconde botões (`my_access()` devolve papéis e permissões). Quem recusa é o banco, por RLS e funções; o teste
`painel.test.mjs` confere que o que o menu esconde também é recusado no banco.

**Como ligar num Supabase de verdade:** as telas falam só com `panel/js/api.mjs` (`rpc`, `select`, `insert`, `update`, `remove`) e, para entrar, com `panel/js/auth.mjs` (`signIn`, `restore`, `signOut`, `changePassword`). Trocar esses dois arquivos por versões que
chamem o `supabase-js` com a mesma interface é o caminho; as telas não mudam. **Isso não foi feito nem testado.**

## O login (e-mail e senha)

A tela de entrada pede e-mail e senha, e quem confere é o banco. No ambiente local o banco imita o GoTrue (o login do Supabase) em `db/local/auth_stub.sql`. **Esse arquivo não é migração e nunca vai para produção**: lá quem guarda senha é o Supabase Auth, e um teste confere que nenhuma migração mexe em senha.

- **Senha:** nunca é guardada, só o hash bcrypt. Política: 8 a 72 caracteres, sem sequências óbvias (`12345678`, `aaaaaaaa`, lista curta de senhas comuns) e diferente do e-mail.
- **Erro igual para tudo:** e-mail que não existe e senha errada dão a mesma resposta (e gastam o mesmo tempo de bcrypt), então não dá para descobrir quem tem conta.
- **Trava:** 5 erros seguidos em 15 minutos trancam aquele e-mail por 15 minutos, exista ele ou não. Um acerto zera a conta. (Custo conhecido: quem sabe o e-mail de alguém pode trancá-lo por 15 minutos. O Supabase tem limite de taxa próprio em produção.)
- **Sessão:** um token aleatório de 256 bits; o navegador guarda só ele (`mf-session`) e o banco guarda só o SHA-256. Vale 12 horas, ou até «Sair», trocar a senha ou o usuário ser bloqueado. Quem trocou a senha mantém a sessão atual; as outras são encerradas.
- **Minha conta:** trocar a própria senha (pede a atual). Sair encerra a sessão no banco: um token copiado deixa de valer.
- **O que este login não é:** como o banco inteiro roda dentro do navegador, quem abre o console do navegador deste computador pode fazer qualquer coisa nele. A barreira de verdade (JWT assinado, RLS contra quem não é o usuário) só existe com o Supabase. Também **não há** recuperação de senha por e-mail, convite de novos membros com senha, confirmação de e-mail, autenticação em dois fatores nem login social: tudo isso é do Supabase Auth.
- Um teste (`login.test.mjs`) cobre tudo acima; a tela foi conferida à mão no navegador (computador e celular).

## O que existe

| Pasta / arquivo | Conteúdo |
|---|---|
| `panel/` | O painel (servidor local, telas, dados de demonstração). Ver a seção acima |
| `db/migrations/0001…0022` | O banco inteiro, em ordem (tabela abaixo) |
| `db/local/auth_stub.sql` | Substituto local do login do Supabase (senha, sessão, trava). **Só para o ambiente local**; não é migração |
| `edge/_shared/` | Lógica da borda em JavaScript puro: rotinas de operação (expirar pedido sem confirmação, enviar WhatsApp) e o enviador de testes («mock») |
| `edge/ops-jobs/index.ts` | Envoltório fino para Edge Functions do Supabase (Deno). **Escritos mas nunca executados** (não há Deno nesta máquina); só a sintaxe foi conferida |
| `test/` | 236 testes: um arquivo por fase, `borda.test.mjs` para a borda, `fase9.test.mjs` para a preparação comercial, `painel.test.mjs` para o painel (papéis, camada de dados, fluxos e servidor local) `loja.test.mjs` para a vitrine (carrinho, cotação sem gravar, caminho do cliente), `login.test.mjs` para o login (senha, trava, sessão, troca de senha, demonstração) e `dashboard.test.mjs` para o dashboard (cada número conferido contra o livro-razão, os pedidos ou o outro período; permissões; sem dado pessoal) |
| `docs/MATRIZ-TESTES.md` | Os 20 testes obrigatórios do documento, cada um ligado ao teste que o cobre (conferido automaticamente) |
| `docs/OPERACAO.md` | Rotinas agendadas, backup e recuperação, monitoramento, onboarding de restaurantes e lista para a publicação |
| `docs/AUDITORIA.md` | Auditoria de 19/12/2026: achados por gravidade (1 alto, 5 médios, 7 baixos; A1, M3, M4 e M5 corrigidos, M1 e M2 mitigados; baixos: B1, B2, B3, B4 e B6 corrigidos, B7 em parte, B5 em aberto), o que está bem, o que não foi coberto e como reproduzir (`scripts/auditoria-catalogo.mjs`, `scripts/auditoria-isolamento.mjs`) |
| `../loja.html`, `../marmitaflow-fase0.html` | Protótipo antigo da vitrine (substituído por `panel/js/loja/`) e o documento da Fase 0 (anteriores, fora desta pasta) |

| Migração | Fase | Assunto |
|---|---|---|
| 0001 base | 0 | utilitários, erros, telefone, papéis |
| 0002 accounts | 1 | usuários, restaurantes, vínculos, permissões, auditoria, concessão de suporte |
| 0003 tenant_setup | 1 | planos, assinatura, configurações, horários, criação de restaurante |
| 0004 menu | 2 | cardápio, preços com histórico, vitrine pública (`store_menu`) |
| 0005 customers | 2 | clientes, endereços, consentimentos, pedidos de titulares (LGPD) |
| 0006 delivery_zones | 2 | regiões de entrega e taxas |
| 0007 orders | 3 | pedidos, máquina de estados, numeração, histórico |
| 0008 payments | 3 | pagamentos, reembolsos, `create_order`, cancelamento (o webhook e o provedor saíram na 0023) |
| 0009 kitchen | 4 | fila da cozinha, marcas de preparo, atraso |
| 0010 deliveries | 5 | entregadores, entregas, problemas na entrega |
| 0011 messaging | 6 | WhatsApp (botão/link e fila automática), modelos, avisos internos |
| 0012 finance | 7 | livro-razão, conferência, fechamento de caixa, relatórios |
| 0013 inventory_coupons | 8 | insumos, movimentos, fichas técnicas, baixa automática, cupons |
| 0014 platform_lgpd | 9 | preço de plano, uso do plano, saúde da plataforma, exportação e retenção LGPD |
| 0015 my_access | painel | `my_access()`: papéis, permissões, unidades e ajustes operacionais de quem está logado (monta o menu do painel) |
| 0016 storefront | vitrine | `store_info` passa a informar modalidades, formas de pagamento disponíveis e prazos; `store_quote`: cotação do pedido (subtotal, cupom, taxa, total) com as regras e os erros do `create_order`, sem gravar nada |
| 0017 dashboard | painel | `dashboard_overview` (restaurante: vendas, funil, cozinha, cupons, comparação com o período anterior) e `platform_overview` (administração: restaurantes, vendas, planos, pagamentos); só leitura, sem dado pessoal, nenhuma executável sem entrar |
| 0018 link do cliente | auditoria A1 | `orders.public_token`/`checkout_token` saem do SELECT do papel logado; mensagens ao cliente só para `orders.update`; `order_customer_link` entrega o link com permissão e registro (ver `docs/AUDITORIA.md`) |
| 0019 LGPD | auditoria M3 e M4 | Consentimento e pedido de titular só por função (`record_consent`, `revoke_consent`, `open_data_request`, `update_data_request`), com data e versão da política do servidor, travas contra adulteração e auditoria; contato do cliente em `orders` só pela visão `orders_visible` (financeiro vê nome, final do telefone e região) |
| 0020 abuso da vitrine | auditoria M1 e M2 | Teto por loja de pedidos sem pagamento por hora (`tenant_settings.storefront_unpaid_per_hour`, padrão 60; barra só quem nunca pagou); limite de 3 pendentes por telefone só na vitrine; `anonymize_unpaid_customers` (limpeza de cliente fantasma). Limite por origem e anti-robô continuam sendo do gateway |
| 0021 privacidade do cliente | auditoria M5 | A vitrine passa a ter aviso de privacidade (`privacy_notice`) e a página «Meus dados» pelo link do pedido (`my_privacy`, `my_set_consent`, `my_open_request`): ligar e desligar avisos, abrir pedido de acesso, correção, eliminação ou cópia, com limites contra abuso. Retirar o aviso por WhatsApp cancela a fila automática; mensagens automáticas levam o link da página; o pedido do cliente vira aviso no sino do restaurante (`data_request`). Política `2026-12-19.2`. O texto ainda precisa de revisão jurídica |
| 0022 baixos da auditoria | auditoria B1 a B7 | Histórico de preços imutável (gatilho: autor do servidor, só se fecha o período vigente, sem apagar); telefone dos colegas só por `users_visible` (dono, gerente e a própria pessoa); `btree_gist` no schema `extensions`; 29 índices em chaves estrangeiras de consulta frequente (as demais, decididas em `test/baixos.test.mjs`); `payments.net_cents` entre 0 e o valor. Cabeçalhos de segurança do servidor local em `panel/security-headers.mjs`. O B5 (limite de tentativas de cupom) segue em aberto |
| 0023 pagamento na entrega | decisão de 20/12/2026 | Sem pagamento online. O pedido nasce `pending_confirmation`; a loja confirma (`orders.confirm`), prepara e registra o recebimento (`register_payment`, permissão `payments.register`); devolução só registrada (`register_refund`). Forma de pagamento escolhida pelo cliente (dinheiro com troco, cartão, Pix direto), prazo para a loja confirmar (`confirm_expire_minutes`) e rotina `expire_unconfirmed_orders`. Saem provedor, webhook, tentativas, expiração de Pix e reembolso por provedor; o teto de abuso da vitrine (0020) passa a contar pedidos não confirmados |

## Garantias que o banco impõe (e que os testes verificam)

- **Isolamento:** toda tabela de dados tem `tenant_id`, chaves estrangeiras compostas e RLS. Um teste varre o catálogo e falha se aparecer
  tabela sem RLS, função privilegiada sem `search_path` fixo, função pública exposta ao visitante fora da vitrine, ou escrita direta liberada nas
  tabelas que só o servidor grava.
- **Nenhum pedido vai para a cozinha sem a loja confirmar:** o pedido só sai de «aguardando a loja confirmar» por quem tem a permissão `orders.confirm` (ou pelo aceite automático, se a loja ligar).
  Pedido que a loja não confirma no prazo é cancelado pela rotina `expire_unconfirmed_orders`.
- **Recebimento só pela loja, uma vez só:** `register_payment` exige a permissão `payments.register`, o pedido confirmado e o pagamento ainda a receber; devolução só pela `register_refund` (permissão `payments.refund`), limitada ao que foi recebido e com chave de idempotência; o livro-razão grava cada recebimento e devolução uma única vez.
- **Histórico íntegro:** estados só mudam por funções; histórico de pedido, entrega, cozinha, financeiro, estoque e auditoria só aceita inclusão.
- **Cartão:** nada de número de cartão: a cobrança é na maquininha da loja e o sistema só guarda a forma de pagamento escolhida e o valor.
- **Dinheiro em centavos inteiros** em todo o banco.

## Decisões A1–A13: situação

| # | Decisão | Situação |
|---|---|---|
| A1 | Provedor de pagamento | **Substituída (decisão de 20/12/2026): não há pagamento online.** Dinheiro, cartão na maquininha e Pix direto para a loja, na entrega ou na retirada; a loja confirma o pedido e registra o recebimento (migração 0023, `docs/PAGAMENTO-NA-ENTREGA.md`) |
| A2 | Endereço da loja `/slug` | Feito (`store_*` por slug) |
| A3 | Agendamento fora do MVP | Feito (`scheduled_for` fica sempre nulo) |
| A4 | Acompanhamento só por status | Feito (`track_order`, sem localização) |
| A5 | Limites e recursos em JSON; preços na Fase 9 | Feito. Colunas de preço existem, **sem valores** (decisão comercial) |
| A6 | WhatsApp inicial por botão/link | Feito; envio automático por API também existe, desligado até haver conta |
| A7 | Aceite automático por padrão | **Mudou:** o padrão agora é a loja confirmar (`accept_mode = 'manual'`); o aceite automático continua como opção |
| A8 | Devolução total até «Confirmado»; depois, o restaurante escolhe | Feito, agora como **devolução registrada à mão** (`register_refund`). **Validar o texto com jurídico** |
| A9 | Pagamento tardio: reembolso total automático e alerta | Deixou de existir (não há pagamento online) |
| A10 | 15 minutos para pagar | **Mudou:** prazo para a loja confirmar o pedido (`confirm_expire_minutes`, padrão 60 min, de 10 a 1440) |
| A11 | Acompanhamento só por token de link | Feito |
| A12 | Acesso de suporte temporário, com motivo, validade e registro | Feito |
| A13 | Retenção e anonimização | Mecanismo pronto e **desligado por padrão**: cada restaurante só anonimiza sozinho depois de definir o prazo. **O prazo precisa de validação jurídica** |

## O que ainda NÃO está pronto

1. **Pagamento online: decidido que não haverá.** Em troca, o recebimento é conferido à mão pela loja: não há conciliação com banco nem maquininha, e a devolução é feita fora do sistema (o sistema só registra). Detalhes e o que ficou de fora em `docs/PAGAMENTO-NA-ENTREGA.md`.
2. **Interface: painel e vitrine existem em demonstração; falta o que depende de fora.** Falta a ligação com um **Supabase real** (`api.mjs` e `auth.mjs`; o login por e-mail e senha existe, mas é o substituto local, sem recuperação de senha por e-mail, convite de membros, confirmação de e-mail nem segundo fator), o **endereço público `https://`** da loja e a **verificação em outros navegadores e leitores de tela**. Painel e vitrine foram conferidos à mão no navegador
   do aplicativo (computador e celular), mas **não há teste automatizado de tela**: `painel.test.mjs` e `loja.test.mjs` cobrem dados, regras e fluxos, não o desenho.
   Na vitrine, os produtos não têm foto (ilustração no lugar) e a «loja» do arquivo de demonstração confirma sozinha.
   Avisos de pedido novo são por consulta a cada 5 segundos, sem som nem notificação do sistema; o cliente também acompanha por consulta (4 segundos).
3. **Cobrança do próprio SaaS.** Planos têm limites e preço (sem valor), mas não há cobrança recorrente nem rotina que mude a assinatura quando o período vence. Depende de A1 e da etapa comercial.
4. **Concorrência real.** Os testes usam uma única conexão. Travas e índices únicos estão no código, mas só um Postgres sob carga prova as corridas
   (dois registros de recebimento ao mesmo tempo, último uso de um cupom, dois fechamentos de caixa).
5. **Edge Functions em Deno** nunca foram executadas, e **nenhum serviço externo** (Supabase, GitHub, provedor, WhatsApp) foi tocado.
6. **Testes de carga, metas de disponibilidade e tempo de resposta** (§15 pede após definir a infraestrutura).
7. **Publicação.** Não autorizada.

## Desvios em relação ao plano original (para quem for revisar)

- `create_order` e o webhook ficaram em `0008`, junto de pagamentos, e não em `0007`, porque o pedido nasce com o pagamento na mesma transação.
- O atendente recebeu a permissão `deliveries.operate` (as transições D4 e D5 dizem «entregador ou atendente»).
- O pedido cria o consentimento de WhatsApp quando o cliente marca o aceite no checkout.
- Defeito encontrado e corrigido na Fase 7: pagamento tardio ignorava a tarifa do provedor no líquido.
- Defeito encontrado e corrigido na Fase 9: `mark_refund_failed` (usada pela rotina) não avisava o restaurante; só o webhook avisava.
- Endurecimento na Fase 9: se a referência e o id do provedor apontarem para pagamentos diferentes, vale a referência.
- `pending_provider_work` passou a devolver também cobranças que ficaram sem criar no provedor e, em todos os itens, o nome do provedor e a **referência** do segredo (nunca o segredo).
- O documento lista «fichas técnicas com baixa automática» como fora do MVP (§17) e dentro da Fase 8 (§13). Foi feita como parte da Fase 8, atrás do recurso `stock` do plano e do modo
  `stock_mode = 'off'` por produto, então nada muda para quem não a ligar.
- O limite `max_orders_month` do plano é **só informativo**: a venda ao cliente final nunca é bloqueada por plano (decisão comercial pendente).
- A extensão `btree_gist` é criada no schema `public` (`0001`). No Supabase, prefira `create extension btree_gist with schema extensions`.
