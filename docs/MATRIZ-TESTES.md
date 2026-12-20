# Matriz dos 20 testes obrigatórios (Documento Mestre, seção 14)

Cada linha aponta o teste automatizado que cobre o caso. A suíte `test/fase9.test.mjs` confere que cada trecho de título abaixo
ainda existe no arquivo indicado: se alguém renomear ou apagar um teste, a matriz deixa de bater e o `npm test` falha.

Todos rodam contra o banco real (Postgres 17 em memória) com as migrações aplicadas, então verificam as regras do servidor.
**A parte de interface (o «tanto a interface quanto as regras» do documento) está feita, mas conferida só à mão**: o painel do restaurante e a vitrine do cliente existem em modo de demonstração (`panel/`, a vitrine em `panel/js/loja/`), ligados ao mesmo banco, e foram usados no navegador (computador e celular). A vitrine faz o caminho inteiro (cardápio, opções obrigatórias, sacola, cupom, taxa por bairro, pedido, pagamento simulado, acompanhamento e cancelamento). Os casos 3 a 8, 14, 17, 18, 19 e 20 continuam provados automaticamente nas regras do servidor; `loja.test.mjs` repete o caminho do cliente com as mesmas chamadas que a tela faz (cotação, pedido, pagamento, etapas, cancelamento). O que **não** existe é teste automatizado de tela: ninguém clica no botão por script.

| # | Caso | Arquivo | Trecho do título do teste |
|---|---|---|---|
| 1 | Dois restaurantes cadastrados | fase1.test.mjs | criar restaurante gera matriz |
| 2 | Acesso cruzado entre restaurantes | fase1.test.mjs | ISOLAMENTO: a Ana não enxerga |
| 3 | Produto indisponível no carrinho | fase3.test.mjs | produto indisponível (teste 3) |
| 4 | Alteração de preço com carrinho aberto | fase3.test.mjs | preço alterado com carrinho aberto (teste 4) |
| 5 | Pagamento registrado pela loja (antes: aprovado pelo provedor) | pagamento-na-entrega.test.mjs | registrar o recebimento: só depois de confirmar |
| 6 | Forma de pagamento recusada ou troco inválido (antes: pagamento recusado) | pagamento-na-entrega.test.mjs | troco: só para dinheiro |
| 7 | Pedido aguardando a loja confirmar (antes: pagamento pendente) | pagamento-na-entrega.test.mjs | o pedido nasce aguardando a loja confirmar |
| 8 | Registrar o mesmo recebimento duas vezes (antes: webhook duplicado) | pagamento-na-entrega.test.mjs | uma vez só, e lança a venda no financeiro |
| 9 | Quem não pode não confirma nem registra (antes: webhook inválido) | pagamento-na-entrega.test.mjs | só a equipe confirma |
| 10 | Pedido cancelado com pagamento recebido | pagamento-na-entrega.test.mjs | cancelar: antes de confirmar não há nada a devolver |
| 11 | Devolução | pagamento-na-entrega.test.mjs | devolução manual: só de pagamento recebido |
| 12 | Pedido para retirada | fase4.test.mjs | retirada (teste 12) |
| 13 | Pedido presencial | fase4.test.mjs | presencial (teste 13) |
| 14 | Pedido de delivery | fase3.test.mjs | T1 delivery: taxa vem da região |
| 15 | Entregador inativo | fase5.test.mjs | I5: entregador inativo ou arquivado |
| 16 | Pedido sem entregador | fase5.test.mjs | sem entregador não está em andamento |
| 17 | Restaurante fechado | fase3.test.mjs | loja fechada (teste 17) |
| 18 | Produto com opções obrigatórias | fase3.test.mjs | opções (teste 18) |
| 19 | Cupom inválido | fase8.test.mjs | cupom inválido (teste 19) |
| 20 | Falha de conexão durante o checkout | fase3.test.mjs | idempotente por checkout_token (teste 20) |

## O que estes testes não provam

- **Concorrência real.** O banco de teste (PGlite) tem uma só conexão. Travas (`FOR UPDATE`, `FOR SHARE`, `SKIP LOCKED`), índices únicos e
  chaves de idempotência estão no código e a lógica é testada em sequência, mas corridas de verdade (dois webhooks iguais no mesmo
  instante, dois fechamentos de caixa, o último uso de um cupom) só se provam num Postgres comum sob carga. Caso 1 («simultaneamente») e
  caso 8 («webhook duplicado») entram nisso.
- **Provedor de pagamento real.** Só existe o adaptador `mock`. A assinatura real, o formato dos eventos e o reembolso do provedor
  escolhido (decisão A1) precisam ser testados no ambiente de testes (sandbox) dele.
- **Interface.** Nem o painel nem a vitrine têm teste automatizado de tela. `painel.test.mjs` e `loja.test.mjs` cobrem dados, regras do carrinho, mensagens de erro e fluxos; o desenho e o toque foram conferidos à mão. A vitrine não foi vista em outros navegadores, com leitor de tela nem com um provedor de pagamento de verdade (a caixa «Ambiente de teste» do acompanhamento faz o papel do provedor).
