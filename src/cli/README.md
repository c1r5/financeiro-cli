# cli

Superfície que o agente chama. `run` resolve o arquivo, tira `--json`, trata a ajuda e despacha o comando. O dado é lido e gravado pelo `Storage` do `financeiro-sdk`; o CLI cuida de flags, texto, JSON, ajuda e vocabulário, e os adaptadores `card-view.ts`, `daily-view.ts`, `budget-view.ts` e os comandos de projeção, reserva, patrimônio, fechamento e runway ligam os comandos às funções financeiras do SDK. O detalhe do contrato de cada domínio está neste documento.

## Sumário

- [Saída](#saída)
- [Conta, saldo e lançamento](#conta-saldo-e-lançamento)
- [Categoria](#categoria)
- [Cartão](#cartão)
- [Recorrência](#recorrência)
- [Previsão](#previsão)
- [Projeção, divisão e dívida](#projeção-divisão-e-dívida)
- [Reserva](#reserva)
- [Patrimônio líquido](#patrimônio-líquido)
- [Fechamento mensal](#fechamento-mensal)
- [Runway](#runway)
- [Teto por categoria](#teto-por-categoria)
- [Fundos](#fundos)
- [Configuração](#configuração)
- [Skills e Simples](#skills-e-simples)

## Saída

`output.ts` monta o envelope. `--json=v1` grava `version` junto de `ok` e `data`. `--json` não grava `version`. `--version`, `-V` e `version` respondem a versão do `package.json` sem abrir o SQLite, em texto puro ou em `data.version` no envelope. `vocabulary.ts` recusa tipo, frequência e categoria desconhecidos antes do cast para o SDK. `record.ts` formata as listas novas no modo texto.

Códigos de erro e a regra da chave estão no [README da raiz](../../README.md#chamada).

## Conta, saldo e lançamento

`account open` grava a conta e um lançamento de abertura, renda, com a descrição `Saldo inicial de <nome>`. O texto imprime o id da conta. O JSON é `{"id"}`. `--type` é `checking` ou `savings`. `--category` aqui é `reserve` ou `goal`, e liga a conta a um propósito. `--linked` guarda o id de outra conta.

`account list` não grava. O JSON é `{"accounts":[...]}` com `id`, `type`, `name`, `description`, `openingBalance`, `active`, `linkedAccountId` e `category`.

`balance` lê o saldo de hoje. O JSON é `{"available","savings","total"}`. O texto são as três linhas `available`, `savings` e `total`.

## Categoria

O catálogo vive no `financeiro-sdk`, semeado com as 20 embutidas na primeira abertura de um arquivo. O SDK guarda o slug em inglês e o CLI devolve o nome em português para as embutidas; a personalizada sai com o próprio slug. O nome de uma categoria personalizada é slug `a-z0-9-`, de 2 a 32 caracteres, sem hífen nas pontas; o rótulo é livre até 60 caracteres e o padrão é o próprio slug. A personalizada não tem grupo e a de saída entra na faixa geral. Os nomes reservados (`transferencia`, `cartao-credito`, `poupanca`, `investimento`, `salario`, `divida`, `impostos`, `outros`) não viram categoria personalizada.

- `category list` lê. O JSON é `{"categories":[...]}` com `value`, `label`, `flow`, `group` e `custom`, na ordem das embutidas e depois as personalizadas em ordem alfabética. O texto é o mesmo bloco de antes, sem o campo `custom`.
- `category add --name <slug> [--label <texto>] [--flow expense|income|both]` cria com `expense` por padrão. Nome existente responde `conflict`; nome reservado, inválido ou rótulo inválido responde `invalid_value` e `invalid category` ou `invalid label`. O JSON é o item da lista, com `custom: true`; o texto imprime o slug. Aceita `--idempotency-key`.
- `category rename --name <slug> --to <slug> [--label <texto>]` reescreve as referências em lançamentos, recorrências, previsões e tetos numa transação do SDK. Categoria embutida, destino existente ou nome de categoria padrão respondem `conflict`; slug desconhecido responde `not_found`; slug ou rótulo inválido responde `invalid_value`. Sem `--label`, o rótulo atual é mantido. O JSON é o item novo; o texto imprime o slug novo. Aceita `--idempotency-key`.
- `category remove --name <slug>` apaga a personalizada sem uso. Embutida ou em uso por lançamento, recorrência, previsão ou teto responde `conflict` com a contagem e a sugestão de renomear ou rodar `budget remove`. O JSON é `{"value"}` e o texto não imprime nada. Aceita `--idempotency-key`.

`post`, `recurring add` e `forecast add` aceitam `--create-category`, com `--flow` e `--label` opcionais. Sem a flag, categoria desconhecida continua `invalid category`; com ela, a categoria é criada com o fluxo do lançamento quando não existe. `--flow` precisa conter o fluxo do lançamento; sem interseção, responde `invalid_value` e `invalid flow`.

`post` grava um lançamento. O JSON é `{"id"}`. `--type` é `income`, `expense` ou `transfer`. Transferência pede `--to`. `--category` omitido vira `outros`. Data `YYYY-MM-DD`, valor em centavos. Categoria personalizada precisa ter fluxo compatível com o tipo: despesa em categoria de entrada responde `invalid category: <slug> for expense`.

`list` lê. O JSON é `{"transactions":[...]}` com os campos de `Transaction`: id, data, descrição, tipo, valor, categoria, contas, cartão, referência de fatura, parcela e `createdAt`. `--month` e `--year` filtram juntos. `--type` e `--text` filtram sozinhos. `--since` e `--until` incluem as datas. `--limit` corta a quantidade depois desses filtros. `--compact` deixa `date`, `type`, `amount`, `description` e `category`. `--fields` escolhe uma lista separada por vírgula, entre as chaves do registro. `--compact` junto de `--fields` falha. Sem essas flags, o texto é `id data tipo valor descrição`, e a descrição ocupa o resto da linha. Com elas, o texto junta os valores escolhidos, na ordem das chaves.

`--with-balance` acrescenta `balanceAfter`, inteiro em centavos ou `null`, como última chave de cada transação. A sequência passa a ser a do razão (`created_at, id`) e o prefixo do saldo usa todas as contas, inclusive poupança e inativas, e todos os lançamentos; filtros e `--limit` cortam depois do cálculo. Transferência devolve o saldo da origem após o débito e credita o destino nas linhas seguintes. `card-expense` devolve `null` e não altera saldo; `invoice-payment` debita a conta. `--compact --with-balance` acrescenta `balanceAfter` ao fim das colunas. O texto fica `id data tipo valor balanceAfter descrição`, com o `null` virando vazio. `--fields` aceita `balanceAfter` e continua soberano; `--fields balanceAfter` sem a flag falha com `invalid_value` e `invalid balanceAfter: requires --with-balance`. Sem a flag, ordem, filtros, texto e JSON ficam iguais aos de antes.

`remove <id>` apaga o lançamento com esse id. O JSON é `{"id"}`. O texto não imprime nada. O comando não verifica se o id existia. Não aceita `--idempotency-key`.

## Cartão

O contrato de cada ação é o do `financeiro-sdk` e o adaptador fica em `card-view.ts`. Os comandos:

- `card list` lê. JSON `{"cards":[...]}`. `--with-usage` acrescenta `used`, `available`, `invoice`, `due` e `reference`. `used` e `available` são os de `card summary`. `invoice` e `due` são os de `card invoice` da fatura que vence no mês corrente, e `reference` é essa referência.
- `card open` cria. JSON `{"id"}`.
- `card base` grava o valor base da fatura `YYYY-MM`. JSON `{"id"}` do lançamento.
- `card purchase` grava uma compra. JSON `{"id"}`.
- `card installment` grava as parcelas. JSON `{"parcels":[{"id","amount"}],"impact":{"total","months","dailyCost","days"},"policy"}`. O texto é uma linha `id valor` por parcela mais `impact <total> <meses> <custo-dia>`. A política vem de `settings.installments`: `block` (padrão) falha com `installments_blocked`, `warn` grava e mostra o impacto e `--force` fura o `block`. O `days` do impacto vem dos dias restantes do ciclo do salário; sem data válida, cai em 31.
- `card invoice` lê a fatura. JSON com `reference`, `balance`, `closed`, `due` e, quando houver, `expected`.
- `card pay` grava o pagamento. JSON `{"id","type"}`. `type` é `invoice-payment`.
- `card summary` lê. JSON `{"used","available","reference"}`.

## Recorrência

O estado gravado usa o formato do `financeiro-sdk`: a categoria fica em inglês no banco e o CLI devolve o nome em português, e o status `scheduled` no banco sai como `expected`.

- `recurring add` cria. JSON `{"id"}`.
- `recurring update --id <id>` altera só os campos informados. `--amount` em centavos, `--day` de 1 a 31, `--account` e `--card` precisam existir e estar ativos, `--category` passa pela mesma validação do `add`. Sem nenhum campo falha com `invalid_value` e `nothing to update`; id desconhecido responde `not_found`. `statusByMonth`, `paymentsByMonth` e os lançamentos já pagos ficam intactos; mudar cartão ou conta vale das próximas ocorrências em diante. `--active false` ou `--inactive` desativa sem apagar e `--active true` reativa; a lista continua mostrando a recorrência inativa. O JSON é o mesmo item de `recurring list` sem `paidOnByMonth`, e o texto sai no mesmo bloco.
- `recurring remove --id <id>` apaga uma recorrência sem pagamento. Se algum mês foi pago, falha com `invalid_value` e recomenda `--active false`. O JSON é `{"removed":"<id>"}` e o texto não imprime nada.
- `recurring list` sem `--month` lista as recorrências cadastradas. JSON `{"recurrings":[...]}`. `--with-paid-on` acrescenta `paidOnByMonth` com a data real de cada mês pago; sem a flag, o objeto é o de antes. Pagamentos legados, anteriores ao registro da data real, não entram no mapa e não recebem data derivada; quando só há legado, `paidOnByMonth` sai `{}`.
- `recurring list --month YYYY-MM` lista só o pendente daquele mês. JSON `{"month","pending":[{"id","date","name","amount"}]}`. O texto continua `id data nome valor`.
- `recurring pay` grava o pagamento do mês. `--date YYYY-MM-DD` define a data do lançamento; sem ela, usa a data da ocorrência. `--month` continua sendo o mês da ocorrência e o status. JSON `{"id","date","occurrenceDate","month"}`; o texto imprime só o id do lançamento.
- `recurring revert` desfaz o pagamento do mês. JSON `{"id","month"}`. O texto não imprime nada.

## Previsão

O estado gravado usa o formato do `financeiro-sdk`: a categoria e a conta ficam no objeto da previsão, e o CLI devolve a categoria em português e `excluded` no lugar de `excludedDates`.

- `forecast list` lê. JSON `{"forecasts":[...]}`. `--with-paid-on` acrescenta `paidOnByDay` com a data real de cada dia pago; sem a flag, o objeto é o de antes. Pagamentos legados, anteriores ao registro da data real, não entram no mapa e não recebem data derivada; quando só há legado, `paidOnByDay` sai `{}`.
- `forecast add` cria. JSON `{"id"}`.
- `forecast exclude` tira uma data da série. JSON `{"id"}` da previsão. O texto não imprime nada.
- `forecast pay` paga um dia de uma série `daily`. `--date` é a ocorrência e `--paid-on YYYY-MM-DD` é a data do lançamento; sem `--paid-on`, usa a ocorrência. JSON `{"id","date","occurrenceDate","paidOn"}`; o texto imprime só o id do lançamento.
- `forecast edit --date YYYY-MM-DD --amount <cents>` altera o valor de um dia de série `daily`.
- `forecast edit --amount <cents> --all` altera o valor da série inteira.
- Os dois edits devolvem `{"id"}` e não imprimem texto. `--date` junto de `--all` falha.

## Projeção, divisão e dívida

`projection show` não grava. Pede `--days <n>`, `--until YYYY-MM-DD`, ou os dois. Com os dois, a janela termina no que chegar antes. Lê saldo, lançamentos, recorrências, cartões, previsões e a margem. O JSON é `{"days":[{"date","balance","events"}],"dailyLimit"}`. No texto, cada dia é `data saldo eventos`, com `-` quando não há evento, e a última linha é `daily-limit N`. `--changes-only` tira o dia sem evento. O `dailyLimit` continua o da janela calculada. `--runway` acrescenta o bloco de runway descrito adiante e uma linha de resumo no texto.

`overview --month YYYY-MM` não grava. O JSON não tem ids. As chaves são `month`, `asOf`, `currency`, `available`, `accounts`, `cards`, `recurringPending`, `split` e `alerts`. `--with-debt-plan` acrescenta `debtPlan` com `months`, `payoffMonth`, `totalInterest` e `interestSaved` para o plano avalanche com orçamento mínimo. `--with-reserve` acrescenta `reserve` com `reserveBalance`, `essentialMonthly`, `coverageBps`, `targetAmount`, `gap`, aporte planejado e avisos. Sem as flags, o shape permanece igual. `available` é o de `balance`. Cada conta ativa tem `name`, `type`, `balance` e `category`. Cada cartão ativo tem `name`, `limit`, `used`, `available`, `invoice`, `due` e `closes`; `invoice` e `due` são da fatura que vence no mês pedido, não da fatura aberta. `recurringPending` traz `name`, `amount`, `dueDay` e `category` do que o mês ainda não pagou. `split` copia `general`, `debts`, `reserve` e `margin` de `settings`. A moeda é a de `settings`. Os alertas são `card_usage` acima de 80% do limite, `invoice_due` quando a fatura vence hoje ou nos próximos 3 dias, e `projected_negative` quando algum dia dos próximos 30 fica abaixo de zero. `--with-budgets` acrescenta `budgets` com o mesmo array de `categories` do `budget show`, mais `budgetsBasis`, e imprime o bloco no texto depois da linha `split` e antes dos alertas, com a linha `budgets-basis <cash|cash+card>`. `--basis cash|cash+card` escolhe a base só do bloco, com default `cash`; os totais do `overview` continuam em caixa. `--basis` sem `--with-budgets` falha com `invalid_value`. `--with-networth`, `--with-close` e `--with-runway` acrescentam os blocos descritos nas seções seguintes; sem flags de extensão, JSON e texto ficam iguais aos de antes.

`division show --month <n> --year <n>` não grava. `--month` vai de 1 a 12. O JSON é `{"general","debts","reserve","income","saved"}`. `--coverage` acrescenta `coverageBps` e `reserveGap`, calculados com a meta e o custo essencial padrão; sem a flag, o JSON e o texto ficam iguais.

`division daily` não grava. Mede a faixa geral com o ciclo aberto pela data do salário, não pelo dia 1. A abertura vem de uma transação `income` de categoria `salario` no mês de referência; sem ela, da ocorrência da recorrência ou previsão de entrada dessa categoria. `--salary-date YYYY-MM-DD` sobrepõe a abertura quando o salário foi pago antes de ser lançado. O ciclo termina na véspera do próximo salário; sem salário no mês seguinte, termina no fim do mês. Sem flags, usa o mês de hoje, `asOf` hoje, o valor do salário que abre o ciclo e o teto de `division show`. `--month YYYY-MM` escolhe o mês do salário de abertura e `--date YYYY-MM-DD` o dia de corte; um `--date` explícito fora do `--month` falha. `--income <cents>` substitui a renda e `--general <percent>` o percentual da faixa. `--until YYYY-MM-DD` e `--days <n>` substituem o fim do ciclo e são mutuamente exclusivos. `--sources` padrão é `recurrings,transactions`; `forecasts` é opt-in. A faixa conta gasto, não saída de caixa: despesa `expense` em conta e compra no cartão entram no dia da compra, pela competência do mês civil do salário que abre o ciclo, inclusive antes do salário. `--basis cash` volta à visão só de caixa e `cash+card` é o padrão. Pagamento de fatura, transferência e valor base da fatura ficam fora; a fatura já entra no 20%. O JSON traz `basis`, `spentCash` e `spentCard`. `--categories` restringe a faixa, aceita categoria personalizada de saída e recusa categoria de dívida, `poupanca`, `investimento`, `transferencia` e `cartao-credito`.

O limite líquido desconta o que passar dos baldes de dívida e de reserva de `settings`. As dívidas do ciclo usam `debtsInCycle` do SDK, que combina o uso de cada mês que o ciclo toca com os `invoice-payment` com data no ciclo; a fatura entra pelo saldo restante e o pagamento pelo valor pago, então pagar a fatura não derruba o total, só muda a composição. Os aportes usam `reserveInCycle`, com as transferências para conta `savings` de categoria `reserve` no ciclo; resgate e entrada direta não contam. `debts` é `{total, ceiling, excess}` e `reserve` é `{contributed, ceiling, excess}`. `netRemaining` é `max(0, remaining - excesso de dívida - excesso de reserva)` e `dailyLimitNet` é o piso de `netRemaining / daysRemaining`. `remaining` e `dailyLimit` continuam iguais e sem desconto.

O JSON é `{"month","asOf","currency","cycle":{"start","end","daysRemaining","includesToday"},"income":{"amount","source"},"general":{"percent","ceiling"},"committed","spent","remaining","dailyLimit","debts","reserve","netRemaining","dailyLimitNet","warnings"}`. `income.source` é `override`, `planned` ou `actual`. Os avisos são `no_income`, `negative_remaining`, `cycle_not_started`, `cycle_ended`, `missing_payment`, `no_next_income`, `debt_excess`, `reserve_excess` e `net_negative`.

`--net` acrescenta quatro linhas ao texto, entre `daily-limit` e os avisos: `debts <total> <teto> <excesso>`, `reserve <aporte> <teto> <excesso>`, `net-remaining <valor>` e `daily-limit-net <valor>`. Sem `--net`, o texto é o de antes e os avisos novos ficam só no JSON. `--items` acrescenta `commitments`, `expenses` e `debtLines`, com `date`, `kind`, `amount`, `description` e `id` nas linhas de dívida, e a soma delas é `debts.total`. `--items` e `--net` são independentes. Os campos do JSON sempre aparecem, e sem `--items` o texto traz só o resumo, abaixo de ~1 KB.

`--budgets` acrescenta `budgets` ao JSON, com o array de `categories` do `budget show` no mesmo ciclo, mais `budgetsBasis`, e imprime no texto `budgets <gasto> <teto> <status>`, `budgets-basis <cash|cash+card>` e uma linha `budget <categoria> <gasto> <teto> <percentual|-> <status>` por categoria, em ordem alfabética, entre `daily-limit`/`daily-limit-net` e os avisos. `--basis cash|cash+card` escolhe a base só do bloco de tetos, com default `cash`; a faixa, `spent`, `committed`, `remaining`, `dailyLimit` e `dailyLimitNet` continuam em caixa. `--basis` sem `--budgets` e valor fora das duas opções falham com `invalid_value`. `cash+card` usa a janela do cartão do `budget show`. Sem `--budgets`, texto e JSON são os de antes.

`debt list --month <n> --year <n>` não grava. O JSON é `{"debts":[{"kind","date","amount","description","reference"}]}`. `kind` é `payable` ou `paid`. Use `--json`: no texto, descrição e referência ficam na mesma linha separadas por espaço. `--plan` acrescenta `plan: { months, payoffMonth, totalInterest, interestSaved }` usando as dívidas ativas e o orçamento mínimo. Sem a flag, o shape não muda.

`debt plan add --name <name> --balance <cents> --monthly-rate-bps <int> --minimum <cents> [--due-day <n>] [--recurring <id>]` cria um registro de simulação. Saldo e taxa são não negativos; mínimo precisa ser positivo. `--due-day` é informativo. `--recurring` valida um id existente e avisa `recurring_mismatch` se o valor esperado for diferente do mínimo. O JSON inclui o novo id e a lista atualizada `debtPlans`; aceita `--idempotency-key`.

`debt plan list [--all]` mostra planos ativos; `--all` inclui arquivados. `debt plan update --id <id>` altera os campos informados entre saldo, taxa, mínimo, vencimento e `active`; sem alteração falha. `debt plan remove --id <id>` arquiva e preserva o registro. Add, update e remove aceitam `--idempotency-key`.

`debt plan run --strategy avalanche|snowball [--monthly-budget <cents> | --extra <cents>] [--date YYYY-MM-DD] [--compare] [--items]` simula sem gravar no ledger. Sem orçamento explícito, o plano usa os mínimos ativos mais `--extra` (padrão zero); o extra permanece fixo mensalmente e é realocado após quitação. `--monthly-budget` representa o orçamento total e precisa cobrir a soma dos mínimos. O JSON devolve ordem, juros, mês de quitação por dívida, baseline, economia e avisos. `--compare` acrescenta a outra estratégia; `--items` acrescenta `schedule`, um item por mês. `not_repayable` avisa quando alguma dívida não fecha no horizonte de 600 meses. No texto, `order`, `comparison` e `schedule` listam esses detalhes. Os pagamentos reais continuam sendo lançados pelos comandos de pagamento existentes.

`debt cost --month <n> --year <n> --horizons <lista>` não grava. A lista é de inteiros positivos separados por vírgula, como `1,3,12`. O JSON é `{"horizons":[{"months","cost","bucket","surplus"}]}`.

## Reserva

`reserve show [--months <n>] [--date YYYY-MM-DD] [--essentials <list>] [--accounts <list>] [--basis cash+card|cash] [--monthly <cents>] [--target-months <n>] [--items]` lê o saldo das contas de reserva na data de corte e o custo essencial médio dos últimos ciclos salariais fechados. A janela padrão são três ciclos. Sem ciclo salarial fechado, usa os compromissos do ciclo atual e informa `no_history`; sem base, informa `no_basis`. `--monthly` e `--target-months` substituem o aporte planejado e a meta só nessa consulta. A saída inclui `coverageBps`, `targetAmount`, `gap`, contribuição mensal, prazo, data-alvo, aporte requerido, status e avisos. `--items` inclui médias por categoria e os ciclos usados.

`--essentials` substitui as oito categorias padrão da RFC-012. `--accounts` soma contas ativas adicionais ao saldo da reserva. `--basis cash+card` conta compras no cartão pela data da compra; `cash` usa apenas despesas em conta. Leituras não alteram o SQLite.

`reserve target set --months <n> [--by YYYY-MM-DD] [--monthly <cents>]` configura meta, data-alvo e contribuição mensal. A meta aceita de 1 a 24 meses; data-alvo informada precisa ser futura e contribuição positiva. `reserve target show` lê a configuração, e sem configuração usa 6 meses e contribuição zero. `reserve target remove` apaga a meta. Escritas aceitam `--idempotency-key`.

`overview --with-reserve` acrescenta o mesmo resumo ao overview. `division show --coverage` acrescenta `coverageBps` e `reserveGap`. As duas flags são opt-in.

## Patrimônio líquido

`networth show [--month YYYY-MM] [--date YYYY-MM-DD] [--history <n>] [--items] [--exclude-cards <list>] [--exclude-debts]` lê o patrimônio líquido. Sem `--month`, calcula ao vivo na data de corte e não grava. Ativos são saldos das contas ativas mais os ativos manuais ativos; passivos são as faturas fechadas em aberto dos cartões ativos mais as dívidas ativas do plano. `--exclude-cards` recebe ids de cartão separados por vírgula e remove essas faturas do passivo; `--exclude-debts` remove as dívidas do plano. Contas com saldo negativo entram no ativo com sinal preservado.

O JSON traz `asOf`, `month`, `currency`, `assets` (`ledger`, `manual`, `total`), `liabilities` (`cards`, `debts`, `total`), `net`, `change` (`amount`, `bps`, `previousMonth`), `history` (`month`, `net`) e `warnings`. `change` compara com a fotografia anterior ao mês; sem anterior, `amount`, `bps` e `previousMonth` ficam nulos e o aviso é `no_previous_snapshot`. Um ativo manual com o mesmo nome de uma conta avisa `possible_double_count`. Com `--month`, a leitura vem do `breakdown` gravado, sem recalcular, e mês sem fotografia responde `not_found` com a sugestão de rodar `networth snapshot`. `--history <n>` devolve as últimas `n` fotografias em ordem cronológica; sem a flag, vêm a fotografia do mês e a anterior. `--items` acrescenta `composition`, com `source`, `id` quando houver, `name`, `kind` do ativo e `amount`.

`networth snapshot [--month YYYY-MM] [--date YYYY-MM-DD] [--force]` grava a fotografia do mês. Sem `--month`, usa o mês da data de corte. Mês futuro falha com `invalid_value`; mês passado sem `--date` usa o último dia do mês. Se já existir fotografia, a resposta devolve a existente com aviso `snapshot_exists`; `--force` regrava com os números atuais. Fotografia do mês corrente avisa `month_open`. O JSON inclui `snapshot: { month, createdAt, forced }`.

`networth asset add --name <nome> --kind cash|investment|property|vehicle|other --value <cents> [--acquired-on YYYY-MM-DD] [--note <texto>]` cria um ativo manual com valor não negativo. `networth asset list [--all]` mostra ativos ativos, e `--all` inclui os desativados. `networth asset update --id <id>` altera nome, tipo, valor ou `active`; sem campo falha com `invalid_value`. `networth asset remove --id <id>` desativa o ativo e preserva o registro. `snapshot` e as escritas de ativo aceitam `--idempotency-key`. `show` e `asset list` não gravam.

`overview --month YYYY-MM --with-networth` acrescenta `networth` com `asOf`, `month`, `currency`, `assets`, `liabilities`, `net`, `change` e `warnings`. Com fotografia no mês, lê a fotografia; sem ela, usa a leitura ao vivo e avisa `no_snapshot`. Sem a flag, o JSON e o texto do overview ficam iguais.

## Fechamento mensal

`close run --month YYYY-MM [--cycle month|salary] [--basis cash|card|all] [--date YYYY-MM-DD] [--note <texto>] [--force] [--items]` grava uma fotografia do mês. O ciclo padrão é o mês civil; `--cycle salary` usa o ciclo de salário que abre no mês. A base padrão é `cash`: só despesas de conta no realizado. `card` conta só compras no cartão pela data da compra e `all` soma as duas. `invoice-payment`, `transfer` e `income` nunca entram. Mês futuro falha com `invalid_value`; no mês corrente o fechamento sai `provisional` com aviso `month_open`. Mês passado sem `--date` usa a data de hoje como corte.

O planejado vem do teto quando a categoria tem orçamento e a base não é `card`, com `plannedSource: budget`. Sem teto, soma as ocorrências esperadas de recorrências e previsões na janela, com `plannedSource: recurring`, `forecast` ou `mixed`. Sem plano, `plannedSource: none` e planejado zero. Compromisso em aberto no corte entra no planejado, gera `open_commitments` e aparece em `commitments` com `--items`. `variance` é `planned - actual`; `varianceBps` fica nulo quando `planned` é zero. O status da categoria é `on` dentro de 5% ou 100 centavos, `under` quando planejado supera o realizado e `over` no contrário. Os subtotais de caixa e cartão saem sempre completos, qualquer que seja a base.

O JSON traz `month`, `basis`, `cycle`, `status`, `closedAt`, `planned`, `actual`, `variance`, `varianceBps`, `categories`, `subtotals`, `note`, `openCommitments` e `warnings`. `--items` acrescenta `transactions` e `commitments`, com categoria traduzida para o português. O fechamento gravado guarda os itens, e `close show --month YYYY-MM [--items]` lê a fotografia sem recalcular; mês sem fechamento responde `not_found`. `close list [--limit <n>]` devolve `closes` do mais recente para o mais antigo, com `month`, `basis`, `planned`, `actual`, `variance` e `closedAt`; o limite padrão é 12 e o máximo, 120. `close reopen --month YYYY-MM [--idempotency-key <key>]` apaga a linha do mês, devolve `{ month, reopened: true }` e não toca no razão; sem fechamento, responde `not_found`.

Rodar de novo sem `--force` devolve o gravado com aviso `close_exists`, sem recalcular. `--cycle` ou `--basis` diferente do gravado exige `--force` e, sem ele, falha com `invalid_value`. `--force` recalcula a fotografia com os números atuais e preserva a nota anterior quando `--note` falta. `close run` e `close reopen` aceitam `--idempotency-key`. `close show` e `close list` não gravam.

`overview --month YYYY-MM --with-close` acrescenta `close` com o resumo do fechamento do mês ou `null` e o aviso `no_close` em `warnings`. Sem a flag, o JSON e o texto do overview ficam iguais.

## Runway

`runway show [--months <n> | --days <n>] [--date YYYY-MM-DD] [--essentials <lista>] [--basis cash+card|cash] [--items]` não grava. O horizonte padrão é de 6 meses, tratados como 180 dias; `--days` aceita de 1 a 730 e substitui `--months`, que aceita de 1 a 24. Usar os dois falha com `invalid_value`. `--date` é o corte `asOf` e o primeiro dia da projeção. O motor é o mesmo de `projection show`: saldo disponível das contas correntes ativas, lançamentos futuros, recorrências ativas, previsões e faturas. A reserva não entra no caixa disponível.

`--basis` escolhe a base só do custo fixo essencial: `cash+card` é o padrão e conta a compra no cartão pela competência do ciclo; `cash` deixa o cartão de fora. A projeção de saldo não muda com a base. `--essentials` recebe uma lista separada por vírgula, em português ou pelo slug do catálogo; sem a flag, o recorte é `moradia, contas, mercado, alimentacao, transporte, saude, farmacia, educacao`. Categoria desconhecida ou sem fluxo de saída falha com `invalid category`.

O custo fixo mensal é a média do gasto essencial dos três últimos ciclos fechados de salário, arredondada para centavos. Sem ciclo fechado, o valor vem dos compromissos essenciais planejados do ciclo corrente e o aviso `no_history` aparece. Sem custo fixo, `dailyFixed` é zero, `cashDays` é `null` e o aviso é `no_fixed_costs`. `dailyFixed` é `ceil(fixedMonthly / 30)`. `cashDays` é `max(0, floor(available / dailyFixed))`, ou `null` sem custo fixo.

O JSON traz `asOf`, `currency`, `horizonDays`, `available`, `lowest`, `status`, `safetyMargin`, `gap`, `dailyReduction`, `fixedMonthly`, `dailyFixed`, `cashDays`, `runwayDays` e `warnings`. `lowest` traz `date`, `balance` e `daysFromAsOf`, que conta o dia do corte como 1; empate fica com o primeiro dia. `status` é `safe` quando o menor saldo alcança a margem, `tight` quando fica entre zero e a margem e `shortfall` quando fica negativo. `gap` é `max(0, safetyMargin - lowest.balance)` e `dailyReduction` é `ceil(gap / lowest.daysFromAsOf)` quando há gap. `runwayDays` é o primeiro dia com saldo negativo, contando o corte como 1, ou `null` se o saldo nunca fica negativo no horizonte; com caixa disponível negativo, `runwayDays` é zero e o aviso é `negative_available`. O aviso `lowest_at_horizon` aparece quando o menor saldo cai no último dia do horizonte. `--items` acrescenta `belowMargin` com os dias em que o saldo fica abaixo da margem e `fixedCostCycles` com `start`, `end` e `spent` dos ciclos fechados usados.

`overview --month YYYY-MM --with-runway` acrescenta `runway` com o mesmo bloco, usando a data de hoje e os padrões do comando. `projection show --runway` acrescenta `runway` ao JSON existente e uma linha de resumo no texto. Sem as flags, o JSON e o texto dos dois comandos ficam iguais.

## Teto por categoria

`budget set --category <nome> --amount <cents>` grava ou substitui o teto. A categoria precisa estar em `category list`, ter fluxo de saída e ficar fora de dívida, `impostos`, `poupanca`, `investimento`, `transferencia` e `cartao-credito`; a personalizada de saída é aceita pela mesma regra. Fora disso responde `invalid category`. `--amount 0` grava teto zero explícito e valor negativo ou decimal responde `invalid amount`. O JSON é `{category, amount, updatedAt}`, e o texto imprime a categoria. `budget set` aceita `--idempotency-key`.

`budget list` não grava. O JSON é `{budgets:[{category, amount, updatedAt}]}`, ordenado por categoria, e o texto é um bloco de três linhas por registro.

`budget remove --category <nome>` apaga o teto. O JSON é `{category}` e o texto não imprime nada. Categoria sem teto responde `not_found`. O comando não aceita `--idempotency-key`.

`budget rollover set --category <nome> [--mode none|surplus|full] [--cap <cents>] [--reserve-account <id>] [--start YYYY-MM]` grava o modo por categoria. O padrão de `--mode` é `none`, `--cap` usa o teto base quando omitido, `--start` usa o mês atual e `--reserve-account` precisa apontar para uma conta ativa de categoria `reserve`. Sem teto cadastrado, responde `invalid_value` com `no_base_budget`. `set` e `remove` aceitam `--idempotency-key`.

`budget rollover list` lê os envelopes em ordem de categoria, incluindo configurações órfãs marcadas com `orphan: true`. `budget rollover remove --category <nome>` apaga a configuração sem afetar o teto. Categoria sem configuração responde `not_found`.

`budget show --with-rollover` acrescenta `base`, `carryIn`, `carryOut` e `rollover: {mode, cap, startMonth}` a cada categoria. Categorias sem configuração têm carry zero. O teto efetivo é `base + carryIn`; o percentual e o status usam esse teto. Os avisos podem incluir `carry_capped`, `carry_floored`, `orphan_rollover` e `rollover_window_truncated`. O cálculo usa os ciclos do salário e o razão, sem gravar histórico. Sem a flag, JSON e texto mantêm o formato atual.

`budget sweep --category <nome> --from <id> --date YYYY-MM-DD [--month YYYY-MM] [--reserve-account <id>]` transfere a sobra positiva de um ciclo encerrado para a conta reserva do envelope. A data informada é a data do lançamento e o corte usado para validar o encerramento. `--month` seleciona o ciclo; sem ele, o comando usa o ciclo encerrado mais recente. Ciclo aberto responde `invalid_value`; ausência de sobra ou sobra já transferida responde `not_found`. A transação e o registro da varredura são gravados na mesma transação do storage, e o comando exige `--idempotency-key`. Se o ciclo seguinte já começou, a resposta inclui `current_cycle_adjusted`.

`division weekly` não grava. Usa o mesmo ciclo e devolve `weekStart`, `weekEnd`, `days`, `cap`, `spent`, `committed`, `remaining`, `status`, `average`, `threshold`, `overage`, `nextWeekDeduction`, `nextWeekCap` e `dailyLimitNet`. `--week-start mon|cycle` escolhe o começo da semana (padrão `mon`); `--threshold <cents>` é o teto da média por dia, padrão `7000`. Quando a semana passa do teto, `overage` e `nextWeekDeduction` trazem o valor que a semana seguinte desconta e `nextWeekCap` já vem reduzido.

`division sweep` não grava sem `--post`. Projeta o ciclo até a data de fechamento e devolve `surplus`, `debtsExcess` e `reserveExcess`, com `posted` nulo. Com `--post --account <id> --to <id>` lança uma transferência de `surplus` (ou de `--amount <cents>`) para a conta de antecipação, aceita `--idempotency-key` e devolve `posted` com `id` e `amount`.

`budget show` não grava. Resolve o ciclo como `division daily`, com `--month`, `--date`, `--until`/`--days` e `--salary-date`. `--basis cash` é o padrão e só conta despesa em conta; `cash+card` soma a compra no cartão pela competência do mês civil do salário que abre o ciclo, do dia 1º desse mês até `cycle.end`, e nunca o pagamento da fatura. Dois ciclos no mesmo mês dividem a janela do cartão sem repetir a mesma compra. O JSON é `{month, asOf, currency, cycle:{start, end, daysRemaining}, basis, ceiling, spent, committed, remaining, percent, status, categories, unbudgeted, warnings}`. Cada categoria traz `category`, `ceiling`, `spent`, `committed`, `remaining`, `percent` e `status`. `percent` é inteiro arredondado do gasto sobre o teto, sem contar o comprometido, e é `null` com teto zero. `status` é `over` com restante negativo, `near` a partir de 90% do teto e `ok` no resto; o total herda o pior status das categorias. `remaining` negativo é preservado. `unbudgeted` lista `{category, spent}` da categoria com gasto no ciclo e sem teto. Os avisos são `no_budget`, `cycle_not_started`, `over_ceiling`, `near_ceiling` e `budgets_exceed_band`, este último quando a soma dos tetos passa do teto geral do ciclo. `--items` acrescenta `items` em cada categoria, com `date`, `kind` (`spent` ou `committed`), `amount`, `source` e `id`, e no texto uma linha por item logo abaixo da categoria.

## Fundos

`fund add --name <nome> --amount <centavos> --due YYYY-MM-DD --category <categoria>` cria uma provisão virtual. `--start` usa hoje por padrão e `--account` define a conta padrão para gastos. A categoria precisa ter fluxo de saída; `divida` e `impostos` são aceitas. O nome é único entre fundos ativos e inativos. Aporte não transfere dinheiro nem altera o razão.

`fund list` mostra fundos ativos; `--all` inclui inativos. `fund show` aceita `--date` para o corte, `--month` para filtrar movimentos com `--items`, e não grava. O JSON inclui `funded`, `spent`, `balance`, `remaining`, `monthsLeft`, `monthlyNeeded`, `progressBps`, `status` e avisos. `moves` aparece apenas com `--items`, do mais recente para o mais antigo.

`fund update --id <id>` altera nome, alvo, vencimento, categoria, conta padrão ou atividade. `fund remove --id <id>` arquiva o fundo e preserva os movimentos. `fund accrue` registra aporte virtual, sem criar transação. `fund spend` lança uma despesa real e um movimento ligado pelo `transactionId`, na mesma transação; aceita gasto acima do saldo e devolve `overspent` com `fund_overspent`. `fund add`, `update`, `accrue`, `spend` e `remove` aceitam `--idempotency-key`. Um fundo com recorrência de mesmo nome e categoria avisa `possible_duplicate`.

`overview --with-funds` acrescenta o resumo dos fundos ativos (`funds`, `targetTotal`, `balanceTotal`, `monthlyNeededTotal`) depois do bloco de orçamento. Sem a flag, o JSON e o texto permanecem iguais.

## Configuração

`settings show` e `settings set` usam o objeto de configuração do `financeiro-sdk`: moeda, divisão, margem e política de parcelamento. `settings` é gravado e validado pelo SDK; `validateFlatSettings` traduz a falha de soma da divisão para `divisao_invalida`. O JSON dos dois é `{"currency","general","debts","reserve","margin","installments"}`. `settings set` não aceita `--idempotency-key`.

## Skills e Simples

`skill list`, `skill show`, `skill install` e `skill path` não abrem o SQLite. As skills vêm embarcadas em `src/skills/bundle.generated.ts`, gerado por `bun run skills:build` a partir de `skills/<slug>/SKILL.md`. `skill list` devolve `target`, `version` e `skills` com `slug`, `name`, `description`, `bytes`, `installed` e `path`. `skill install` sem nome instala todas, `--to` troca o destino (padrão `~/.claude/skills`), `--dry-run` não toca no disco e `--force` sobrescreve; sem ele, arquivo existente falha com `already_installed`.

`simples` não abre o SQLite. Recebe `--month`, `--revenue-month`, `--rbt12`, `--payroll12`, `--prolabore`, `--fees`, `--license`, `--other-costs`, `--activity-start` e `--annex auto|iii|v`, em centavos. Devolve anexo, `factorR`, `bracket`, `effective`, `das`, `inss`, `netProlabore`, `residualProfit`, `available`, `minimumProlabore`, `comparison`, `warnings` e `tableYear`.
