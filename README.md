# financeiro-cli

Razão e planejamento num arquivo SQLite, chamados pelo binário `financeiro`. O agente instala o binário, fixa o arquivo, lê com `--json` e só grava depois de obter o id e de a pessoa confirmar o valor.

## Sumário

- [Instalação](#instalação) coloca o binário no `PATH`.
- [Arquivo](#arquivo) escolhe o SQLite e o tempo de espera do lock.
- [Chamada](#chamada) cobre `--json`, ajuda, centavos, categoria e idempotência.
- [Ordem para o agente](#ordem-para-o-agente) vai da leitura até a escrita.
- [Módulos](#módulos) aponta o README de cada pasta em `src/`.
- [Verificação](#verificação) roda teste e typecheck.

A skill do bot está em `skills/financeiro/SKILL.md`. A assinatura viva dos comandos é `financeiro --help --json`.

## Instalação

A release `v0.9.0` publica o binário Linux x64 e o checksum. O binário não precisa de Bun nem do SDK.

```bash
curl -L -o financeiro-linux-x64 \
  https://github.com/c1r5/financeiro-cli/releases/download/v0.9.0/financeiro-linux-x64
curl -L -o financeiro-linux-x64.sha256 \
  https://github.com/c1r5/financeiro-cli/releases/download/v0.9.0/financeiro-linux-x64.sha256
sha256sum -c financeiro-linux-x64.sha256
install -m 755 financeiro-linux-x64 "$HOME/.local/bin/financeiro"
```

`$HOME/.local/bin` precisa estar no `PATH`. Confira com `financeiro --version` e `financeiro --help`. Os dois saem 0 e não criam arquivo.

Para desenvolver a partir do código, use Bun `1.4.4`. `bun install` clona `financeiro-sdk` no commit pinado em `package.json`, por SSH. `bun link` publica o comando `financeiro`, que executa `src/main.ts`.

## Arquivo

A resolução é `--file`, depois `FINANCEIRO_FILE`, depois `./financeiro.sqlite`. Variável vazia cai no padrão. O caminho padrão segue o diretório em que o processo abriu, então o agente exporta `FINANCEIRO_FILE` com caminho absoluto ou passa `--file` em toda chamada.

O mesmo arquivo guarda contas, lançamentos, cartões, recorrências, previsões, tetos, envelopes, fundos, metas de reserva, patrimônio, fechamentos, configuração e chaves de idempotência. O esquema, as migrações e o acesso ao SQLite vêm do `financeiro-sdk`; a primeira abertura cria ou atualiza o esquema, e um banco 0.4.3 ganha uma cópia `.bak-v18-<data>` antes da migração. Cada conexão espera o lock por 5000 ms (`PRAGMA busy_timeout`).

## Chamada

```text
financeiro [--file <path>] [--json] <command>
```

`--json` escreve um único objeto no stdout e deixa o stderr vazio. Sucesso sai 0. Falha sai 1.

```json
{"ok":true,"data":{}}
{"ok":false,"error":{"code":"missing_flag","message":"missing --amount"}}
```

`--json=v1` acrescenta `"version":"v1"` no sucesso. `--json` não tem esse campo.

`overview --month YYYY-MM --with-reserve` acrescenta a cobertura da reserva, o custo essencial e a meta configurada. `reserve show` aceita `--months`, `--date`, `--essentials`, `--accounts`, `--basis`, `--monthly`, `--target-months` e `--items`; `--monthly` e `--target-months` substituem o aporte e a meta só naquela leitura. `reserve target set|show|remove` gerencia a meta. `division show --coverage` acrescenta `coverageBps` e `reserveGap`.

`networth show` calcula ativos do ledger e manuais menos faturas e dívidas do plano. `--date` escolhe o corte, `--month` lê uma fotografia gravada, `--history <n>` traz a série, `--items` mostra a composição e `--exclude-cards` ou `--exclude-debts` evitam dupla contagem. `networth snapshot` grava a fotografia do mês e `--force` regrava. `networth asset add|list|update|remove` gerencia bens manuais e a remoção desativa sem apagar. `overview --month YYYY-MM --with-networth` acrescenta a leitura do mês ou a leitura ao vivo com aviso `no_snapshot`.

`close run --month YYYY-MM` grava o fechamento do mês com planejado, realizado, variação e subtotais. `--cycle salary` usa o ciclo de salário, `--basis cash|card|all` escolhe o realizado, `--date` define o corte, `--note` guarda uma nota e `--force` regrava. `close show --month YYYY-MM` lê o gravado sem recalcular, `close list --limit <n>` lista os mais recentes e `close reopen --month YYYY-MM` apaga o fechamento. `overview --month YYYY-MM --with-close` acrescenta o resumo do mês ou `close: null` com aviso `no_close`.

`runway show` projeta o saldo e resume o pior dia do horizonte, a distância até a margem e a cobertura do custo fixo essencial. `--months` (padrão 6) ou `--days` escolhem o horizonte, `--date` o corte, `--essentials` o recorte essencial e `--basis cash+card|cash` a base do custo fixo. `--items` lista os dias abaixo da margem e os ciclos usados. `overview --month YYYY-MM --with-runway` e `projection show --runway` acrescentam o bloco. O cálculo parte do caixa disponível e a reserva fica fora.

Os códigos são `missing_flag`, `missing_value`, `unknown_command`, `invalid_value`, `not_found`, `conflict`, `idempotency_conflict`, `installments_blocked`, `already_installed` e `unknown_error`. A frase original fica em `message`. `divisao_invalida`, vinda da configuração, cai em `unknown_error`.

Sem `--json`, os comandos que já existiam imprimem o texto de sempre. Listas novas saem em bloco, um campo por linha (`id ...`, `name ...`), com uma linha em branco entre registros. Descrição com espaço quebra o texto de `list` e de `debt list`. O agente usa `--json`.

`recurring pay --date` e `forecast pay --paid-on` gravam a data real do pagamento e recusam data futura (`future payment date`) ou anterior ao início da série. A data do lançamento move saldo, `overview`, `projection show`, `division daily` e, no cartão, a competência da compra; para agendar, use `recurring` ou `forecast`. `recurring list --with-paid-on` e `forecast list --with-paid-on` expõem a data real por mês e por dia. Pagamentos antigos, anteriores a esse registro, não têm data real derivada: ficam fora do mapa e, quando só há legado, `paidOnByMonth`/`paidOnByDay` sai `{}`.

`--help` e `-h` mostram o uso do comando em que aparecem e saem 0, sem abrir o banco. `financeiro post --help` mostra a linha de `post`. `financeiro --help` mostra o manual. Com `--json`, o texto vai em `data.usage`. `--version`, `-V` e `version` imprimem a versão do `package.json` e saem 0, também sem abrir o banco. Com `--json`, a versão vai em `data.version`; com `--json=v1`, o envelope leva também `"version":"v1"`.

Valor é centavo inteiro. R$ 10,50 é `1050`. Decimal é rejeitado.

A categoria de lançamento, recorrência, previsão e compra no cartão sai de `category list`. As 20 embutidas são `salario`, `freelance`, `rendimentos`, `alimentacao`, `mercado`, `farmacia`, `saude`, `transporte`, `moradia`, `contas`, `assinaturas`, `lazer`, `educacao`, `investimento`, `poupanca`, `divida`, `impostos`, `outros`, `transferencia` e `cartao-credito`; o JSON marca `custom: false`. `category add`, `category rename` e `category remove` gerenciam as personalizadas, e o JSON delas sai com `custom: true`. O nome personalizado é slug `a-z0-9-`, de 2 a 32 caracteres, sem hífen nas pontas; o rótulo vai até 60 caracteres e o padrão é o slug. Categoria personalizada de saída entra na faixa geral; a de entrada não abre ciclo. Fora do catálogo a escrita falha com `invalid category`; `--create-category` em `post`, `recurring add` e `forecast add` cria a personalizada com o fluxo do lançamento. Nome existente, categoria embutida e categoria em uso respondem `conflict`. O padrão de `post`, quando `--category` falta, é `outros`. `--category` em `account open` é outra lista: `reserve` ou `goal`. Fundos aceitam categorias de saída, incluindo `divida` e `impostos`.

Estes comandos aceitam `--idempotency-key`: `account open`, `post`, `card open`, `card base`, `card purchase`, `card installment`, `card pay`, `recurring add`, `recurring update`, `recurring remove`, `recurring pay`, `forecast add`, `forecast pay`, `budget set`, `budget rollover set`, `budget rollover remove`, `budget sweep`, `division sweep`, `category add`, `category rename`, `category remove`, `debt plan add`, `debt plan update`, `debt plan remove`, `reserve target set`, `reserve target remove`, `fund add`, `fund update`, `fund accrue`, `fund spend`, `fund remove`, `networth snapshot`, `networth asset add`, `networth asset update`, `networth asset remove`, `close run`, `close reopen`. A mesma chave, o mesmo comando e o mesmo arquivo devolvem o primeiro `data` e não gravam de novo. A mesma chave em outro comando responde `idempotency_conflict`. Sem a flag, cada chamada gera um id novo. Chave vazia é `missing_value`.

`recurring update` altera só o que vier nas flags e preserva o histórico pago, inclusive faturas e lançamentos. Conta e cartão informados são validados; sem campos, falha com `nothing to update`. `--active false` ou `--inactive` tira a recorrência das próximas ocorrências sem apagar o passado, e `recurring list` continua mostrando a inativa. `recurring remove` só apaga recorrência nunca paga; com pagamento, responde `invalid_value` e recomenda `--active false`.

## Ordem para o agente

1. Instale o binário e exporte `FINANCEIRO_FILE`.
2. Leia o mês com `overview --month YYYY-MM`. Para o id de uma escrita, leia `account list`, `card list`, `forecast list` e `recurring list`. `card list --with-usage` já traz uso e fatura.
3. Use o id devolvido. Não invente id.
4. Leituras seguem direto: `overview`, `balance`, `list`, listas, `projection show`, `division show`, `division daily`, `division weekly`, `division sweep`, `debt list`, `debt cost`, `debt plan list`, `debt plan run` (simulação sem escrita; `--compare` compara estratégias e `--items` inclui o cronograma), `reserve show`, `reserve target show`, `networth show`, `networth asset list`, `close show`, `close list`, `runway show`, `card invoice`, `card summary`, `budget list`, `budget show`, `budget rollover list`, `fund list`, `fund show`, `skill list`, `skill show` e `simples`. `list --compact` e `projection show --changes-only` encurtam a resposta. `list --with-balance` acrescenta o saldo da conta depois de cada lançamento; a ordem é a do razão (`created_at, id`), e o prefixo inclui todas as contas e todos os lançamentos. `card-expense` sai como `null` sem alterar saldo. `--fields balanceAfter` exige a flag. `division daily` responde o limite diário da faixa geral, com o ciclo aberto pela data do salário e a compra no cartão contada no dia da compra (`basis cash+card` é o padrão; `--basis cash` volta à visão só de caixa). `--net` desconta o que passar dos baldes de dívida e de reserva; o pagamento de fatura entra pelo valor pago e não derruba o total. `budget show` responde o consumo de cada teto no mesmo ciclo. `budget show --with-rollover` acrescenta `base`, `carryIn`, `carryOut` e os dados do envelope, calculados a partir do histórico do razão. `budget rollover set|list|remove` configura e consulta envelopes por categoria. `budget sweep` transfere a sobra positiva de um ciclo fechado para a conta `reserve` configurada e exige `--idempotency-key`; `--date` define a data do lançamento e do corte, e `--month` escolhe o ciclo. Sem `--month`, o comando usa o ciclo fechado mais recente antes da data. Despesas retroativas recalculam o carry dos ciclos seguintes. Escolha entre `budget sweep` e uma transferência manual. `division daily --budgets` e `overview --with-budgets` imprimem o bloco de tetos; `cash` é o padrão e `--basis cash+card` conta a compra no cartão pela competência do salário. `reserve show` mede a cobertura da reserva pelo custo essencial médio dos ciclos fechados e usa os compromissos do ciclo atual quando o histórico está vazio. `reserve target set|show|remove` guarda a meta de meses, data-alvo e contribuição mensal. `overview --with-reserve` e `division show --coverage` acrescentam a leitura de cobertura. `networth show` mede patrimônio líquido, variação contra a fotografia anterior e série mensal; `networth snapshot` grava a fotografia e `networth asset add|list|update|remove` gerencia ativos manuais. `overview --with-networth` acrescenta a leitura do patrimônio. `close run` congela planejado, realizado e variação por categoria; `close show` e `close list` leem os fechamentos gravados, `close reopen` apaga o mês e `overview --with-close` acrescenta o resumo. `runway show` mede o pior saldo, o gap até a margem, a redução diária e os dias de custo fixo que o caixa cobre; `overview --with-runway` e `projection show --runway` acrescentam o bloco. `debt plan add|list|update|remove` gerencia dívidas para simulação; `debt plan run` compara as estratégias sem gravar pagamento. `debt list --plan` e `overview --with-debt-plan` acrescentam o resumo com orçamento mínimo. Fundos provisionam despesas irregulares. `fund add|list|show|update|accrue|spend|remove` controla alvo, vencimento, conta padrão e movimentos. O aporte é virtual e não move saldo bancário. `fund accrue` registra somente o movimento do fundo; `fund spend` lança uma despesa real e o movimento vinculado na mesma transação. `fund show --items` inclui movimentos e `overview --with-funds` mostra os totais ativos. Se já houver uma recorrência com o mesmo nome e categoria, o comando informa `possible_duplicate`.
5. `post`, `remove`, `card pay`, `card installment`, `recurring update`, `recurring remove`, `recurring pay`, `forecast pay`, `budget set`, `budget remove`, `budget rollover set`, `budget rollover remove`, `budget sweep`, `debt plan add`, `debt plan update`, `debt plan remove`, `reserve target set`, `reserve target remove`, `fund add`, `fund update`, `fund accrue`, `fund spend`, `fund remove`, `networth snapshot`, `networth asset add`, `networth asset update`, `networth asset remove`, `close run`, `close reopen`, `settings set` e `division sweep --post` esperam a pessoa confirmar valor em centavos e conta.
6. Na criação, mande `--idempotency-key` estável para a tentativa. Se a resposta se perder, repita a mesma linha.

## Módulos

| Pasta | O que o agente opera |
| --- | --- |
| [src](src/README.md) | Processo, modelo, relógio, ids, abertura do storage e tradução de categorias e configuração |
| [src/cli](src/cli/README.md) | Comandos, saída e vocabulário, com os adaptadores de cartão, projeção, divisão, teto e visão diária |
| [src/categories](src/categories/labels.ts) | Nomes das categorias em português, a tradução para o vocabulário do SDK e o catálogo em vigor com as personalizadas |
| [src/import](src/import/plan.ts) | Leitura, plano, aplicação e exportação do JSON versão 18 |
| [src/simples](src/simples/simples.ts) | Tabelas e cálculo do Simples Nacional |
| [src/skills](src/skills/bundle.generated.ts) | Skills embarcadas no binário |

Projeção, runway, fechamento mensal, patrimônio líquido, reserva, fundos, dívida, teto por categoria, Simples e skills não têm README próprio. Os comandos estão em [src/cli/README.md](src/cli/README.md). O cálculo financeiro, o esquema e a persistência ficam no `financeiro-sdk`; o CLI não define tabela nem cálculo, só flags, texto, JSON, ajuda e o mapa de categorias. `src/storage.ts` abre o SQLite do SDK e copia o banco antigo antes da migração, `src/categories/labels.ts` traduz as categorias entre o texto em português e o vocabulário em inglês do SDK, `src/categories/catalog.ts` lê e valida o catálogo em vigor, e `src/settings.ts` converte a configuração plana do CLI para o objeto do SDK. `src/cli/daily-view.ts`, `src/cli/budget-view.ts`, `src/cli/card-view.ts` e os comandos de projeção, reserva, patrimônio, fechamento e runway conectam essas operações aos comandos.

## Regras de gasto

O `division daily` aplica as quatro regras do orçamento:

1. O teto conta gasto, não saída de caixa: a compra no cartão pesa no dia da compra.
2. Parcelamento novo é zero: `settings set --installments block` (padrão) faz `card installment` falhar com `installments_blocked`; `--force` é a exceção explícita.
3. Sobra não é aumento: `division sweep` leva a sobra do ciclo para a antecipação, com `--post` depois da confirmação.
4. Conferência semanal: `division weekly` compara a média da semana com o teto (padrão R$ 70,00/dia) e devolve `overage` e `nextWeekCap`.

## Skills

As skills vivem em `skills/<slug>/SKILL.md` e entram no binário via `bun run skills:build`, que gera `src/skills/bundle.generated.ts`. O CI falha se o arquivo gerado estiver desatualizado (`bun run skills:check`).

```text
financeiro skill list [--to <dir>]
financeiro skill show <slug>
financeiro skill install [<slug>...] [--to <dir>] [--force] [--dry-run]
financeiro skill path [--to <dir>]
```

O destino padrão é `~/.claude/skills`. `skill install` sem nome instala todas; com nome, só as pedidas. Sem `--force`, um arquivo existente é recusado com `already_installed`.

## Simples Nacional

`financeiro simples` simula o Simples sem abrir o SQLite:

```text
financeiro simples --month YYYY-MM --revenue-month <cents> --rbt12 <cents> --payroll12 <cents> --prolabore <cents> [--fees <cents>] [--license <cents>] [--other-costs <cents>] [--activity-start YYYY-MM] [--annex auto|iii|v]
```

Devolve anexo, Fator R, faixa, alíquota efetiva, DAS, INSS, pró-labore líquido, lucro residual, disponível, piso de pró-labore e avisos. A tabela é datada em `tableYear`; a contadora valida o enquadramento.

## Verificação

```bash
bun run skills:check
bun test
bun run check
```
