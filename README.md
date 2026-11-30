# Projetos – CyberDesk e ServerPulse

Um único app Flask que serve os dois sistemas:

| Rota | Sistema |
|---|---|
| `/` | Página inicial com os dois botões |
| `/cyberdesk/` | CyberDesk – gestão de incidentes (dados no navegador) |
| `/serverpulse/` | ServerPulse – dashboard de monitoramento (API em `/api/*`) |

## Rodar local
```
pip install -r requirements.txt
python app.py        # http://localhost:5000
```

## Railway
Deploy direto do repositório. O `Procfile` sobe com gunicorn na porta `$PORT`.
