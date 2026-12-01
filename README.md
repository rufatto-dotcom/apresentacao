# Site de exemplo

Landing page de demonstração para apresentar a clientes. Os arquivos do site ficam em `site/`
(`index.html`, `style.css` e as imagens em `site/img/`); o `app.py` só serve essa pasta.

## Rodar local
```
pip install -r requirements.txt
python app.py        # http://localhost:5000
```

## Contato
No fim do `site/index.html`, preencha `const CONTATO = { whatsapp: "", email: "" }`
para ativar os botões de WhatsApp e e-mail.

## Railway
Deploy direto do repositório. O `Procfile` sobe com gunicorn na porta `$PORT`.
