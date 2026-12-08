---
name: Limite diário financeiro
description: Calcula e explica o limite diário líquido da faixa dos 70% no ciclo
  do salário, com a compra no cartão contada no dia da compra, e cobre a
  conferência semanal e o fechamento do ciclo. Use ao consultar o limite, os
  tetos por categoria ou o que sobrou do ciclo no financeiro-cli.
---

# O que o comando já aplica

1. **O teto conta gasto, não saída de caixa.** Compra no cartão pesa no dia da compra, pela competência do mês do salário que abre o ciclo, mesmo antes do salário e mesmo que a fatura já tenha sido paga. `division daily` usa `cash+card` por padrão; `--basis cash` existe só para conferir a visão antiga em caixa.
2. **Parcelamento novo é zero.** `settings set --installments block` (padrão) faz `card installment` falhar com `installments_blocked`. `warn` grava mostrando o impacto, e `--force` fura o `block` — só depois da confirmação de sempre.
3. **Sobra não é aumento.** No fechamento do ciclo (véspera do próximo salário), a sobra vai para a antecipação: `division sweep` mostra o valor e `--post` lança a transferência, também só com confirmação.
4. **Conferência semanal, não diária.** No domingo, `division weekly`; se a média da semana passar do teto (`--threshold`, padrão R$ 70,00/dia), `overage` e `nextWeekDeduction` dizem quanto a semana seguinte desconta.

## Procedimento

1. `bash -lc 'financeiro division daily --net --json=v1'` para o ciclo corrente. Leia `cycle`, `income`, `general`, `spent`, `spentCash`, `spentCard`, `committed`, `remaining`, `dailyLimit`, `dailyLimitNet`, `debts`, `reserve` e `warnings`.
2. Confira o ciclo: abre na data real do salário e fecha na véspera do próximo. Se o salário ainda não foi lançado, use `--salary-date` apenas com data real informada.
3. `--items` quando precisar reconciliar as linhas. Cartão entra como compra, nunca como pagamento de fatura.
4. `division weekly --json=v1` para a semana corrente; `--week-start cycle` alinha a semana ao ciclo.
5. `division sweep --json=v1` para a sobra do ciclo; `--post --account <id> --to <id>` só depois da confirmação.
6. Tetos por categoria: `--budgets` (base `cash` por padrão) ou `--budgets --basis cash+card`.

## Resultado e conferência

- Responda em português, curto, com valores em reais.
- Mostre `spentCash + spentCard = spent` e explique que `dailyLimitNet` já desconta dívida e reserva acima dos baldes de `settings`, enquanto `dailyLimit` é a sobra bruta.
- Diga se a semana passou do teto e quanto a semana seguinte desconta.
- Nenhuma escrita no ledger sem confirmação prévia.
