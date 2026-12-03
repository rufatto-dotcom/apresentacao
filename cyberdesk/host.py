"""Host CyberDesk: recebe NDJSON dos clientes, le por offset e consolida no SQLite.

Fluxo de um evento
------------------
  cliente (servidor monitorado)
     | POST /cyberdesk/api/ingest/<hostname>      corpo: NDJSON (1 JSON por linha)
     v
  receber()      -> anexa as linhas ao arquivo do servidor:  ndjson/<hostname>.ndjson
     |              (append-only; o recebimento NAO toca no banco)
     v
  ingestor       -> a cada N segundos, para cada servidor cadastrado:
     |              abre o arquivo, faz seek(offset salvo), le ate o fim (com limite),
     |              processa so linhas completas e grava eventos + novo offset
     |              na MESMA transacao do SQLite
     v
  SQLite         -> servidores (endereco, caminho do NDJSON, offset), configuracoes,
                    eventos, leituras  <- e isto que o painel e a tela de banco consultam

Por ser um projeto academico, os clientes sao simulados dentro deste mesmo processo
(thread `simulador`), mas usam a mesma funcao `receber()` que a rota HTTP usa.
"""
import json
import os
import re
import sqlite3
import threading
import time
from datetime import datetime, timedelta, timezone

from flask import Blueprint, abort, jsonify, request, send_from_directory

from . import mock
from .cliente import CATALOGO, SEVERIDADES, Cliente, VERSAO_ATUAL

AQUI = os.path.dirname(os.path.abspath(__file__))
DADOS = os.environ.get("CD_DADOS", os.path.join(os.path.dirname(AQUI), "data", "cyberdesk"))
DB = os.path.join(DADOS, "cyberdesk.db")
PASTA_NDJSON = os.path.join(DADOS, "ndjson")
WEB = os.path.join(AQUI, "web")

CONFIG_PADRAO = {
    "intervalo_leitura_s": ("5", "Segundos entre dois ciclos do ingestor"),
    "max_bytes_por_ciclo": ("32768", "Maximo de bytes lidos de cada arquivo por ciclo"),
    "limite_sem_sinal_min": ("30", "Minutos sem dados novos para marcar o servidor como sem sinal"),
    "limite_atraso_bytes": ("65536", "Bytes pendentes a partir dos quais o servidor aparece como atrasado"),
    "retencao_eventos_dias": ("15", "Eventos mais antigos que isso sao apagados"),
    "retencao_leituras_dias": ("3", "Registros de leitura mais antigos que isso sao apagados"),
    "versao_cliente_minima": ("2.2.0", "Versao minima aceita do cliente"),
    "protocolo_ndjson": ("1", "Versao do formato de linha esperado"),
}

ESQUEMA = """
PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS servidores (
    id                    INTEGER PRIMARY KEY,
    hostname              TEXT NOT NULL UNIQUE,
    endereco              TEXT NOT NULL,            -- ip:porta do cliente
    ambiente              TEXT NOT NULL,
    funcao                TEXT NOT NULL,
    so                    TEXT NOT NULL,
    versao_cliente        TEXT,                     -- ultima versao vista nas linhas
    arquivo_ndjson        TEXT NOT NULL,            -- onde o host guarda o que o cliente envia
    offset_bytes          INTEGER NOT NULL DEFAULT 0,  -- ate onde o arquivo ja foi lido
    tamanho_bytes         INTEGER NOT NULL DEFAULT 0,  -- tamanho visto no ultimo ciclo
    linhas_lidas          INTEGER NOT NULL DEFAULT 0,
    leitura_ativa         INTEGER NOT NULL DEFAULT 1,
    cadastrado_em         TEXT NOT NULL,
    ultima_leitura        TEXT,
    arquivo_modificado_em TEXT,
    ultimo_evento         TEXT
);

CREATE TABLE IF NOT EXISTS eventos (
    id            INTEGER PRIMARY KEY,
    servidor_id   INTEGER NOT NULL REFERENCES servidores(id),
    ts            TEXT NOT NULL,                    -- quando aconteceu no servidor (UTC)
    tipo          TEXT NOT NULL,
    severidade    TEXT NOT NULL,
    origem        TEXT,
    usuario       TEXT,
    mensagem      TEXT,
    seq           INTEGER,                          -- contador do cliente
    offset_linha  INTEGER NOT NULL,                 -- byte onde a linha comeca no NDJSON
    dados         TEXT,                             -- campos extras (JSON)
    lido_em       TEXT NOT NULL                     -- quando o host leu a linha
);
CREATE INDEX IF NOT EXISTS ix_eventos_ts        ON eventos(ts);
CREATE INDEX IF NOT EXISTS ix_eventos_servidor  ON eventos(servidor_id, ts);
CREATE INDEX IF NOT EXISTS ix_eventos_sev       ON eventos(severidade, ts);
CREATE INDEX IF NOT EXISTS ix_eventos_tipo      ON eventos(tipo, ts);

CREATE TABLE IF NOT EXISTS leituras (
    id           INTEGER PRIMARY KEY,
    servidor_id  INTEGER NOT NULL REFERENCES servidores(id),
    inicio       TEXT NOT NULL,
    offset_de    INTEGER NOT NULL,
    offset_ate   INTEGER NOT NULL,
    linhas       INTEGER NOT NULL,
    bytes        INTEGER NOT NULL,
    erros        INTEGER NOT NULL DEFAULT 0,        -- linhas invalidas descartadas
    duracao_ms   REAL NOT NULL
);
CREATE INDEX IF NOT EXISTS ix_leituras_inicio   ON leituras(inicio);
CREATE INDEX IF NOT EXISTS ix_leituras_servidor ON leituras(servidor_id, id);

CREATE TABLE IF NOT EXISTS configuracoes (
    chave     TEXT PRIMARY KEY,
    valor     TEXT NOT NULL,
    descricao TEXT
);

-- visao com o atraso (lag) e o status calculados a partir das configuracoes
CREATE VIEW IF NOT EXISTS v_servidores AS
SELECT s.*,
       s.tamanho_bytes - s.offset_bytes AS lag_bytes,
       CASE
         WHEN s.leitura_ativa = 0 THEN 'pausado'
         WHEN s.arquivo_modificado_em IS NULL
           OR s.arquivo_modificado_em < datetime('now', '-' ||
              (SELECT valor FROM configuracoes WHERE chave = 'limite_sem_sinal_min') || ' minutes')
           THEN 'sem_sinal'
         WHEN s.tamanho_bytes - s.offset_bytes >
              (SELECT CAST(valor AS INTEGER) FROM configuracoes WHERE chave = 'limite_atraso_bytes')
           THEN 'atrasado'
         ELSE 'online'
       END AS status
FROM servidores s;
"""

bp = Blueprint("cyberdesk", __name__, url_prefix="/cyberdesk")
_trava_db = threading.Lock()          # uma escrita por vez no SQLite
_travas_arquivo = {}                  # uma trava por arquivo NDJSON (append concorrente)
_trava_dict = threading.Lock()
_arquivos = {}                        # hostname -> caminho do NDJSON (cache do que esta no SQLite)
_estado = {"pronto": False, "ultimo_ciclo": None, "ciclos": 0, "iniciado_em": None}
_clientes = {}                        # hostname -> Cliente simulado
_clientes_parados = set()


# ------------------------------------------------------------------ utilidades
def utc(dt=None):
    return (dt or datetime.now(timezone.utc)).strftime("%Y-%m-%d %H:%M:%S")


def iso_para_sql(ts):
    """'2026-12-02T14:03:11Z' -> '2026-12-02 14:03:11' (formato que o SQLite entende)."""
    return ts.replace("T", " ").replace("Z", "")[:19]


def conectar(somente_leitura=False):
    if somente_leitura:
        con = sqlite3.connect(f"file:{DB}?mode=ro", uri=True, timeout=5, check_same_thread=False)
        con.execute("PRAGMA query_only = ON")
    else:
        con = sqlite3.connect(DB, timeout=10, check_same_thread=False)
        con.execute("PRAGMA foreign_keys = ON")
    con.row_factory = sqlite3.Row
    return con


def cfg(con, chave):
    return con.execute("SELECT valor FROM configuracoes WHERE chave=?", (chave,)).fetchone()[0]


def linhas(con, sql, *args):
    return [dict(r) for r in con.execute(sql, args).fetchall()]


def trava_do(caminho):
    with _trava_dict:
        return _travas_arquivo.setdefault(caminho, threading.Lock())


# ------------------------------------------------------------------ recebimento
def receber(hostname, corpo: bytes):
    """Anexa um lote NDJSON ao arquivo do servidor. Nao interpreta os eventos:
    so garante que cada linha termina em \\n. Quem valida e o ingestor."""
    caminho = _arquivos.get(hostname)
    if caminho is None:
        con = conectar(True)
        srv = con.execute("SELECT arquivo_ndjson FROM servidores WHERE hostname=?", (hostname,)).fetchone()
        con.close()
        if not srv:
            raise KeyError(hostname)
        caminho = _arquivos[hostname] = srv["arquivo_ndjson"]
    if corpo and not corpo.endswith(b"\n"):
        corpo += b"\n"
    with trava_do(caminho), open(caminho, "ab") as f:
        f.write(corpo)
    return corpo.count(b"\n")


# ------------------------------------------------------------------ ingestor
def ler_servidor(con, srv, agora=None, max_bytes=None):
    """Le o arquivo NDJSON de UM servidor a partir do offset salvo.

    1. compara o tamanho atual do arquivo com o offset (o que falta ler = lag);
    2. seek(offset) e le no maximo `max_bytes`;
    3. corta no ultimo '\\n': uma linha sem quebra pode estar sendo escrita agora
       e fica para o proximo ciclo;
    4. valida cada linha (JSON + campos obrigatorios); linha invalida conta como erro;
    5. grava eventos, novo offset e o registro da leitura numa unica transacao.
       Se algo falhar, nada e gravado e o offset continua onde estava.
    """
    t0 = time.perf_counter()
    agora = agora or utc()
    caminho, offset = srv["arquivo_ndjson"], srv["offset_bytes"]
    try:
        st = os.stat(caminho)
    except FileNotFoundError:
        return None
    tamanho = st.st_size
    modificado = utc(datetime.fromtimestamp(st.st_mtime, timezone.utc))
    if tamanho < offset:            # arquivo recriado/truncado: recomeca do zero
        offset = 0
    if tamanho == offset or not srv["leitura_ativa"]:
        con.execute("UPDATE servidores SET tamanho_bytes=?, arquivo_modificado_em=? WHERE id=?",
                    (tamanho, modificado, srv["id"]))
        return None

    with open(caminho, "rb") as f:
        f.seek(offset)
        bloco = f.read(min(tamanho - offset, max_bytes or 32768))
    fim = bloco.rfind(b"\n")
    if fim < 0:                     # nenhuma linha completa ainda
        return None

    novos, erros, pos = [], 0, offset
    ultima_versao, ultimo_ts = None, None
    for bruta in bloco[:fim + 1].split(b"\n")[:-1]:
        inicio_linha, pos = pos, pos + len(bruta) + 1
        try:
            ev = json.loads(bruta)
            ts = iso_para_sql(ev["ts"])
            tipo, sev = ev["tipo"], ev["sev"]
            if sev not in SEVERIDADES:
                raise ValueError(sev)
        except (ValueError, KeyError, TypeError):
            erros += 1
            continue
        extras = {k: v for k, v in ev.items()
                  if k not in ("v", "ts", "host", "cliente", "seq", "tipo", "sev", "origem", "usuario", "msg")}
        novos.append((srv["id"], ts, tipo, sev, ev.get("origem"), ev.get("usuario"), ev.get("msg"),
                      ev.get("seq"), inicio_linha, json.dumps(extras, ensure_ascii=False) if extras else None,
                      agora))
        ultima_versao = ev.get("cliente") or ultima_versao
        ultimo_ts = ts if (ultimo_ts is None or ts > ultimo_ts) else ultimo_ts
    novo_offset = offset + fim + 1

    con.executemany("""INSERT INTO eventos(servidor_id, ts, tipo, severidade, origem, usuario, mensagem,
                       seq, offset_linha, dados, lido_em) VALUES (?,?,?,?,?,?,?,?,?,?,?)""", novos)
    con.execute("""UPDATE servidores SET offset_bytes=?, tamanho_bytes=?, linhas_lidas=linhas_lidas+?,
                   ultima_leitura=?, arquivo_modificado_em=?,
                   versao_cliente=COALESCE(?, versao_cliente),
                   ultimo_evento=MAX(COALESCE(ultimo_evento, ''), COALESCE(?, ''))
                   WHERE id=?""",
                (novo_offset, tamanho, len(novos) + erros, agora, modificado, ultima_versao, ultimo_ts, srv["id"]))
    con.execute("""INSERT INTO leituras(servidor_id, inicio, offset_de, offset_ate, linhas, bytes, erros, duracao_ms)
                   VALUES (?,?,?,?,?,?,?,?)""",
                (srv["id"], agora, offset, novo_offset, len(novos), novo_offset - offset, erros,
                 round((time.perf_counter() - t0) * 1000, 2)))
    return len(novos)


def ciclo(agora=None):
    """Um ciclo do ingestor: passa por todos os servidores cadastrados."""
    with _trava_db, conectar() as con:
        max_bytes = int(cfg(con, "max_bytes_por_ciclo"))
        total = 0
        for srv in con.execute("SELECT * FROM servidores ORDER BY id").fetchall():
            total += ler_servidor(con, srv, agora, max_bytes) or 0
    _estado["ultimo_ciclo"] = agora or utc()
    _estado["ciclos"] += 1
    return total


def limpeza():
    with _trava_db, conectar() as con:
        d_ev = int(cfg(con, "retencao_eventos_dias"))
        d_le = int(cfg(con, "retencao_leituras_dias"))
        con.execute("DELETE FROM eventos WHERE ts < datetime('now', ?)", (f"-{d_ev} days",))
        con.execute("DELETE FROM leituras WHERE inicio < datetime('now', ?)", (f"-{d_le} days",))


def loop_ingestor():
    n = 0
    while True:
        try:
            ciclo()
            n += 1
            if n % 720 == 0:
                limpeza()
            with conectar(True) as con:
                intervalo = float(cfg(con, "intervalo_leitura_s"))
        except Exception as e:  # o ingestor nunca deve morrer
            print("ingestor:", e)
            intervalo = 5
        time.sleep(intervalo)


# ------------------------------------------------------------------ simulador de clientes
def loop_simulador():
    """Clientes ficticios enviando lotes NDJSON (via receber(), como a rota HTTP)."""
    import random
    rnd = random.Random()
    pesos = {h: p for h, *_x, p in mock.FROTA}
    while True:
        time.sleep(2)
        try:
            for hostname, cli in list(_clientes.items()):
                if hostname in _clientes_parados:
                    continue
                lam = mock.EVENTOS_POR_HORA * pesos.get(hostname, .6) * 20 / 1800  # 20x o ritmo do historico, para a demo
                n = mock._poisson(rnd, lam * mock._intensidade(datetime.now(timezone.utc), cli.funcao))
                if rnd.random() < 0.0008 * pesos.get(hostname, .6) and cli.funcao in ("acesso", "web", "proxy"):
                    ip, alvo = rnd.choice(["203.0.113.45", "198.51.100.42", "192.0.2.81"]), "root"
                    lote = [cli.gerar_evento(tipo="auth.falha", origem=ip, usuario=alvo,
                                             msg=f"Falha de autenticação para '{alvo}'") for _ in range(rnd.randint(8, 20))]
                    lote.append(cli.gerar_evento(tipo="auth.forca_bruta", origem=ip, usuario=alvo))
                    receber(hostname, cli.para_ndjson(lote))
                if n:
                    receber(hostname, cli.para_ndjson([cli.gerar_evento() for _ in range(n)]))
        except Exception as e:
            print("simulador:", e)


# ------------------------------------------------------------------ cadastro
RE_HOST = re.compile(r"^[a-z0-9][a-z0-9-]{2,30}$")
RE_END = re.compile(r"^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3}):(\d{2,5})$")
AMBIENTES = ["producao", "homologacao", "desenvolvimento"]
FUNCOES = ["web", "api", "banco", "cache", "fila", "acesso", "diretorio", "arquivos", "email", "dns",
           "proxy", "aplicacao", "backup", "monitoramento", "ci"]
SISTEMAS = ["Ubuntu 22.04", "Ubuntu 20.04", "Debian 12", "Rocky Linux 9", "Windows Server 2022",
            "Windows Server 2019"]


def cadastrar(con, hostname, endereco, ambiente, funcao, so, versao=VERSAO_ATUAL, quando=None):
    """Cadastrar = criar o arquivo NDJSON vazio + registrar endereco e caminho no SQLite."""
    caminho = os.path.join(PASTA_NDJSON, f"{hostname}.ndjson")
    open(caminho, "ab").close()
    _arquivos[hostname] = caminho
    cur = con.execute("""INSERT INTO servidores(hostname, endereco, ambiente, funcao, so, versao_cliente,
                         arquivo_ndjson, cadastrado_em, arquivo_modificado_em)
                         VALUES (?,?,?,?,?,?,?,?,?)""",
                      (hostname, endereco, ambiente, funcao, so, versao, caminho, quando or utc(), quando or utc()))
    return cur.lastrowid


# ------------------------------------------------------------------ montagem do banco de demonstracao
def montar_demo():
    """Cria o banco, cadastra a frota e reproduz 14 dias de historico: os clientes
    escrevem nos arquivos e o ingestor le por offset, hora a hora, como em producao."""
    import random
    os.makedirs(PASTA_NDJSON, exist_ok=True)
    for nome in os.listdir(PASTA_NDJSON):
        os.remove(os.path.join(PASTA_NDJSON, nome))
    if os.path.exists(DB):
        os.remove(DB)
    rnd = random.Random(42)
    fim = mock.agora()
    inicio = fim - timedelta(days=mock.DIAS_HISTORICO)
    clientes = mock.clientes_da_frota()

    with conectar() as con:
        con.execute("PRAGMA journal_mode = WAL")
        con.executescript(ESQUEMA)
        con.executemany("INSERT INTO configuracoes VALUES (?,?,?)",
                        [(k, v, d) for k, (v, d) in CONFIG_PADRAO.items()])
        for i, (h, end, amb, fun, so, ver, _p) in enumerate(mock.FROTA):
            cadastrar(con, h, end, amb, fun, so, ver, utc(inicio - timedelta(days=30 + i * 3)))

    # historico de cada cliente, ja em ordem de tempo
    pendentes = {}
    for h, *_r, peso in mock.FROTA:
        fim_cli = fim - timedelta(hours=mock.CLIENTE_PARADO.get(h, 0))
        evs = mock.historico(clientes[h], peso, inicio, fim_cli, rnd)
        pendentes[h] = evs
    pausas = {h: fim - timedelta(hours=v) for h, v in mock.LEITURA_PAUSADA.items()}
    pausados = set()

    # linha do tempo: passos de 1 h no passado e de 1 min nas ultimas 2 h
    marcos, t = [], inicio
    while t < fim - timedelta(hours=2):
        t += timedelta(hours=1)
        marcos.append(t)
    while t < fim:
        t += timedelta(minutes=1)
        marcos.append(min(t, fim))
    ponteiros = {h: 0 for h in pendentes}
    for marco in marcos:
        lim = marco.strftime("%Y-%m-%dT%H:%M:%SZ")
        for h, evs in pendentes.items():
            i = ponteiros[h]
            j = i
            while j < len(evs) and evs[j]["ts"] < lim:
                j += 1
            if j > i:
                corpo = clientes[h].para_ndjson(evs[i:j])
                if h == "crm-01" and rnd.random() < 0.08:   # cliente antigo: as vezes corta uma linha
                    corpo += b'{"v":1,"ts":"' + lim.encode() + b'","host":"crm-01","tipo":"auth.fal\n'
                receber(h, corpo)
                ponteiros[h] = j
        for h, quando in pausas.items():
            if h not in pausados and marco >= quando:
                with conectar() as con:
                    con.execute("UPDATE servidores SET leitura_ativa=0 WHERE hostname=?", (h,))
                pausados.add(h)
        # o ingestor le alguns segundos depois do marco
        ciclo(agora=utc(marco + timedelta(seconds=rnd.randint(2, 6))))
    # datas de modificacao coerentes com o ultimo envio de cada cliente
    for h, horas in mock.CLIENTE_PARADO.items():
        p = os.path.join(PASTA_NDJSON, f"{h}.ndjson")
        ts = (fim - timedelta(hours=horas)).timestamp()
        os.utime(p, (ts, ts))
    ciclo()
    _clientes.update(clientes)
    _clientes_parados.update(mock.CLIENTE_PARADO)


def iniciar():
    if _estado["iniciado_em"]:
        return
    _estado["iniciado_em"] = utc()
    t0 = time.time()
    montar_demo()
    _estado["pronto"] = True
    print(f"CyberDesk: banco de demonstracao pronto em {time.time() - t0:.1f}s")
    threading.Thread(target=loop_ingestor, daemon=True, name="ingestor").start()
    threading.Thread(target=loop_simulador, daemon=True, name="simulador").start()


# ------------------------------------------------------------------ paginas
@bp.get("/")
def pagina():
    return send_from_directory(WEB, "index.html")


@bp.get("/web/<path:arquivo>")
def estaticos(arquivo):
    return send_from_directory(WEB, arquivo)


# ------------------------------------------------------------------ API: leitura
JANELAS = {"24h": (24, "%Y-%m-%d %H:00:00", 3600), "7d": (168, None, 21600), "14d": (336, None, 43200)}


def balde_sql(janela):
    horas, fmt, seg = JANELAS[janela]
    if fmt:
        return f"strftime('{fmt}', ts)"
    return f"datetime((CAST(strftime('%s', ts) AS INTEGER) / {seg}) * {seg}, 'unixepoch')"


@bp.get("/api/meta")
def meta():
    return jsonify(severidades=SEVERIDADES, tipos={t: v[0] for t, v in CATALOGO.items()},
                   ambientes=AMBIENTES, funcoes=FUNCOES, sistemas=SISTEMAS, versao_atual=VERSAO_ATUAL,
                   host=_estado)


@bp.get("/api/visao")
def visao():
    janela = request.args.get("janela", "24h")
    if janela not in JANELAS:
        abort(400)
    horas = JANELAS[janela][0]
    desde = f"-{horas} hours"
    with conectar(True) as con:
        status = linhas(con, "SELECT status, COUNT(*) n FROM v_servidores GROUP BY status")
        k = con.execute(f"""SELECT COUNT(*) eventos,
                   SUM(severidade='critica') criticos, SUM(severidade='alta') altos
                   FROM eventos WHERE ts >= datetime('now', ?)""", (desde,)).fetchone()
        lag = con.execute("SELECT SUM(lag_bytes) b, SUM(lag_bytes > 0) n FROM v_servidores").fetchone()
        ing = con.execute("""SELECT COALESCE(SUM(linhas),0) l, COALESCE(SUM(erros),0) e, COUNT(*) leituras
                   FROM leituras WHERE inicio >= datetime('now','-5 minutes')""").fetchone()
        erros24 = con.execute("SELECT COALESCE(SUM(erros),0) FROM leituras WHERE inicio >= datetime('now','-24 hours')").fetchone()[0]
        b = balde_sql(janela)
        serie = linhas(con, f"""SELECT {b} balde, severidade, COUNT(*) n FROM eventos
                   WHERE ts >= datetime('now', ?) GROUP BY balde, severidade ORDER BY balde""", desde)
        por_tipo = linhas(con, """SELECT tipo, severidade, COUNT(*) n FROM eventos
                   WHERE ts >= datetime('now', ?) GROUP BY tipo ORDER BY n DESC""", desde)
        top = linhas(con, """SELECT s.id, s.hostname, s.funcao, COUNT(*) n,
                   SUM(e.severidade IN ('critica','alta')) graves
                   FROM eventos e JOIN servidores s ON s.id = e.servidor_id
                   WHERE e.ts >= datetime('now', ?) GROUP BY s.id ORDER BY graves DESC, n DESC LIMIT 8""", desde)
        origens = linhas(con, """SELECT origem, COUNT(*) n, COUNT(DISTINCT servidor_id) servidores
                   FROM eventos WHERE ts >= datetime('now', ?) AND tipo IN ('auth.falha','auth.forca_bruta','rede.varredura','web.sqli','web.xss')
                   AND origem NOT LIKE '10.%' GROUP BY origem ORDER BY n DESC LIMIT 6""", desde)
        ingestao = linhas(con, """SELECT strftime('%Y-%m-%d %H:%M:00', inicio) minuto, SUM(linhas) linhas,
                   SUM(bytes) bytes, SUM(erros) erros FROM leituras
                   WHERE inicio >= datetime('now','-60 minutes') GROUP BY minuto ORDER BY minuto""")
        recentes = linhas(con, """SELECT e.id, e.ts, e.tipo, e.severidade, e.mensagem, e.origem, s.hostname
                   FROM eventos e JOIN servidores s ON s.id = e.servidor_id
                   WHERE e.severidade IN ('critica','alta') ORDER BY e.ts DESC, e.id DESC LIMIT 8""")
        atencao = linhas(con, """SELECT id, hostname, status, lag_bytes, versao_cliente, ultimo_evento
                   FROM v_servidores WHERE status <> 'online' ORDER BY status, hostname""")
    return jsonify(janela=janela, status={r["status"]: r["n"] for r in status},
                   kpis=dict(eventos=k["eventos"], criticos=k["criticos"] or 0, altos=k["altos"] or 0,
                             lag_bytes=lag["b"] or 0, servidores_com_lag=lag["n"] or 0,
                             linhas_5min=ing["l"], leituras_5min=ing["leituras"], erros_24h=erros24),
                   serie=serie, por_tipo=por_tipo, top=top, origens=origens, ingestao=ingestao,
                   recentes=recentes, atencao=atencao, host=_estado, agora=utc())


@bp.get("/api/servidores")
def servidores():
    with conectar(True) as con:
        rows = linhas(con, """SELECT v.*, (SELECT COUNT(*) FROM eventos e WHERE e.servidor_id = v.id
                     AND e.ts >= datetime('now','-24 hours')) eventos_24h,
                     (SELECT COUNT(*) FROM eventos e WHERE e.servidor_id = v.id AND e.severidade IN ('critica','alta')
                     AND e.ts >= datetime('now','-24 hours')) graves_24h
                     FROM v_servidores v ORDER BY v.hostname""")
    for r in rows:
        r["arquivo_ndjson"] = os.path.relpath(r["arquivo_ndjson"], DADOS)
    return jsonify(rows)


@bp.get("/api/servidores/<int:sid>")
def servidor(sid):
    with conectar(True) as con:
        s = con.execute("SELECT * FROM v_servidores WHERE id=?", (sid,)).fetchone()
        if not s:
            abort(404)
        s = dict(s)
        s["arquivo_ndjson"] = os.path.relpath(s["arquivo_ndjson"], DADOS)
        serie = linhas(con, f"""SELECT {balde_sql('7d')} balde, severidade, COUNT(*) n FROM eventos
                     WHERE servidor_id=? AND ts >= datetime('now','-168 hours') GROUP BY balde, severidade""", sid)
        tipos = linhas(con, """SELECT tipo, severidade, COUNT(*) n FROM eventos WHERE servidor_id=?
                     AND ts >= datetime('now','-168 hours') GROUP BY tipo ORDER BY n DESC""", sid)
        eventos = linhas(con, """SELECT id, ts, tipo, severidade, mensagem, origem, usuario, offset_linha
                     FROM eventos WHERE servidor_id=? ORDER BY ts DESC, id DESC LIMIT 12""", sid)
        leit = linhas(con, """SELECT inicio, offset_de, offset_ate, linhas, bytes, erros, duracao_ms
                     FROM leituras WHERE servidor_id=? ORDER BY id DESC LIMIT 10""", sid)
    return jsonify(servidor=s, serie=serie, tipos=tipos, eventos=eventos, leituras=leit)


def _linha_em(f, offset):
    f.seek(offset)
    return f.readline().decode("utf-8", "replace").rstrip("\n")


@bp.get("/api/servidores/<int:sid>/ndjson")
def ndjson(sid):
    """Mostra as linhas em volta do offset: as ultimas ja lidas e as proximas pendentes."""
    n = min(int(request.args.get("n", 5)), 20)
    with conectar(True) as con:
        s = con.execute("SELECT arquivo_ndjson, offset_bytes FROM servidores WHERE id=?", (sid,)).fetchone()
    if not s:
        abort(404)
    caminho, offset = s["arquivo_ndjson"], s["offset_bytes"]
    tamanho = os.path.getsize(caminho)
    lidas, pendentes = [], []
    with open(caminho, "rb") as f:
        ini = max(0, offset - 600 * (n + 1))
        f.seek(ini)
        antes = f.read(offset - ini)
        partes = antes.split(b"\n")[:-1]
        pos = offset
        for p in reversed(partes[-n:] if ini == 0 or len(partes) > n else partes[1:]):
            pos -= len(p) + 1
            lidas.insert(0, {"offset": pos, "bytes": len(p) + 1, "texto": p.decode("utf-8", "replace")})
        f.seek(offset)
        pos = offset
        for _ in range(n):
            p = f.readline()
            if not p:
                break
            pendentes.append({"offset": pos, "bytes": len(p), "texto": p.decode("utf-8", "replace").rstrip("\n"),
                              "completa": p.endswith(b"\n")})
            pos += len(p)
    return jsonify(arquivo=os.path.relpath(caminho, DADOS), offset=offset, tamanho=tamanho,
                   lidas=lidas, pendentes=pendentes)


@bp.get("/api/eventos")
def eventos():
    a = request.args
    where, args = ["1=1"], []
    if a.get("sev"):
        sevs = [x for x in a["sev"].split(",") if x in SEVERIDADES]
        if sevs:
            where.append(f"e.severidade IN ({','.join('?' * len(sevs))})")
            args += sevs
    if a.get("servidor"):
        where.append("e.servidor_id = ?")
        args.append(int(a["servidor"]))
    if a.get("tipo"):
        where.append("e.tipo = ?")
        args.append(a["tipo"])
    if a.get("q"):
        where.append("(e.mensagem LIKE ? OR e.origem LIKE ? OR e.usuario LIKE ?)")
        args += [f"%{a['q']}%"] * 3
    if a.get("antes"):
        where.append("e.id < ?")
        args.append(int(a["antes"]))
    limite = min(int(a.get("limite", 40)), 100)
    with conectar(True) as con:
        rows = linhas(con, f"""SELECT e.id, e.ts, e.tipo, e.severidade, e.mensagem, e.origem, e.usuario,
                      s.hostname, s.id servidor_id FROM eventos e JOIN servidores s ON s.id = e.servidor_id
                      WHERE {' AND '.join(where)} ORDER BY e.id DESC LIMIT ?""", *args, limite)
        total = con.execute(f"SELECT COUNT(*) FROM eventos e WHERE {' AND '.join(where[:-1] if a.get('antes') else where)}",
                            args[:-1] if a.get("antes") else args).fetchone()[0]
    return jsonify(eventos=rows, total=total)


@bp.get("/api/eventos/<int:eid>")
def evento(eid):
    with conectar(True) as con:
        e = con.execute("""SELECT e.*, s.hostname, s.arquivo_ndjson FROM eventos e
                        JOIN servidores s ON s.id = e.servidor_id WHERE e.id=?""", (eid,)).fetchone()
    if not e:
        abort(404)
    e = dict(e)
    with open(e["arquivo_ndjson"], "rb") as f:
        e["linha_original"] = _linha_em(f, e["offset_linha"])
    e["arquivo_ndjson"] = os.path.relpath(e["arquivo_ndjson"], DADOS)
    return jsonify(e)


@bp.get("/api/esquema")
def esquema():
    with conectar(True) as con:
        objs = linhas(con, """SELECT type tipo, name nome, sql FROM sqlite_master
                      WHERE name NOT LIKE 'sqlite_%' ORDER BY CASE type WHEN 'table' THEN 0 WHEN 'view' THEN 1 ELSE 2 END, name""")
        for o in objs:
            if o["tipo"] in ("table", "view"):
                o["colunas"] = linhas(con, f"SELECT name nome, type tipo, pk FROM pragma_table_info('{o['nome']}')")
                o["linhas"] = con.execute(f'SELECT COUNT(*) FROM "{o["nome"]}"').fetchone()[0]
        tam = os.path.getsize(DB) + (os.path.getsize(DB + "-wal") if os.path.exists(DB + "-wal") else 0)
        ndj = sum(os.path.getsize(os.path.join(PASTA_NDJSON, f)) for f in os.listdir(PASTA_NDJSON))
    return jsonify(objetos=objs, tamanho_db=tam, tamanho_ndjson=ndj, arquivos_ndjson=len(os.listdir(PASTA_NDJSON)))


# ------------------------------------------------------------------ API: console SQL (somente leitura)
_PRAGMAS_OK = {"table_info", "index_list", "index_info", "foreign_key_list", "table_list"}


def _autorizador(acao, a1, a2, banco, gatilho):
    if acao in (sqlite3.SQLITE_SELECT, sqlite3.SQLITE_READ, sqlite3.SQLITE_FUNCTION, sqlite3.SQLITE_RECURSIVE):
        return sqlite3.SQLITE_OK
    if acao == sqlite3.SQLITE_PRAGMA and a1 in _PRAGMAS_OK:
        return sqlite3.SQLITE_OK
    return sqlite3.SQLITE_DENY


@bp.post("/api/sql")
def sql():
    texto = (request.get_json(silent=True) or {}).get("sql", "").strip().rstrip(";")
    if not texto or len(texto) > 5000:
        return jsonify(erro="Escreva uma consulta (até 5000 caracteres)."), 400
    con = conectar(True)
    inicio = time.perf_counter()
    con.set_progress_handler(lambda: 1 if time.perf_counter() - inicio > 2 else 0, 5000)
    con.set_authorizer(_autorizador)
    try:
        cur = con.execute(texto)
        cols = [d[0] for d in cur.description] if cur.description else []
        rows = cur.fetchmany(501)
        ms = (time.perf_counter() - inicio) * 1000
    except sqlite3.Error as e:
        msg = str(e)
        if "not authorized" in msg:
            msg = "Somente leitura: este console aceita apenas SELECT, WITH e alguns PRAGMA de consulta."
        elif "one statement at a time" in msg:
            msg = "Execute uma instrução por vez (sem ponto e vírgula no meio)."
        elif "interrupted" in msg:
            msg = "Consulta interrompida: passou de 2 segundos."
        return jsonify(erro=msg), 400
    finally:
        con.close()
    return jsonify(colunas=cols, linhas=[list(r) for r in rows[:500]], truncado=len(rows) > 500,
                   ms=round(ms, 2))


# ------------------------------------------------------------------ API: escrita
@bp.post("/api/ingest/<hostname>")
def ingest(hostname):
    """Rota usada pelos clientes: corpo em NDJSON (application/x-ndjson)."""
    corpo = request.get_data(cache=False)
    if len(corpo) > 256 * 1024:
        return jsonify(erro="Lote maior que 256 KB."), 413
    for i, l in enumerate(corpo.splitlines(), 1):
        if l.strip():
            try:
                json.loads(l)
            except ValueError:
                return jsonify(erro=f"linha {i} não é JSON válido"), 400
    try:
        n = receber(hostname, corpo)
    except KeyError:
        return jsonify(erro="servidor não cadastrado"), 404
    return jsonify(ok=True, linhas=n), 202


@bp.post("/api/servidores")
def novo_servidor():
    d = request.get_json(silent=True) or {}
    h = str(d.get("hostname", "")).strip().lower()
    end = str(d.get("endereco", "")).strip()
    amb, fun, so = d.get("ambiente"), d.get("funcao"), d.get("so")
    m = RE_END.match(end)
    erros = {}
    if not RE_HOST.match(h):
        erros["hostname"] = "Use de 3 a 31 caracteres: letras minúsculas, números e hífen."
    if not m or any(int(x) > 255 for x in m.groups()[:4]) or not 1 <= int(m.group(5)) <= 65535:
        erros["endereco"] = "Use o formato ip:porta, por exemplo 10.0.8.15:7400."
    if amb not in AMBIENTES:
        erros["ambiente"] = "Escolha um ambiente."
    if fun not in FUNCOES:
        erros["funcao"] = "Escolha uma função."
    if so not in SISTEMAS:
        erros["so"] = "Escolha um sistema."
    if erros:
        return jsonify(erros=erros), 400
    with _trava_db, conectar() as con:
        if con.execute("SELECT 1 FROM servidores WHERE hostname=?", (h,)).fetchone():
            return jsonify(erros={"hostname": "Já existe um servidor com esse nome."}), 409
        if con.execute("SELECT COUNT(*) FROM servidores").fetchone()[0] >= 60:
            return jsonify(erros={"hostname": "Limite de 60 servidores na demonstração."}), 409
        sid = cadastrar(con, h, end, amb, fun, so)
    cli = Cliente(h, fun, so)
    receber(h, cli.para_ndjson([cli.gerar_evento(tipo="auth.sucesso", usuario="svc_deploy",
                                                 msg="Cliente CyberDesk instalado e conectado")]))
    _clientes[h] = cli
    return jsonify(id=sid), 201


@bp.post("/api/servidores/<int:sid>/leitura")
def alternar_leitura(sid):
    ativa = 1 if (request.get_json(silent=True) or {}).get("ativa") else 0
    with _trava_db, conectar() as con:
        n = con.execute("UPDATE servidores SET leitura_ativa=? WHERE id=?", (ativa, sid)).rowcount
    if not n:
        abort(404)
    return jsonify(ok=True, leitura_ativa=ativa)
