"""Apresentacao: um unico app que serve os dois sistemas.

  /              -> site de exemplo (landing page de demonstracao)
  /projetos/     -> pagina com os dois botoes (trabalho da faculdade)
  /cyberdesk/    -> CyberDesk (front-end estatico, dados no localStorage)
  /serverpulse/  -> ServerPulse (dashboard + API em /api/*)

Rodar:  pip install -r requirements.txt && python app.py
Abrir:  http://localhost:5000
Hoje usa SQLite (arquivo unico). A tabela `metrics` ja e modelada como serie
temporal, entao a troca por TimescaleDB/InfluxDB mexe so nas funcoes de banco.
"""
import math, os, random, socket, sqlite3, threading, time
from datetime import datetime, timedelta
import psutil
from flask import Flask, jsonify, request, send_from_directory

DB = os.environ.get("SP_DB", "serverpulse.db")
INTERVALO = int(os.environ.get("SP_INTERVALO", "60"))  # segundos entre coletas
HERE = os.path.dirname(os.path.abspath(__file__))
LIMITES = {"cpu": 85, "mem": 90, "disk": 90, "lat": 300}
# servidor simulado: (hora de pico, cpu base)
SIM = {"web-01": (14, 35), "api-01": (10, 45), "db-01": (3, 28)}
LOCAL = "local-" + socket.gethostname()

app = Flask(__name__)
_lock = threading.Lock()
_net = {"t": time.time(), "c": psutil.net_io_counters()}


def conn():
    c = sqlite3.connect(DB)
    c.row_factory = sqlite3.Row
    return c


def init():
    with conn() as c:
        c.executescript("""
        CREATE TABLE IF NOT EXISTS metrics(ts TEXT, server TEXT, cpu REAL, mem REAL, disk REAL,
            lat REAL, net_in REAL, net_out REAL, up INTEGER);
        CREATE INDEX IF NOT EXISTS ix_metrics ON metrics(server, ts);
        CREATE TABLE IF NOT EXISTS events(ts TEXT, server TEXT, nivel TEXT, msg TEXT);
        """)
        if c.execute("SELECT COUNT(*) FROM metrics").fetchone()[0] == 0:
            seed(c)


def amostra_sim(server, ts):
    pico, base = SIM[server]
    h = ts.hour + ts.minute / 60
    carga = math.exp(-((h - pico) ** 2) / 14)
    r = random.gauss
    mem = (40 + (h % 8) * 5) if server == "api-01" else 50 + 18 * carga  # api-01 simula vazamento
    lat = 40 + 180 * carga ** 2 + abs(r(0, 10))
    if random.random() < 0.02:
        lat += 300
    return dict(ts=ts.strftime("%Y-%m-%d %H:%M:%S"), server=server,
                cpu=min(100, max(1, base + 45 * carga + r(0, 4))), mem=min(99, mem + r(0, 1.5)),
                disk=62 + h * 0.08, lat=lat, net_in=100 + 900 * carga + abs(r(0, 30)),
                net_out=60 + 500 * carga + abs(r(0, 20)),
                up=0 if (server == "web-01" and random.random() < 0.006) else 1)


def amostra_local():
    global _net
    agora, io = time.time(), psutil.net_io_counters()
    dt = max(agora - _net["t"], 1)
    kb_in, kb_out = (io.bytes_recv - _net["c"].bytes_recv) / 1024 / dt, (io.bytes_sent - _net["c"].bytes_sent) / 1024 / dt
    _net = {"t": agora, "c": io}
    try:
        t0 = time.time()
        socket.create_connection(("1.1.1.1", 53), timeout=1).close()
        lat = (time.time() - t0) * 1000
    except OSError:
        lat = None
    return dict(ts=datetime.now().strftime("%Y-%m-%d %H:%M:%S"), server=LOCAL, cpu=psutil.cpu_percent(),
                mem=psutil.virtual_memory().percent, disk=psutil.disk_usage("/").percent,
                lat=lat, net_in=kb_in, net_out=kb_out, up=1)


def inserir(c, m):
    c.execute("INSERT INTO metrics VALUES(:ts,:server,:cpu,:mem,:disk,:lat,:net_in,:net_out,:up)", m)
    if not m["up"]:
        c.execute("INSERT INTO events VALUES(?,?,?,?)", (m["ts"], m["server"], "critico", "Servidor indisponivel"))
    for k, lim in LIMITES.items():
        if m.get(k) is not None and m[k] > lim:
            c.execute("INSERT INTO events VALUES(?,?,?,?)",
                      (m["ts"], m["server"], "alerta", f"{k.upper()} acima de {lim} ({m[k]:.0f})"))


def seed(c):
    agora = datetime.now().replace(second=0, microsecond=0)
    for i in range(24 * 3600 // INTERVALO, 0, -1):
        for s in SIM:
            inserir(c, amostra_sim(s, agora - timedelta(seconds=i * INTERVALO)))


def coletor():
    while True:
        with _lock, conn() as c:
            for s in SIM:
                inserir(c, amostra_sim(s, datetime.now()))
            inserir(c, amostra_local())
        time.sleep(INTERVALO)


def desde(horas):
    return (datetime.now() - timedelta(hours=horas)).strftime("%Y-%m-%d %H:%M:%S")


def consulta(sql, *args):
    with conn() as c:
        return [dict(r) for r in c.execute(sql, args).fetchall()]


@app.get("/")
def home():
    return send_from_directory(os.path.join(HERE, "site"), "index.html")


@app.get("/site/<path:arquivo>")
def site(arquivo):
    return send_from_directory(os.path.join(HERE, "site"), arquivo)


@app.get("/projetos/")
def projetos():
    return send_from_directory(HERE, "projetos.html")


@app.get("/serverpulse/")
@app.get("/serverpulse/<path:arquivo>")
def serverpulse(arquivo="dashboard.html"):
    return send_from_directory(os.path.join(HERE, "serverpulse"), arquivo)


@app.get("/cyberdesk/")
@app.get("/cyberdesk/<path:arquivo>")
def cyberdesk(arquivo="index.html"):
    return send_from_directory(os.path.join(HERE, "cyberdesk"), arquivo)


@app.post("/api/ingest")
def ingest():
    """Agentes externos enviam metricas aqui (usado quando rodar na Railway)."""
    d = request.get_json(force=True)
    m = {k: d.get(k) for k in ("server", "cpu", "mem", "disk", "lat", "net_in", "net_out")}
    m["ts"] = d.get("ts") or datetime.now().strftime("%Y-%m-%d %H:%M:%S")
    m["up"] = int(d.get("up", 1))
    with _lock, conn() as c:
        inserir(c, m)
    return jsonify(ok=True), 201


@app.get("/api/servers")
def servers():
    return jsonify(consulta("""SELECT m.* FROM metrics m JOIN
        (SELECT server, MAX(ts) t FROM metrics GROUP BY server) u ON m.server=u.server AND m.ts=u.t
        ORDER BY m.server"""))


@app.get("/api/kpis")
def kpis():
    h = float(request.args.get("horas", 24))
    r = consulta("""SELECT ROUND(100.0*AVG(up),2) disponibilidade, ROUND(AVG(lat),1) latencia_media,
        ROUND(AVG(cpu),1) cpu_media, ROUND(AVG(mem),1) mem_media, ROUND(AVG(disk),1) disco_medio,
        SUM(1-up) amostras_off FROM metrics WHERE ts>=?""", desde(h))[0]
    r["indisponibilidade_min"] = round((r.pop("amostras_off") or 0) * INTERVALO / 60, 1)
    r["alertas"] = consulta("SELECT COUNT(*) n FROM events WHERE ts>=?", desde(h))[0]["n"]
    return jsonify(r)


@app.get("/api/queries/top-cpu")
def top_cpu():
    return jsonify(consulta("""SELECT server, ROUND(AVG(cpu),1) media, ROUND(MAX(cpu),1) maximo
        FROM metrics WHERE ts>=? GROUP BY server ORDER BY media DESC""", desde(float(request.args.get("horas", 24)))))


@app.get("/api/queries/horarios-pico")
def pico():
    return jsonify(consulta("""SELECT strftime('%H',ts) hora, ROUND(AVG(cpu),1) cpu, ROUND(AVG(net_in),0) trafego_in
        FROM metrics WHERE ts>=? GROUP BY hora ORDER BY hora""", desde(float(request.args.get("horas", 24)))))


@app.get("/api/queries/alertas")
def alertas():
    return jsonify(consulta("""SELECT server, COUNT(*) alertas FROM events WHERE ts>=?
        GROUP BY server ORDER BY alertas DESC""", desde(float(request.args.get("horas", 24)))))


@app.get("/api/queries/memoria/<server>")
def memoria(server):
    return jsonify(consulta("""SELECT strftime('%d/%m %H:00',ts) hora, ROUND(AVG(mem),1) mem FROM metrics
        WHERE server=? AND ts>=? GROUP BY hora ORDER BY MIN(ts)""", server, desde(float(request.args.get("horas", 24)))))


@app.get("/api/events")
def eventos():
    return jsonify(consulta("SELECT * FROM events ORDER BY ts DESC LIMIT ?", int(request.args.get("n", 15))))


init()
threading.Thread(target=coletor, daemon=True).start()

if __name__ == "__main__":
    app.run(host="0.0.0.0", port=int(os.environ.get("PORT", 5000)))