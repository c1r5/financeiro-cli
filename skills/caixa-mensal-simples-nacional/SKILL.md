---
name: Caixa mensal com Simples Nacional
description: "Simula o caixa mensal de pessoa física sob Simples Nacional com o
  comando nativo financeiro simples, que calcula DAS, Fator R, anexo, INSS,
  pró-labore e disponível, e cruza o resultado com o ledger. Use quando pedirem
  simulação de mês, sobra ou comparação de cenários tributários."
---

# Procedimento

1. **Fixar escopo e premissas.** Trate como simulação: nada de lançar, alterar ou apagar no ledger. Leia a proposta contábil/PDF e extraia faturamento, pró-labore, custos, honorários, alvará, CNAEs e anexos simulados. Se um valor estiver ilegível ou ausente, liste como dado faltante e peça — nunca invente. Declare se o faturamento informado pelo usuário substitui o projetado na proposta. Se a empresa começa a operar no mês, limite a simulação a esse mês.

2. **Calcular o cenário tributário com o comando nativo.** Não escreva script nem recalcule à mão; rode `financeiro simples` uma vez por cenário, com valores em centavos:

   ```text
   bash -lc 'financeiro simples --month YYYY-MM --revenue-month <cents> --rbt12 <cents> --payroll12 <cents> --prolabore <cents> [--fees <cents>] [--license <cents>] [--other-costs <cents>] [--activity-start YYYY-MM] [--annex auto|iii|v] --json=v1'
   ```

   - `--revenue-month`: faturamento do mês. `--rbt12`: receita bruta dos 12 meses anteriores. `--payroll12`: folha dos 12 meses anteriores (pró-labore e encargos conforme a regra vigente). `--prolabore`: pró-labore bruto do mês.
   - `--fees`: honorários do mês. `--license`: alvará anual; o comando rateia em 12 e devolve `licenseMonthly`. `--other-costs`: demais custos do mês.
   - `--activity-start YYYY-MM`: mês de início de atividade. `--annex auto|iii|v`: força o anexo; `auto` decide pelo Fator R.
   - Leia `annex`, `factorR`, `bracket`, `effective`, `das`, `prolabore`, `inss`, `netProlabore`, `residualProfit`, `available`, `minimumProlabore`, `comparison`, `warnings` e `tableYear`.
   - Início de atividade: use `--rbt12 0 --payroll12 0 --activity-start YYYY-MM`. O comando aplica a nominal da primeira faixa sem parcela a deduzir e devolve `comparison` com o Anexo V apenas como referência de tributo.
   - Fator R abaixo de 18%: o comando escolhe o Anexo V e devolve `minimumProlabore`; rode de novo com esse valor em `--prolabore` para o cenário no piso.
   - Regra: o lucro residual é distribuição potencial, não salário garantido; escreva isso ao lado do número.

3. **Cruzar com o ledger.** Use o `financeiro-cli` com `--json=v1` e o `FINANCEIRO_FILE` já configurado; nunca rode sem ele nem aponte outro caminho. Consulte o overview do mês, `list`, `debt list` e `forecast list` (projeção só se necessária). Use `--salary-date` apenas com data real informada. Some dívidas a pagar e pagamentos já registrados sem duplicar; conte a fatura uma única vez.
   - Regra: exclua salário, DAS/tributos e bases de faturamento das contas pessoais, senão o total duplica.
   - Regra: se a empresa passa ao Simples no mês, não inclua o DAS MEI como saída, pois ele deixa de ser devido.
   - Regra: a compra no cartão conta uma vez, no mês da compra; ao pagar a fatura não conte de novo.
   - Regra: transferência entre contas e ajuste de saldo em reserva não são gasto.
   - Regra: não consulte por cartão individual (`account list`, `card summary`, `card invoice`); use os comandos acima.
   - Regra: ao ajustar um teto variável e redistribuir, mantenha o total e distribua a diferença entre as demais categorias na proporção dos valores atuais; só reduza o total se o usuário pedir.
   - Separe o que é caixa do mês do que é reposição de tetos do mês anterior e mostre as duas visões. Se assinaturas de cartão caírem na fatura seguinte, apresente o cenário com e sem elas.

4. **Conferir.** Compare `disponivel = netProlabore + residualProfit` com o que o comando devolveu, some os itens do ledger e relate qualquer diferença. Os valores fiscais vêm do comando; confira com Python apenas as somas do cruzamento pessoal. Em início de atividade, confirme que não houve piso de pró-labore e que o Anexo V ficou só como comparação. A tabela é datada em `tableYear`; se o mês simulado for de outro ano, mande a contadora validar as faixas na Resolução CGSN vigente.

5. **Apresentar.** Tabela por cenário; em início de atividade, caixa único no Anexo III pela regra de início e Anexo V apenas como comparação. Inclua caixa, contas registradas e sobra; variações (cartão, reposição de tetos); lista curta de dados faltantes; nota de que a contadora deve validar o enquadramento; e declaração de que nada foi gravado.

# Como o usuário quer o resultado

Português, curto e direto. Tabelas Markdown, valores em R$ com duas casas. Cenários tributários primeiro, depois o cruzamento pessoal. Premissas e incertezas explícitas, sem valores inventados. Sem contato com terceiros e sem escrita no ledger.

# Como checar

Recalcule as somas de cada coluna; confirme que `available` fecha com `netProlabore + residualProfit`; verifique que nenhum item aparece em dois cenários ou duas vezes no mesmo cenário; em início de atividade, confirme que só há um caixa e que o Anexo V é comparativo; confirme que todo dado ausente está listado e que nenhum arquivo do ledger foi modificado.
