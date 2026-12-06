---
name: financeiro
description: >
  Opera o razão local com o binário financeiro. Use quando a pessoa pedir saldo,
  lançamento, conta, cartão, recorrência, previsão, projeção, divisão, dívida
  ou importação e exportação de um JSON.
---

# financeiro

O binário é `financeiro` e fica no `PATH`. A instalação e a ordem de leitura estão em `README.md`. Cada pasta em `src/` tem o README das operações daquele módulo. Defina `FINANCEIRO_FILE` com o caminho do SQLite. Cada chamada leva `--json` e `--file`, ou herda `FINANCEIRO_FILE`. Sem os dois, o CLI grava `./financeiro.sqlite` no diretório em que o processo abriu.

Valor é centavo inteiro. R$ 10,50 entra como `1050`. A categoria vem de `financeiro category list --json`. Um nome que não está nessa lista falha na escrita.

O relatório do mês é uma chamada:

```text
financeiro overview --month YYYY-MM --json
```

A resposta traz saldo disponível, contas ativas com saldo, cartões ativos com uso e a fatura que vence no mês, recorrências ainda não pagas no mês, a divisão gravada em `settings` e os alertas. Não traz ids. A moeda é a de `settings`. Os alertas desta versão são cartão acima de 90% do limite, fatura que vence hoje ou nos próximos 3 dias, e saldo projetado negativo em 30 dias.

`--json=v1` devolve o mesmo `data` com `version: "v1"`. `--json` continua sem `version`.

Antes de criar ou alterar um registro, busque o id com `account list`, `card list`, `forecast list` ou `recurring list`. `card list --with-usage` já traz uso, a fatura que vence no mês corrente, vencimento e referência, e evita um `card summary` e um `card invoice` por cartão. `recurring list --month YYYY-MM` mostra só o pendente daquele mês.

Quando precisar de lançamento, use `list --compact` ou `list --fields date,type,amount,description,category`. `--since`, `--until` e `--limit` recortam. Sem essas flags, `list` devolve o registro inteiro.

`projection show --changes-only` deixa só o dia que tem evento. `--until YYYY-MM-DD` para no dia pedido. `--days` continua valendo.

`division daily` abre o ciclo na data do salário (`income` de categoria `salario`, real ou prevista) e fecha na véspera do próximo. Só despesa `expense` em conta entra na faixa; compra no cartão, pagamento de fatura, transferência e valor base da fatura ficam fora. `--salary-date YYYY-MM-DD` informa a data quando o salário foi pago antes de ser lançado. `--net` acrescenta `debts`, `reserve`, `netRemaining` e `dailyLimitNet`, que descontam dívida e aporte acima dos baldes de `settings`; sem a flag, o texto continua com `daily-limit` e o JSON sempre traz os campos líquidos. `--items` lista as linhas de dívida em `debtLines`, incluindo a fatura em aberto e os `invoice-payment` do ciclo; pagar a fatura não derruba `debts.total`, só muda a composição.

Leitura segue sem pedir confirmação: `overview`, `balance`, `list`, as listas acima, `category list`, `projection show`, `division show`, `division daily`, `debt list`, `debt cost`, `card invoice`, `card summary`, `budget list`, `budget show`, `settings show`, `import inspect` e `import plan`.

`budget set --category <nome> --amount <cents>` guarda o teto do ciclo para uma categoria de saída da faixa. `budget show` devolve `ceiling`, `spent`, `committed`, `remaining`, `percent` e `status` por categoria, com o total herdando o pior status. `status` é `over` com restante negativo, `near` a partir de 90% do gasto sobre o teto e `ok` no resto. Com `--basis cash+card`, a compra no cartão conta pela competência do mês civil do salário que abre o ciclo. `overview --with-budgets` e `division daily --budgets` acrescentam o mesmo bloco ao JSON, com `budgetsBasis`, e imprimem `budgets` no total, `budgets-basis` e `budget` por categoria no texto. Em `division daily` e `overview`, `--basis cash|cash+card` muda só o bloco de tetos; a faixa e os limites diários continuam em caixa. `--basis` sem `--budgets` no `division daily` ou sem `--with-budgets` no `overview` falha.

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

`post`, `remove`, `card pay`, `recurring pay`, `forecast pay`, `settings set` e `import apply` rodam depois que a pessoa confirma o valor em centavos e a conta. Para o import, a confirmação é o plano: a pessoa vê as linhas `insert` e `dep` antes de `import apply`. A gravação copia os ids de origem. A mesma seleção, com o mesmo conteúdo, não duplica. `import` não usa `--idempotency-key`. Num outro comando que cria registro, mande `--idempotency-key`. A mesma chave no mesmo comando e no mesmo arquivo devolve o primeiro resultado e não grava de novo.

A assinatura de cada comando é a resposta de `financeiro --help --json`.
