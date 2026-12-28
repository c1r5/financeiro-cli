---
name: Conciliação de limite de cartão
description: Concilia o limite disponível do cartão mostrado no app com o limite
  usado no ledger. Use quando o disponível divergir do calculado pelo
  financeiro, registrando a compra faltante em `outros` e conferindo fatura
  e limite.
---

## Procedimento

1. **Fixe a fonte e o cartão.** Trabalhe com o `financeiro` usando o `FINANCEIRO_FILE` já configurado; não rode sem ele nem aponte para outro caminho. Identifique o cartão e o limite disponível informado pelo app. *Regra:* concilie o cartão afetado, não a conta; saldo de conta não substitui limite de cartão.
2. **Leia o estado real do ledger.** Rode `bash -lc 'financeiro overview --month YYYY-MM --json=v1'` para o mês da compra/fatura e obtenha limite total, limite usado e fatura do cartão. Complemente com `financeiro list --json=v1` e `financeiro forecast list --json=v1` se algum campo não vier no overview. *Regra:* use centavos exatos e o mês correto; arredondar impede fechar com o app.
3. **Calcule a divergência.** `disponivel_ledger = limite_total - limite_usado`; `diferenca = disponivel_ledger - disponivel_app`.
   - `diferenca > 0`: existe compra no cartão não lançada.
   - `diferenca = 0`: está conciliado; não grave nada.
   - `diferenca < 0`: o ledger tem mais usado que o app; não lance compra negativa, investigue pagamento, estorno ou atraso do app.
   *Regra:* calcule contra o limite total, não copie o valor da última compra; usar o valor informado sem calcular duplica ou deixa o limite errado.
4. **Procure duplicidade antes de gravar.** Busque em `financeiro list` por valor, data e cartão. *Regra:* se a diferença já existir como compra, não repita; corrija o lançamento existente, porque duplicar estoura o limite.
5. **Defina a data.** Use a data que o app associa à compra; se não houver, use a data da última transação do mesmo ciclo/fatura e informe que foi assumida. *Regra:* não use a data de hoje por padrão, porque a fatura é fechada por data e o valor cairia no mês errado.
6. **Faça backup antes da escrita.** Execute `cp -- "$FINANCEIRO_FILE" "$FINANCEIRO_FILE.bak-pre-cartao-AAAA-MM-DD-HHMM"`. *Regra:* não grave sem backup, pois a alteração precisa ser reversível.
7. **Confirme o lançamento.** Mostre cartão, valor da diferença, data, descrição genérica e categoria `outros`; peça confirmação. *Regra:* não invente estabelecimento nem categoria; use uma descrição genérica como `Compra cartão` mais o apelido curto do cartão, porque o usuário pode lembrar depois e renomear.
8. **Grave.** Use `bash -lc 'financeiro card purchase --card <id> --amount <cents> --date YYYY-MM-DD --description <texto> --category outros --idempotency-key <key> --json=v1'`, com a categoria `outros` de `category list` e o valor exato. Não edite o SQLite à mão. *Regra:* não lance como despesa paga, Pix/débito, transferência ou pagamento de fatura; compra no cartão não sai do caixa agora, e lançar como caixa derruba o limite diário indevidamente.
9. **Confira depois.** Releia o overview e a lista. Verifique: `limite_usado_novo = limite_usado_anterior + diferenca`; `disponivel_novo = disponivel_app`; a fatura aumentou exatamente a diferença; o saldo das contas e o limite diário dos 70% não mudaram. *Regra:* se não fechar no centavo, restaure o backup e investigue; não faça ajuste compensatório.
10. **Reporte.** Exiba uma tabela curta com data, item, cartão, categoria e valor. Informe a fatura nova, o limite usado e o disponível livre. Avise que a descrição pode ser trocada quando o usuário lembrar o que era. *Regra:* a compra no cartão já compromete limite e fatura; não a conte de novo como gasto geral. A fatura entra nos 20% uma única vez, quando for paga.

## Como o usuário quer o resultado

- Resposta curta, em português, direta, sem explicação longa.
- Tabela Markdown do lançamento e, abaixo, bullets com fatura, limite usado, limite livre e caminho do backup.
- Deixe claro quando caixa e limite diário não mudaram.
- Se a descrição for genérica, ofereça renomear quando o usuário lembrar, sem cobrar o detalhe.
- Não use nome de estabelecimento, marca ou categoria inventada para preencher a lacuna.

## Como verificar

- [ ] A diferença foi calculada em centavos contra o limite total, não contra a última compra.
- [ ] Não havia lançamento duplicado com o mesmo valor, data e cartão.
- [ ] O backup foi criado antes da escrita.
- [ ] O lançamento usa a categoria `outros` e descrição genérica.
- [ ] O disponível novo do ledger é igual ao disponível do app.
- [ ] A fatura subiu exatamente o valor da diferença.
- [ ] Saldo das contas e limite diário dos 70% permaneceram iguais.
- [ ] A resposta final mostra fatura, limite usado e limite livre.
