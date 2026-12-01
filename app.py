"""Site de exemplo: serve os arquivos estaticos da pasta site/.

Rodar:  pip install -r requirements.txt && python app.py
Abrir:  http://localhost:5000
"""
import os

from flask import Flask, send_from_directory

SITE = os.path.join(os.path.dirname(os.path.abspath(__file__)), "site")

app = Flask(__name__, static_folder=SITE, static_url_path="")


@app.get("/")
def home():
    return send_from_directory(SITE, "index.html")


@app.errorhandler(404)
def nao_encontrado(_):
    return send_from_directory(SITE, "index.html"), 404


if __name__ == "__main__":
    app.run(host="0.0.0.0", port=int(os.environ.get("PORT", 5000)))
