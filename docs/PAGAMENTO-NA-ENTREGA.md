# Pagamento na entrega ou na retirada (sem pagamento online)

Decisão do responsável em 20/12/2026: **não haverá pagamento online**. O Documento Mestre v1.0 mandava o contrário (decisão A1); vale a decisão nova. Este arquivo é o desenho da mudança e o controle do que já foi feito.

## O novo fluxo

1. O cliente monta o pedido na vitrine e escolhe **como vai pagar**: dinheiro (com «troco para quanto»), cartão na maquininha (crédito ou débito) ou Pix direto para a loja. Nada é cobrado pelo sistema.
2. O pedido nasce **`pending_confirmation`** («Aguardando a loja confirmar»). Os estados `pending_payment` e `paid` deixam de existir.
3. A loja **confirma** (ligando ou pelo WhatsApp, se quiser) e o pedido vai para a cozinha (`confirmed` em diante, igual a antes). A loja pode recusar (cancelar) antes disso. Pedido não confirmado em `confirm_timeout_min` minutos é cancelado pela rotina (`expire_unconfirmed_orders`).
4. O **recebimento é registrado pela loja** (`register_payment`): forma de pagamento, na hora que o dinheiro entra. Isso alimenta o financeiro e o fechamento de caixa como antes. Pedido entregue sem recebimento registrado aparece como alerta.
5. **Devolução** é manual (`register_refund`): a loja devolve o dinheiro e registra; sai do caixa. Não há processamento por provedor.

## Decisões

- `payments` continua existindo, agora como **registro de recebimento**: nasce `pending` (a receber) com a forma escolhida; vira `approved` quando a loja registra. Sem provedor, sem QR, sem validade, sem tarifa.
- `accept_mode` passa a **`manual` por padrão** (aceite automático mandaria pedido anônimo, sem custo, direto para a cozinha). Continua existindo como opção da loja, com aviso.
- Os limites contra abuso da vitrine (migração 0020) passam a contar pedidos **ainda sem confirmação** por telefone (3) e, por loja e por hora, pedidos de telefones que nunca tiveram pedido confirmado.
- Cupom: reserva ao criar o pedido (como antes) e passa a ser **usado quando a loja confirma** (antes: ao pagar). Cupom de primeira compra: vale para quem nunca teve pedido confirmado.
- Mensagens ao cliente: «recebemos o seu pedido, a loja vai confirmar» no lugar de «pagamento confirmado».
- Sai do sistema: provedor de pagamento (simulado), webhook (`edge/payment-webhook`), tentativas e eventos de pagamento, QR/«copia e cola», caixa «Ambiente de teste», expiração de pagamento, reembolso por provedor.

## Fora desta versão

- Entregador registrar o recebimento no celular: por ora quem registra é a equipe com a permissão `payments.register` (dono, gerente, atendente, financeiro).
- Divisão do pagamento em duas formas, gorjeta, cobrança de taxa de maquininha.

## Andamento (fechado em 20/12/2026)

- [x] Migração `0023_pagamento_na_entrega.sql`: aplica limpa no PGlite dos testes e no do navegador.
- [x] Painel e vitrine no novo fluxo (confirmar pedido, registrar recebimento, devolução manual, troco, cancelar, configurações, dashboard, laboratório, demonstração).
- [x] Edge: webhook removido; a rotina só expira pedido sem confirmação e envia WhatsApp.
- [x] Vitrine de arquivo único (`scripts/demo-store.mjs`): a «loja» confirma sozinha depois de 8 segundos; nada é recebido na demonstração.
- [x] Testes: `test/pagamento-na-entrega.test.mjs` (13 testes novos) e os antigos reescritos ou apagados (webhook, tentativas, pagamento tardio, vencimento de Pix, reembolso por provedor). Suíte completa verde.
- [x] Mutação: 6 regras novas quebradas de propósito (permissão, estado, repetição do recebimento, teto da vitrine, expiração, troco) e todas pegas pelos testes; arquivo restaurado.
- [x] Documentação: README, OPERACAO, AUDITORIA (nota datada), MATRIZ-TESTES.
- [x] Correção achada só na conferência na tela: o atendente não via o pagamento do pedido (política `payments_read` exigia `payments.read`), então o botão «Registrar recebimento» não aparecia para quem mais usa. A política passou a aceitar também `payments.register`.

### O que continua fora desta versão
- Registro de recebimento pelo entregador na própria tela dele.
- Conciliação com maquininha ou banco; a permissão `payments.configure` ficou sem uso (ainda aparece no editor de papéis).
- O tipo de lançamento `provider_fee` continua existindo no livro-razão, mas nada o grava mais.
- Textos de devolução e política de cancelamento precisam de revisão jurídica.
