# Projetos – CyberDesk e ServerPulse

Um único app Flask que serve o site de exemplo e os dois sistemas:

| Rota | Sistema |
|---|---|
| `/` | Site de exemplo (landing page de demonstração, arquivos em `site/`) |
| `/projetos/` | Página com os dois botões do trabalho da faculdade |
| `/cyberdesk/` | CyberDesk – gestão de incidentes (dados no navegador) |
| `/serverpulse/` | ServerPulse – dashboard de monitoramento (API em `/api/*`) |

## Rodar local
```
pip install -r requirements.txt
python app.py        # http://localhost:5000
```

## Railway
Deploy direto do repositório. O `Procfile` sobe com gunicorn na porta `$PORT`.
