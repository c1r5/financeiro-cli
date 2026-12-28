---
name: Visão geral financeira
description: Gere a visão geral financeira mensal a partir do financeiro,
  com despesas e totais em reais, percentual do salário, horas equivalentes e
  tetos variáveis comparados ao caixa livre real, separando gastos em dinheiro
  das compras no cartão. Use ao revisar o mês, os tetos e o que ainda cabe no
  caixa.
---

## Procedimento
1. Consulte `bash -lc 'financeiro overview --month YYYY-MM --with-budgets --json=v1'` para obter disponível, contas, cartões, recorrências pendentes, divisão 70/20/10, alertas, `budgets` e `budgetsBasis`. O bloco de tetos usa `cash` por padrão; `--basis cash+card` inclui a compra no cartão pela competência do salário. Acrescente `--with-reserve` quando precisar da cobertura, do custo essencial e da meta de reserva, e `--with-networth`, `--with-close` ou `--with-runway` quando o relatório pedir patrimônio, fechamento ou horizonte de caixa. Para examinar ciclos, categorias essenciais ou testar outro aporte e meta, consulte `financeiro reserve show --date YYYY-MM-DD --items [--monthly <cents>] [--target-months <n>] --json=v1`. Use o mês corrente e o `FINANCEIRO_FILE` já configurado; não use `account list`, `card summary` ou `card invoice` por cartão, porque o overview já agrega esses dados.
2. Consulte `bash -lc 'financeiro debt list --month MM --year YYYY --json'` para identificar dívidas e faturas com vencimento no mês. Cruze com o overview, porque uma fatura do mês pode pertencer a uma referência anterior e aparecer como zero nele.
3. Obtenha os gastos por categoria com `bash -lc 'financeiro list --month MM --year YYYY --type expense --fields category,amount --json'`. Some por categoria com Python para conferir os itens. Os tetos e o consumo por categoria vêm do bloco `budgets` do overview (`financeiro budget show --month YYYY-MM --json=v1` traz o mesmo recorte). Categoria sem teto fica sem linha de orçamento: mostre o gasto e deixe o teto vazio, sem inventar valor.
4. Calcule o caixa livre real antes de avaliar os tetos: some os saldos das contas do dia a dia, subtraia as contas fixas pendentes e as dívidas ainda a pagar no ciclo e exclua reservas e contas de terceiros, porque os tetos só podem contar com o dinheiro que está de fato disponível. Não use o saldo de uma única conta nem a folga dos 70% como caixa livre, porque eles ainda não descontam os compromissos que vão sair.
5. Apresente os tetos variáveis contra o caixa livre real considerando só os gastos pagos em dinheiro (débito/Pix) e deixando as compras de cartão de fora, porque elas viram fatura e não saem do caixa agora. Para cada categoria, calcule sobra = teto − gasto em dinheiro, percentual do caixa = sobra ÷ caixa livre real × 100 e ritmo diário = sobra ÷ dias restantes do ciclo; some as sobras em dinheiro, separe o que sai do caixa do que vai para a fatura, mostre a diferença contra a sobra após as contas pendentes e compare o total com o caixa livre real, porque a folga dos 70% é orçamento e não garante lastro. Se o total não couber, mostre um corte proporcional e a categoria que absorve o corte (a de maior sobra), porque o usuário precisa decidir onde cortar.
6. Deixe explícito que o limite diário dos 70% é a folga dos 70% dividida pelos dias do ciclo, não um limite por compra, que é ele que manda no dia a dia e que os tetos são um segundo limite dentro dessa folga e não entram no cálculo dos 70%, porque confundir os dois faz parecer que uma compra estoura o dia.
7. Para cada despesa prevista, cada gasto individual relevante e cada total, calcule percentual = valor ÷ salário-base × 100 e horas = valor ÷ (salário-base ÷ 176). Use o salário-base confirmado no overview ou informado pelo usuário. Converta horas em horas e minutos, arredondando minutos ao inteiro mais próximo.
8. Confira com Python todas as somas, percentuais, sobras, percentuais do caixa e conversões antes de redigir. Preserve valores em centavos e arredonde percentuais a duas casas.

## Formato
- Responda em português, curto e direto, com valores em formato brasileiro (R$ 1.234,56).
- Organize: disponível; contas; cartões e faturas do mês; fixas previstas; variáveis (teto, gasto, sobra, % do caixa e ritmo diário); total dos tetos contra o caixa livre real; fixas mais gasto variável realizado contra a meta de 70%; dívidas contra a meta de 20%; reserva/meta de 10% e alertas disponíveis.
- Em cada despesa individual mostre valor, percentual do salário e horas equivalentes. Aplique o mesmo padrão aos totais de cada grupo e ao total geral pertinente.
- Nos tetos, mostre a sobra em dinheiro de cada categoria e o total, o percentual do caixa e o ritmo diário; separe o que sai do caixa do que vira fatura e mostre a diferença contra a sobra após as contas pendentes; se o total não couber no caixa, apresente o corte proporcional ou a categoria que absorve o corte.
- Se faltar um dado, deixe-o em branco ou sinalize indisponibilidade; não estime nem invente.
- Não altere o ledger: esta skill é somente para consulta e relatório.

## Verificação
Confirme que os itens individuais somam os totais, que os tetos vieram do overview ou do `budget show`, que faturas e dívidas não foram contadas duas vezes e que percentuais e horas correspondem ao salário-base e divisor de 176 horas. Confirme que o total dos tetos foi comparado ao caixa livre real — saldo das contas do dia a dia menos contas fixas e dívidas pendentes, sem reservas nem contas de terceiros — e não apenas à folga dos 70%, considerando só gastos pagos em dinheiro e deixando as compras de cartão de fora, com a separação entre caixa e fatura explícita; se o total não couber, confirme que o corte ou a categoria indicada fecha a diferença. Relate alertas sem contradizer os saldos consultados.
