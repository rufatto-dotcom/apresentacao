"""Dados ficticios para a demonstracao: frota de servidores e historico de eventos.

Nada aqui e real. Os servidores, enderecos (rede 10.0.0.0/8) e eventos existem
para exercitar a arquitetura: cada servidor recebe um arquivo NDJSON e o host
le esses arquivos por offset, exatamente como faria com clientes reais.
"""
import math
import random
from datetime import datetime, timedelta, timezone

from .cliente import Cliente

DIAS_HISTORICO = 14

# hostname, endereco, ambiente, funcao, sistema operacional, versao do cliente, peso (volume)
FROTA = [
    ("web-prod-01",  "10.0.1.11:7400", "producao",    "web",           "Ubuntu 22.04",        "2.3.1", 1.4),
    ("web-prod-02",  "10.0.1.12:7400", "producao",    "web",           "Ubuntu 22.04",        "2.3.1", 1.3),
    ("web-prod-03",  "10.0.1.13:7400", "producao",    "web",           "Ubuntu 22.04",        "2.2.0", 1.2),
    ("api-prod-01",  "10.0.2.21:7400", "producao",    "api",           "Debian 12",           "2.3.1", 1.2),
    ("api-prod-02",  "10.0.2.22:7400", "producao",    "api",           "Debian 12",           "2.3.1", 1.1),
    ("db-prod-01",   "10.0.3.31:7400", "producao",    "banco",         "Debian 12",           "2.3.1", .7),
    ("db-prod-02",   "10.0.3.32:7400", "producao",    "banco",         "Debian 12",           "2.3.1", .6),
    ("cache-prod-01", "10.0.3.41:7400", "producao",   "cache",         "Rocky Linux 9",       "2.3.1", .4),
    ("fila-prod-01", "10.0.3.51:7400", "producao",    "fila",          "Rocky Linux 9",       "2.2.0", .4),
    ("bastion-01",   "10.0.0.5:7400",  "producao",    "acesso",        "Ubuntu 22.04",        "2.3.1", 2.2),
    ("vpn-01",       "10.0.0.6:7400",  "producao",    "acesso",        "Debian 12",           "2.3.1", 1.6),
    ("dc-01",        "10.0.4.10:7400", "producao",    "diretorio",     "Windows Server 2022", "2.3.1", 1.0),
    ("arquivos-01",  "10.0.4.20:7400", "producao",    "arquivos",      "Windows Server 2022", "2.1.4", .7),
    ("mail-01",      "10.0.5.10:7400", "producao",    "email",         "Debian 12",           "2.2.0", 1.0),
    ("dns-01",       "10.0.0.53:7400", "producao",    "dns",           "Debian 12",           "2.3.1", .5),
    ("proxy-01",     "10.0.0.80:7400", "producao",    "proxy",         "Ubuntu 22.04",        "2.3.1", 1.5),
    ("erp-01",       "10.0.6.10:7400", "producao",    "aplicacao",     "Windows Server 2019", "2.2.0", .8),
    ("crm-01",       "10.0.6.20:7400", "producao",    "aplicacao",     "Ubuntu 20.04",        "2.1.4", .6),
    ("backup-01",    "10.0.7.10:7400", "producao",    "backup",        "Rocky Linux 9",       "2.3.1", .5),
    ("monitor-01",   "10.0.7.20:7400", "producao",    "monitoramento", "Ubuntu 22.04",        "2.3.1", .4),
    ("ci-runner-01", "10.1.0.10:7400", "homologacao", "ci",            "Ubuntu 22.04",        "2.3.1", .6),
    ("web-hml-01",   "10.1.1.11:7400", "homologacao", "web",           "Ubuntu 22.04",        "2.3.1", .5),
    ("api-hml-01",   "10.1.2.21:7400", "homologacao", "api",           "Debian 12",           "2.3.1", .4),
    ("db-hml-01",    "10.1.3.31:7400", "homologacao", "banco",         "Debian 12",           "2.2.0", .3),
]

# Cenarios para a demonstracao ficar interessante
CLIENTE_PARADO = {"mail-01": 5.5}     # cliente parou de enviar ha 5,5 h  -> aparece "sem sinal"
LEITURA_PAUSADA = {"backup-01": 30}   # host pausou a leitura ha 30 h      -> offset fica para tras (lag)

EVENTOS_POR_HORA = 5.0  # media por servidor com peso 1


def _iso(dt):
    return dt.strftime("%Y-%m-%dT%H:%M:%SZ")


def _intensidade(dt, funcao):
    """Mais atividade em horario comercial (horario de Brasilia = UTC-3)."""
    h = (dt.hour - 3) % 24 + dt.minute / 60
    dia = 0.35 + 0.65 * math.exp(-((h - 14.5) ** 2) / 18)
    if funcao in ("backup",):
        dia = 0.3 + 1.4 * math.exp(-((h - 2) ** 2) / 3)
    if dt.weekday() >= 5:
        dia *= 0.6
    return dia


def historico(cliente, peso, inicio, fim, rnd):
    """Gera (em ordem) os eventos do periodo [inicio, fim) para um cliente."""
    eventos = []
    t = inicio
    passo = timedelta(minutes=10)
    while t < fim:
        lam = EVENTOS_POR_HORA * peso * _intensidade(t, cliente.funcao) / 6
        n = _poisson(rnd, lam)
        for _ in range(n):
            ts = t + timedelta(seconds=rnd.randint(0, 599))
            if ts < fim:
                eventos.append(cliente.gerar_evento(_iso(ts)))
        # rajadas de ataque: falhas de login em sequencia + alerta de forca bruta
        if cliente.funcao in ("acesso", "web", "api", "email", "proxy") and rnd.random() < 0.006 * peso:
            ip = rnd.choice(["203.0.113.45", "198.51.100.42", "203.0.113.150", "192.0.2.81"])
            alvo = rnd.choice(["root", "admin", "ubuntu"])
            base = t + timedelta(seconds=rnd.randint(0, 300))
            for k in range(rnd.randint(12, 40)):
                eventos.append(cliente.gerar_evento(_iso(base + timedelta(seconds=k * rnd.randint(1, 4))),
                                                    tipo="auth.falha", origem=ip, usuario=alvo,
                                                    msg=f"Falha de autenticação para '{alvo}'"))
            eventos.append(cliente.gerar_evento(_iso(base + timedelta(seconds=150)), tipo="auth.forca_bruta",
                                                origem=ip, usuario=alvo))
        t += passo
    eventos.sort(key=lambda e: e["ts"])
    return eventos


def _poisson(rnd, lam):
    if lam <= 0:
        return 0
    l, k, p = math.exp(-lam), 0, 1.0
    while True:
        p *= rnd.random()
        if p <= l:
            return k
        k += 1


def clientes_da_frota():
    return {h: Cliente(h, f, so, versao=v, seed=h) for h, _e, _a, f, so, v, _p in FROTA}


def agora():
    return datetime.now(timezone.utc).replace(microsecond=0)
