---
name: Fechamento financeiro diário
description: "Monta o fechamento financeiro do dia, só leitura, com o
  financeiro: gastos de hoje, panorama do mês e tabela de dívidas atual do
  ledger. Use quando o usuário pedir o fechamento, o resumo do dia ou a tabela de
  dívidas."
---

# Fechamento financeiro diário

Só leitura. Não registre, altere nem apague nada. Fale português, curto e direto. Envie o relatório neste chat mesmo em dia sem gastos. Não defina `FINANCEIRO_FILE`: o `~/.bashrc` já aponta para o ledger. Rode o CLI com `bash -lc` e `--json`. Não use `account list` nem `card summary`/`card invoice` por cartão. Não invente valor: se faltar dado, deixe a célula vazia. Formate reais como `R$ 1.234,56`. Confira cada total com Python antes de publicar.

## Procedimento

1. Defina o mês corrente `YYYY-MM` e o dia de hoje `YYYY-MM-DD`.
2. Panorama numa chamada:
   `bash -lc 'financeiro overview --month YYYY-MM --with-budgets --json'`
   Guarde disponível, contas, cartões (limite, usado, livre, fatura, vencimento), `recurringPending`, `budgets`, `budgetsBasis` e alertas.
3. Dívidas do mês, sempre do ledger (a memória de planejamento desatualiza e o usuário pede a lista atual):
   `bash -lc 'financeiro debt list --month <n> --year <ano> --json'`
   Cruze cada vencimento de fatura com essa lista antes de somar. O overview mostra fatura 0 quando a fatura que vence no mês é da referência anterior (cartão que fecha no fim do mês): use o valor e a data do `debt list`, não o zero do overview.
4. Gastos de hoje:
   `bash -lc 'financeiro list --since <hoje> --until <hoje> --fields date,description,amount,category --json'`
   Não junte `--compact` com `--fields`: a combinação não devolve os campos. Separe compra de linha de abertura de fatura ("Valor base da fatura").
5. Gasto do mês por categoria:
   `bash -lc 'financeiro list --month <n> --year <ano> --type expense --fields category,amount --json'`
   Some no Python para conferir os itens. Tetos e consumo por categoria vêm do bloco `budgets` do overview, com base `cash` por padrão; `--basis cash+card` inclui a compra no cartão pela competência do salário. Categoria sem teto aparece sem linha de orçamento: deixe o teto vazio e não invente valor.
6. Limite diário = `available` do overview ÷ dias até o próximo salário (o dia do salário no ledger, ou o dia útil anterior se cair em fim de semana). Hora de trabalho = salário ÷ 176 h (use o salário do panorama). Converta o gasto do dia e os maiores gastos em horas.
7. Saldos para conferir no app: tire as duas contas do dia a dia das `accounts` do overview. Reservas (poupança, Wise) ficam fora do disponível.
8. Projeção só se o fechamento precisar de caixa:
   `bash -lc 'financeiro projection show --days 30 --changes-only --json'`

## Resultado

Envie sempre, nesta ordem:

1. **Resumo do dia**: data e hora, gasto de hoje vs limite diário, principais gastos com valor e horas, total em horas, saldos das contas do dia a dia.
2. **Visão geral**: disponível agora; tabela de contas; cartões com fatura do mês corrigida pelo `debt list`, vencimento, limite, usado e livre, mais a soma das faturas do mês; fixas previstas (`recurringPending`, sem salário e sem dívida); variáveis com teto, gasto e sobra; fixas + faturas (e, em nota, o efeito de incluir dívidas nomeadas) contra 70% do salário; dívidas do mês contra 20%; reserva contra 10%; alertas do overview.
3. **Tabela de dívidas** quando pedida, ou no fechamento se a memória divergir do ledger: vencimento, o que, valor, lida agora do `debt list`. Totais de faturas, do resto e o quanto passa a meta de 20%. Fatura que só vence no mês seguinte fica de fora.

Diga que é só leitura e que Pix ou compra fora do ledger não entra.

## Checagem

- Somas de gastos, faturas, dívidas, tetos e percentuais batem com o Python.
- Nenhuma fatura do mês ficou em zero se o `debt list` tem vencimento nesse mês.
- A tabela de dívidas saiu do `debt list` desta execução, não da memória.
- Os tetos variáveis saíram do bloco `budgets` desta execução, não da memória.
- Nenhum comando de escrita rodou.
