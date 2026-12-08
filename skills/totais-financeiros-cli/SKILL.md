---
name: Totais financeiros no CLI
description: Use esta skill ao consultar dívidas ou despesas no financeiro-cli e
  precisar apresentar totais. Prefira os resumos calculados pelo CLI a somas
  manuais, sem alterar a saída padrão.
---

## Procedimento
1. Consulte a lista com `financeiro debt list --month <mês> --year <ano> --json=v1` ou, para despesas, o comando de listagem adequado com `--json=v1`. Preserve as opções e a saída padrão existentes.
2. Se a resposta precisar de totais e o CLI oferecer resumo opt-in, acrescente `--summary` e use os totais que ele retornar; não some linhas com Python.
3. Se o CLI ainda não expuser os totais, não invente nem calcule manualmente. Informe que o resumo não está disponível e proponha expor o cálculo já existente no CLI, mantendo o formato padrão intacto.
4. Antes de qualquer mudança de código, siga o fluxo de desenvolvimento do perfil e obtenha aprovação explícita. Não delegue ao SWE sem aprovação explícita do usuário.

## Resultado e conferência
Responda em português, de forma curta e direta, com valores em reais. Preserve a lista e seu formato quando o resumo for solicitado; mostre os totais fornecidos pelo CLI. Confira se o período e os totais correspondem à consulta e se o uso de `--summary` não alterou a saída padrão.
