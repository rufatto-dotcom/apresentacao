# Projetos – CyberDesk e ServerPulse

Um único app Flask que serve os dois sistemas:

| Rota | Sistema |
|---|---|
| `/` | Página inicial com os dois botões |
| `/cyberdesk/` | CyberDesk – host de eventos: NDJSON lido por offset e consolidado em SQLite |
| `/serverpulse/` | ServerPulse – dashboard de monitoramento (API em `/api/*`) |

## Rodar local
```
pip install -r requirements.txt
python app.py        # http://localhost:5000
```

## Railway
Deploy direto do repositório. O `Procfile` sobe com gunicorn na porta `$PORT`.

## CyberDesk: como funciona

Projeto acadêmico para demonstrar uma arquitetura de coleta de eventos. Servidores e eventos são fictícios;
o caminho dos dados é real.

1. **Cliente** (`cyberdesk/cliente.py`): cada servidor gera eventos e envia lotes em **NDJSON**
   (um JSON por linha) para `POST /cyberdesk/api/ingest/<servidor>`.
2. **Recebimento** (`host.receber`): o host só anexa o lote ao arquivo do servidor,
   `data/cyberdesk/ndjson/<servidor>.ndjson`. Cadastrar um servidor cria esse arquivo.
3. **Ingestor** (`host.ler_servidor`): a cada 5 s, para cada servidor, faz `seek(offset)`,
   lê até o último `\n` completo, valida as linhas e grava eventos + novo offset na mesma transação.
4. **SQLite** (`data/cyberdesk/cyberdesk.db`): tabelas `servidores` (endereço, caminho do NDJSON, offset),
   `configuracoes`, `leituras`, `eventos` e a view `v_servidores` (atraso e status).
5. **Interface** (`cyberdesk/web/`): visão geral, servidores, eventos, console SQL somente leitura e
   uma página explicando a arquitetura.

Na inicialização, o host gera 14 dias de histórico (cerca de 20 mil eventos) escrevendo nos arquivos e
lendo-os por offset. Depois, clientes simulados continuam enviando eventos. O banco é recriado a cada deploy.

Enviar um lote de um cliente "de fora":
```
python -m cyberdesk.cliente --host https://SEU-DOMINIO --servidor web-prod-01 -n 5
```
