---
name: financeiro
description: >
  Opera o razão local com o binário financeiro. Use quando a pessoa pedir saldo,
  lançamento, conta, cartão, recorrência, previsão, projeção, divisão, dívida,
  reserva, patrimônio, fechamento, runway, importação, exportação ou fundos
  provisionais.
---

# financeiro

O binário é `financeiro` e fica no `PATH`. A instalação e a ordem de leitura estão em `README.md`. Os comandos e os contratos de cada área estão em `src/cli/README.md`. Defina `FINANCEIRO_FILE` com o caminho do SQLite. Cada chamada leva `--json` e `--file`, ou herda `FINANCEIRO_FILE`. Sem os dois, o CLI grava `./financeiro.sqlite` no diretório em que o processo abriu.

Valor é centavo inteiro. R$ 10,50 entra como `1050`. A categoria vem de `financeiro category list --json`. Um nome que não está nessa lista falha na escrita, a menos que o comando leve `--create-category`; `category add`, `rename` e `remove` gerenciam as personalizadas.

O relatório do mês é uma chamada:

```text
financeiro overview --month YYYY-MM --json
```

A resposta traz saldo disponível, contas ativas com saldo, cartões ativos com uso e a fatura que vence no mês, recorrências ainda não pagas no mês, a divisão gravada em `settings` e os alertas. Não traz ids. A moeda é a de `settings`. Os alertas desta versão são cartão acima de 80% do limite, fatura que vence hoje ou nos próximos 3 dias, e saldo projetado negativo em 30 dias. `--with-funds` acrescenta o resumo das provisões ativas, `--with-debt-plan` o plano avalanche com orçamento mínimo, `--with-reserve` saldo de reserva, custo essencial, cobertura e meta, `--with-budgets` tetos e consumo por categoria, `--with-networth` patrimônio líquido, `--with-close` o fechamento do mês e `--with-runway` o runway na data de hoje.

`--json=v1` devolve o mesmo `data` com `version: "v1"`. `--json` continua sem `version`.

Antes de criar ou alterar um registro, busque o id com `account list`, `card list`, `forecast list` ou `recurring list`. `card list --with-usage` já traz uso, a fatura que vence no mês corrente, vencimento e referência, e evita um `card summary` e um `card invoice` por cartão. `recurring list --month YYYY-MM` mostra só o pendente daquele mês. `recurring list --with-paid-on` e `forecast list --with-paid-on` expõem a data real dos pagamentos registrados pelo CLI; pagamentos legados, anteriores a esse registro, ficam fora do mapa (`paidOnByMonth`/`paidOnByDay` sai `{}` quando só há legado), sem derivar data retroativa.

Quando precisar de lançamento, use `list --compact` ou `list --fields date,type,amount,description,category`. `--since`, `--until` e `--limit` recortam. Sem essas flags, `list` devolve o registro inteiro.

`projection show --changes-only` deixa só o dia que tem evento. `--until YYYY-MM-DD` para no dia pedido. `--days` continua valendo e `--runway` acrescenta o bloco de runway.

`division daily` abre o ciclo na data do salário (`income` de categoria `salario`, real ou prevista) e fecha na véspera do próximo. A faixa conta gasto, não saída de caixa: despesa paga em conta e compra no cartão entram no dia da compra, pela competência do mês do salário que abre o ciclo, mesmo antes do salário e mesmo que a fatura já tenha sido paga. Pagamento de fatura, transferência e valor base da fatura ficam fora. O JSON traz `basis`, `spentCash` e `spentCard`; `--basis cash` volta à visão só de caixa e `--basis cash+card` é o padrão. `--salary-date YYYY-MM-DD` informa a data quando o salário foi pago antes de ser lançado. `--net` acrescenta `debts`, `reserve`, `netRemaining` e `dailyLimitNet`, que descontam dívida e aporte acima dos baldes de `settings`; sem a flag, o texto continua com `daily-limit` e o JSON sempre traz os campos líquidos. `--items` lista as linhas de dívida em `debtLines`, incluindo a fatura em aberto e os `invoice-payment` do ciclo; pagar a fatura não derruba `debts.total`, só muda a composição. `division weekly` confere a semana: `spent`, `average`, `threshold` (padrão 7000), `overage` e `nextWeekCap`; se a média passar do teto, a semana seguinte desconta. `division sweep` mostra a sobra do ciclo na data de fechamento e, com `--post --account <id> --to <id>`, lança a transferência para a antecipação depois da confirmação.

Leitura segue sem pedir confirmação: `overview`, `balance`, `list`, as listas acima, `category list`, `projection show`, `division show`, `division daily`, `division weekly`, `division sweep`, `debt list`, `debt cost`, `debt plan list`, `debt plan run`, `reserve show`, `reserve target show`, `networth show`, `networth asset list`, `close show`, `close list`, `runway show`, `card invoice`, `card summary`, `budget list`, `budget rollover list`, `budget show`, `fund list`, `fund show`, `settings show`, `import inspect`, `import plan`, `skill list`, `skill show` e `simples`. `debt plan run` é uma simulação read-only; `--compare` compara avalanche e snowball, e `--items` inclui o cronograma mensal.

`reserve show [--months <n>] [--date YYYY-MM-DD] [--essentials <list>] [--accounts <list>] [--basis cash+card|cash] [--monthly <cents>] [--target-months <n>] [--items]` calcula cobertura e média essencial. `--monthly` e `--target-months` substituem o aporte e a meta só naquela leitura. `reserve target set|show|remove` gerencia a meta de meses, data-alvo e contribuição mensal. `division show --coverage` acrescenta cobertura e gap à divisão.

`networth show` calcula ativos do ledger e manuais menos faturas e dívidas do plano. `--month` lê a fotografia gravada, `--date` escolhe o corte, `--history <n>` traz a série, `--items` mostra a composição, `--exclude-cards <list>` tira essas faturas do passivo e `--exclude-debts` tira as dívidas do plano. `networth snapshot` grava a fotografia e `--force` regrava. `networth asset add|list|update|remove` gerencia bens manuais; a remoção desativa sem apagar.

`close run --month YYYY-MM` grava o fechamento do mês com planejado, realizado, variação e subtotais. `--cycle salary` usa o ciclo de salário, `--basis cash|card|all` escolhe o realizado, e `--date`, `--note` e `--force` ajustam corte, nota e regravação. `close show` e `close list` leem os fechamentos gravados, `close reopen` apaga o fechamento do mês e `overview --with-close` acrescenta o resumo.

`runway show` projeta o saldo e resume o pior dia do horizonte, a distância até a margem e a cobertura do custo fixo essencial. `--months` (padrão 6) ou `--days` escolhem o horizonte, `--date` o corte, `--essentials` o recorte essencial e `--basis cash+card|cash` a base do custo fixo. `--items` lista os dias abaixo da margem e os ciclos usados. `overview --with-runway` e `projection show --runway` acrescentam o bloco.

`debt plan add|list|update|remove` mantém os saldos, taxas e mínimos usados pela simulação. `debt plan run --strategy avalanche|snowball` compara a quitação sem lançar pagamentos; `--compare` calcula a outra estratégia e `--items` mostra os meses. `debt list --plan` e `overview --with-debt-plan` acrescentam o resumo avalanche de orçamento mínimo. Atualize o saldo depois de cada pagamento real. `fund add|list|show|update|accrue|spend|remove` gerencia provisões para despesas irregulares. `fund accrue` é virtual e não lança no razão. `fund spend` cria uma despesa real na conta padrão ou informada e grava o movimento vinculado na mesma transação. `fund show --items` lista movimentos, `fund list --all` inclui fundos arquivados, e `overview --with-funds` inclui os totais ativos. Um fundo igual a uma recorrência pelo nome e categoria avisa `possible_duplicate`.

`budget set --category <nome> --amount <cents>` guarda o teto do ciclo para uma categoria de saída da faixa. `budget show` devolve `ceiling`, `spent`, `committed`, `remaining`, `percent` e `status` por categoria, com o total herdando o pior status. `status` é `over` com restante negativo, `near` a partir de 90% do gasto sobre o teto e `ok` no resto. O bloco de tetos usa `cash` por padrão e `--basis cash+card` inclui a compra no cartão pela competência do mês do salário, inclusive antes dele. `overview --with-budgets` e `division daily --budgets` acrescentam o bloco ao JSON, com `budgetsBasis`, e imprimem `budgets` no total, `budgets-basis` e `budget` por categoria no texto. `budget rollover set|list|remove` configura envelopes por categoria; o modo padrão é `none`, e o cap padrão é o teto base. `budget show --with-rollover` acrescenta `base`, `carryIn`, `carryOut` e `rollover` às categorias. O histórico é calculado pelo razão e a leitura não grava. `budget sweep --category <nome> --from <id> --date YYYY-MM-DD` transfere a sobra de um ciclo fechado para a conta reserva configurada; `--month` escolhe o ciclo e, sem ele, usa o ciclo fechado mais recente. O comando exige `--idempotency-key`. Despesas retroativas recalculam os ciclos seguintes. Use `budget sweep` ou faça a transferência manual, sem combinar os dois caminhos.

`import inspect --from <json>` lista o arquivo exportado e não abre o SQLite. Sem `--entity`, devolve a versão, as contagens, a configuração e os grupos de fatura. Com `--entity`, devolve as linhas e os ids. `import plan` compara o mesmo recorte com o destino. `--with-deps` acrescenta a conta, o cartão e o pagamento que a linha exige.

Dívidas recorrentes:

```text
financeiro import plan --from <json> --entity recurring --type expense --category divida --with-deps --json
```

Uma fatura:

```text
financeiro import plan --from <json> --entity invoice --card <id> --reference YYYY-MM --with-deps --json
```

`export --to <path> --json` grava o razão inteiro no JSON versão 18. Esse arquivo é o que o frontend importa para mostrar os gráficos. O caminho que já existe não é substituído. `--force` substitui, e só depois que a pessoa confirma esse arquivo.

```text
financeiro export --to <path> --json
```

`post`, `remove`, `card pay`, `card installment`, `recurring update`, `recurring remove`, `recurring pay`, `forecast pay`, `budget set`, `budget remove`, `budget rollover set`, `budget rollover remove`, `budget sweep`, `debt plan add`, `debt plan update`, `debt plan remove`, `reserve target set`, `reserve target remove`, `fund add`, `fund update`, `fund accrue`, `fund spend`, `fund remove`, `networth snapshot`, `networth asset add`, `networth asset update`, `networth asset remove`, `close run`, `close reopen`, `settings set`, `division sweep --post` e `import apply` rodam depois que a pessoa confirma o valor em centavos e a conta. Para o import, a confirmação é o plano: a pessoa vê as linhas `insert` e `dep` antes de `import apply`. A gravação copia os ids de origem. A mesma seleção, com o mesmo conteúdo, não duplica. `import` não usa `--idempotency-key`. Num outro comando que cria registro, mande `--idempotency-key`. A mesma chave no mesmo comando e no mesmo arquivo devolve o primeiro resultado e não grava de novo.

Parcelamento novo é zero. `settings set --installments block` (padrão) faz `card installment` falhar com `installments_blocked`; `warn` grava mostrando `impact`, as faturas afetadas e o custo em R$/dia, e `--force` fura o `block`. A sobra do ciclo pode alimentar o próximo envelope por `budget rollover`. `budget sweep` transfere a sobra de ciclo fechado para uma conta `reserve`; `division sweep` continua levando o valor para a antecipação.

`financeiro simples` simula o Simples Nacional sem abrir o SQLite: `--month`, `--revenue-month`, `--rbt12`, `--payroll12`, `--prolabore`, `--fees`, `--license` (alvará anual rateado em 12), `--other-costs`, `--activity-start` e `--annex auto|iii|v`. Devolve anexo, Fator R, faixa, alíquota efetiva, DAS, INSS, pró-labore líquido, lucro residual, disponível, piso de pró-labore e avisos, com a tabela datada em `tableYear`.

`skill list|show|install|path` distribui as skills embarcadas: o destino padrão é `~/.claude/skills`, `--to` troca, `--dry-run` mostra e `--force` sobrescreve. `skill list` mostra `slug`, `bytes` e `installed`.

A assinatura de cada comando é a resposta de `financeiro --help --json`.
