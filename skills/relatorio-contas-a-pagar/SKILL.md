---
name: Relatório de contas a pagar
description: Gera o relatório mensal de contas a pagar no formato fixo do
  usuário, com as tabelas Contas fixas, Dívidas, Assinaturas e Pagas e o total
  correto no título. Use quando o usuário pedir o relatório de contas a pagar.
---

# Relatório de contas a pagar

## Procedimento

1. Consulte o ledger indicado em `FINANCEIRO_FILE` com o `financeiro` em modo somente leitura, usando `--json=v1` quando precisar dos campos. Rode `financeiro debt list --month <n> --year <ano> --json=v1` para dívidas, faturas e status; obtenha também recorrências, transações do mês e saldos com `recurring list`, `list` e `balance`. Se faltar algum campo, use o comando de leitura correspondente; não abra nem edite o SQLite à mão.
2. Feche o escopo no mês pedido. Inclua apenas itens com vencimento ou pagamento no mês; não misture parcelas ou faturas de outros meses.
3. Classifique cada item uma única vez:
   - **Contas fixas:** despesas recorrentes essenciais debitadas da conta, como moradia, saúde e contas de consumo.
   - **Dívidas:** dívidas, parcelas, crediários, tributos e **todas as faturas de cartão**; fatura também é dinheiro saindo da conta.
   - **Assinaturas:** serviços recorrentes, tanto os debitados da conta quanto os cobrados no cartão. Não coloque assinatura de cartão em Dívidas, pois ela ainda não é a fatura do mês. Serviço de assinatura vai em Assinaturas mesmo que tenha valor fixo.
   - **Pagas:** itens já quitados no mês, com a data efetiva do pagamento.
4. Considere pendente o que não tem baixa no ledger; considere pago somente o que tem status de pagamento. Se o CLI lançou a baixa na data de vencimento mas o pagamento ocorreu em outro dia, corrija pela data real no CLI, confirmando antes qualquer escrita.
5. Calcule as somas por tabela e o total do título:
   `total do título = Contas fixas + Dívidas + Assinaturas pendentes debitadas na conta`.
   Não some Assinaturas cobradas no cartão nem a tabela Pagas no título.
6. Monte o relatório no formato abaixo, ordenando cada tabela por vencimento ou data crescente. Não crie tabela separada de faturas e não acrescente seções não pedidas.

## Formato do resultado

- Título: `## Contas a pagar <Mês/Ano>: R$ <total>`; use mês/ano abreviado em português e duas casas decimais.
- Quatro seções nesta ordem: `### Contas fixas`, `### Dívidas`, `### Assinaturas`, `### Pagas`.
- Contas fixas: colunas `Vencimento | Conta | Valor | Status`; linha `**Total**` ao final.
- Dívidas: colunas `Vencimento | Dívida | Valor | Status`; linha de total.
- Assinaturas: colunas `Vencimento | Assinatura | Valor | Status`; linha de total. Não inclua a coluna `Sai de`.
- Pagas: colunas `Data | Item | Valor | Status`; linha de total.
- Use `⚠️ pendente` nas pendentes e `✅ pago` nas pagas. Valores em reais no padrão brasileiro, com duas casas.
- O total do título considera apenas pendentes. Pagos aparecem somente em Pagas.
- Assinaturas cobradas no cartão aparecem na tabela Assinaturas, mas ficam fora do total do título porque só entram na fatura seguinte.
- Não adicione saldos, projeções, análise de limite ou texto extra sem pedido.

## Verificação

- Recalcule cada tabela e confira se cada item aparece uma única vez.
- Confirme: título = total de Contas fixas + total de Dívidas + assinaturas pendentes debitadas na conta.
- Verifique se toda fatura de cartão está em Dívidas e se nenhuma assinatura de cartão entrou no título.
- Confirme que Assinaturas não tem coluna `Sai de`.
- Confira status e datas contra o ledger; item pago não pode ficar pendente nem entrar no título.
- Garanta quatro seções na ordem correta e valores com duas casas decimais.
