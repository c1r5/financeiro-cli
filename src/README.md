# src

Entrada do processo e a fronteira com o `financeiro-sdk`. O agente chama o binário. Estes arquivos explicam de onde saem o id, a data, o storage e a conversão dos objetos que o CLI grava e lê.

## Sumário

- `main.ts` lê `process.argv` a partir do terceiro item e encerra com o código de `run`.
- `help.ts` guarda o manual e recorta o uso de um comando.
- `model.ts` define os objetos em português usados pelo JSON do CLI e pela importação e exportação.
- `storage.ts` abre o SQLite pelo `financeiro-sdk` e copia o banco 0.4.3 antes da migração.
- `settings.ts` converte a configuração plana do CLI para o objeto do SDK e valida a divisão.
- `categories/labels.ts` guarda as categorias em português e a tradução para os slugs em inglês do SDK.
- `categories/catalog.ts` lê o catálogo do SDK e valida slug, rótulo e fluxo nas escritas de categoria.
- `system-clock.ts` fornece o instante ISO e a data civil local.
- `uuid-generator.ts` gera o id de cada registro novo.

## Operações

`main.ts` não interpreta flag. Toda a linha de comando passa por `src/cli/run.ts`.

`usage` em `help.ts` ignora `--help`, `-h`, `--json` e o par `--file`. Sem comando, devolve o manual inteiro. Com comando, devolve as linhas daquele comando. Comando desconhecido também devolve o manual inteiro, e a saída continua 0 porque a ajuda não executa nada. `--version`, `-V` e `version` são tratados antes de qualquer abertura do storage e imprimem a versão do `package.json`.

`SystemClock.today()` é a data civil do fuso da máquina, no formato `YYYY-MM-DD`. `now()` é o instante usado em `createdAt`. Projeção, fatura e recorrência usam esse hoje. Não há flag para fixar a data.

`UuidGenerator` cria um id por registro. A chave de idempotência não substitui o id. Ela faz a segunda chamada devolver o id da primeira.

O `financeiro-sdk` é o dono da persistência, do esquema, das migrações e das regras financeiras. Conta vira `checking` ou `savings` lá dentro. Lançamento vira `income`, `expense` ou `transfer`. O CLI continua falando `checking`, `savings`, `income`, `expense` e `transfer`, e traduz as categorias em português para os slugs em inglês do SDK na escrita e de volta na leitura.

`openStorage` em `storage.ts` usa `openSqliteStorage` do SDK. Quando o arquivo existente ainda está numa versão anterior do esquema, ele copia o arquivo para `.bak-v18-<data>` antes de a migração rodar. O comando recebe o `Storage` aberto e usa os repositórios do SDK (`ledger`, `settings`, `cards`, `recurrings`, `forecasts`, `budgets`, `funds`, `reserves`, `networth`, `networthSnapshots`, `closes`, `rollovers`, `debtPlans`, `categories` e `idempotency`).

O modelo em `model.ts` é o formato de `data` nas listas. Campo opcional ausente sai `null` no JSON de conta, previsão e recorrência. A importação lê e grava o JSON versão 18 em português, e a exportação continua nesse formato.
