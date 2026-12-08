---
name: financeiro-cli setup
description: Instala e configura o financeiro-cli com binário linux-x64, symlink
  global e FINANCEIRO_FILE persistente apontando para o ledger SQLite real. Use
  ao preparar um novo perfil ou restabelecer o ambiente após extrair os dados
  financeiros.
---

# Configuração do financeiro-cli

## Procedimento

1. **Prepare os dados.** Extraia o pacote financeiro para a pasta principal do perfil e preserve backups e arquivos auxiliares. Antes de qualquer escrita, valide o banco real com `sqlite3 <caminho-do-banco> 'PRAGMA integrity_check;'` e confirme que o resultado é `ok`; isso evita operar sobre um arquivo corrompido. Se já existir cópia anterior do mesmo pacote, substitua-a de forma consciente.
2. **Instale o binário.** Crie `bin/` e `~/.local/bin`, baixe o artefato linux-x64 do release com `curl -fL <url-do-release> -o bin/financeiro-linux-x64`, aplique `chmod +x` e crie o link com `ln -sf "$PWD/bin/financeiro-linux-x64" ~/.local/bin/financeiro`. Confirme que `~/.local/bin` está no `PATH` e que `financeiro --version` responde, porque o link não funciona se o diretório não for pesquisável.
3. **Persista o banco.** Exporte `FINANCEIRO_FILE` com o caminho absoluto do SQLite real em `~/.bashrc` e em `~/.bash_profile`, por exemplo com `printf '\nexport FINANCEIRO_FILE=%s\n' '<caminho-absoluto>' >> ~/.bashrc` e o equivalente no profile. Faça nos dois arquivos porque shells de login e interativos podem carregar apenas um deles.
4. **Use sempre shell de login.** Invoque o CLI como `bash -lc 'financeiro <comando>'`. Sem `FINANCEIRO_FILE`, o CLI cria silenciosamente um `financeiro.sqlite` vazio no diretório atual em vez de falhar, o que contamina o ambiente.
5. **Limpe artefatos de teste.** Procure `financeiro.sqlite` fora do caminho configurado com `find <pasta> -name financeiro.sqlite -not -path '<banco-real>'`; confirme que o arquivo não contém o ledger real e apague apenas os vazios. Nunca apague o banco apontado por `FINANCEIRO_FILE` nem os backups.
6. **Valide antes de usar.** Execute `bash -lc 'financeiro balance'` e confira que o número de lançamentos e os saldos correspondem ao ledger; se aparecer banco vazio ou zero lançamentos, interrompa e corrija a variável de ambiente.
7. **Documente.** Registre em `AGENTS.md` o caminho do binário, o link, a variável exportada e o caminho do banco, para que as próximas sessões não repitam a configuração.

## Regras
- Faça os testes iniciais somente leitura e confirme com o usuário antes de qualquer gravação no ledger.
- Use sempre caminho absoluto em `FINANCEIRO_FILE`; caminhos relativos quebram quando o diretório de trabalho muda.
- Não considere a instalação concluída só porque o binário executa: o teste válido é a leitura do ledger correto.

## Resultado esperado
O usuário quer o CLI instalado globalmente, com `FINANCEIRO_FILE` persistente entre sessões apontando para o ledger real, sem bancos vazios espalhados, com backups intactos e o setup documentado. Responda em português, de forma curta e direta, informando a versão do binário, o caminho do link, o caminho do banco, o resultado do teste de saldo e as limpezas realizadas.

## Verificação
- `command -v financeiro` retorna o link em `~/.local/bin`.
- `bash -lc 'echo $FINANCEIRO_FILE'` retorna o caminho absoluto do banco real.
- `bash -lc 'financeiro balance'` lê o ledger esperado, sem zeros inesperados.
- `sqlite3 <caminho-do-banco> 'PRAGMA integrity_check;'` retorna `ok`.
- Uma busca por `financeiro.sqlite` fora do caminho configurado não encontra sobras vazias.
- `AGENTS.md` contém o registro do setup.
