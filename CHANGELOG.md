# Changelog

## 0.9.0

### Adicionado

- adiciona --version sem abrir o banco

### Documentação

- registra divergências de saída da 0.8.0

## 0.8.1

### Corrigido

- protege leitura do ledger e padroniza flags da CLI

## 0.8.0

### Adicionado

- integra patrimônio e snapshots da RFC-013
- integra fechamento e registro da RFC-014
- integra runway e custo fixo da RFC-015

### Documentação

- alinha READMEs, ajuda e skills ao desenho novo

## 0.7.0

### Adicionado

- adiciona envelopes e varredura ao budget
- integra provisões do SDK na CLI
- integra plano de dívida na CLI
- integra cobertura e meta na CLI

## 0.6.0

### Adicionado

- acrescenta --with-balance pela ordem do razão
- registra a data real em recurring e forecast
- adiciona update e remove empilhados no step 03
- adiciona categorias customizadas ao catálogo

### Alterado

- muda o alerta `card_usage` do overview para acima de 80% do limite

## 0.5.0

### Adicionado

- embarca skills e aplica as regras de gasto

## 0.4.3

### Corrigido

- honra --basis no bloco de tetos

## 0.4.2

### Corrigido

- aplica a revisão 3 da RFC-008 e da RFC-018

## 0.4.1

### Corrigido

- aplica a revisão 2 das RFC-008 e RFC-018

## 0.4.0

### Adicionado

- desconta dívida e reserva acima do balde no limite diário
- mostra o limite líquido com --net e as dívidas em --items
- grava o teto por categoria
- mostra o consumo do teto por categoria no ciclo
- expõe o teto em overview e division daily

## 0.3.1

### Corrigido

- abre o ciclo na data do salário e restringe a faixa ao caixa
- prioriza salário real e trata pagamento futuro como compromisso

## 0.3.0

### Adicionado

- adiciona limite diário da faixa geral

## 0.2.2

### Adicionado

- calcula o limite diário da faixa geral

## 0.2.1

### Corrigido

- usa a fatura com vencimento no mês

## 0.2.0

### Adicionado

- recorta campos, datas e quantidade
- omite o dia sem evento e aceita data final
- lista o uso e a fatura junto do cartão
- responde o mês numa chamada
- marca o envelope v1

### Documentação

- descreve a leitura curta do mês

## 0.1.0

### Adicionado

- exporta o razão no JSON do frontend
- calcula a versão e o changelog

### Documentação

- descreve o export na skill

## 0.0.3

## 0.0.2

## 0.0.1
