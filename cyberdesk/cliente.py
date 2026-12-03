"""Cliente CyberDesk (versao que roda em cada servidor monitorado).

Papel do cliente na arquitetura:
  1. observa o servidor (logs de autenticacao, firewall, antivirus, servicos...);
  2. transforma cada ocorrencia em UM objeto JSON;
  3. envia ao host um lote no formato NDJSON (um JSON por linha, separados por \\n).

Neste projeto academico os eventos sao FICTICIOS: o metodo `gerar_evento` sorteia
ocorrencias plausiveis para o tipo de servidor. Tudo o que vem depois (envio,
gravacao no arquivo do servidor, leitura por offset, SQLite) e real.

Formato de cada linha (versao 1 do protocolo):
  {"v":1,"ts":"2026-12-02T14:03:11Z","host":"web-prod-01","cliente":"2.3.1",
   "seq":1042,"tipo":"auth.falha","sev":"media","origem":"203.0.113.7",
   "usuario":"root","msg":"Falha de autenticação SSH para root"}

Uso fora do host (exemplo, enviando um lote para a API):
  python -m cyberdesk.cliente --host https://SEU-DOMINIO --servidor web-prod-01
"""
import json
import random
from datetime import datetime, timezone

PROTOCOLO = 1
VERSAO_ATUAL = "2.3.1"

# IPs de documentacao (RFC 5737): nao pertencem a ninguem, servem para exemplos.
IPS_EXTERNOS = ([f"203.0.113.{n}" for n in (7, 14, 22, 45, 61, 88, 103, 150, 201, 233)]
                + [f"198.51.100.{n}" for n in (3, 19, 42, 77, 120, 199)]
                + [f"192.0.2.{n}" for n in (10, 55, 81, 140)])
USUARIOS_ALVO = ["root", "admin", "ubuntu", "postgres", "oracle", "test", "deploy", "user", "guest", "pi"]
USUARIOS_INTERNOS = ["jsilva", "mcosta", "afernandes", "rlima", "psouza", "svc_backup", "svc_deploy", "monitor"]
ARQUIVOS_CRITICOS = {
    "linux": ["/etc/passwd", "/etc/shadow", "/etc/ssh/sshd_config", "/etc/sudoers", "/etc/crontab"],
    "windows": [r"C:\Windows\System32\drivers\etc\hosts", r"C:\Windows\System32\config\SAM",
                r"C:\ProgramData\Microsoft\Windows\Start Menu\Programs\StartUp"],
}
SERVICOS = {
    "web": ["nginx", "php-fpm"], "api": ["gunicorn", "node-api"], "banco": ["postgresql", "pgbouncer"],
    "cache": ["redis"], "fila": ["rabbitmq"], "acesso": ["sshd", "openvpn"], "diretorio": ["NTDS", "DNS"],
    "arquivos": ["LanmanServer"], "email": ["postfix", "dovecot"], "dns": ["bind9"], "proxy": ["haproxy"],
    "aplicacao": ["erp-service", "tomcat"], "backup": ["restic", "bacula-fd"], "monitoramento": ["prometheus"],
    "ci": ["gitlab-runner", "docker"],
}

# Catalogo: tipo -> (severidade, peso base, funcoes onde ocorre ou None = todas)
CATALOGO = {
    "auth.sucesso":       ("info",   10, None),
    "auth.falha":         ("media",   7, None),
    "auth.forca_bruta":   ("alta",   .5, {"acesso", "web", "api", "email", "diretorio", "banco"}),
    "rede.varredura":     ("media",   2, None),
    "firewall.bloqueio":  ("baixa",   9, None),
    "arquivo.alterado":   ("alta",   .6, None),
    "priv.escalada":      ("critica", .12, None),
    "malware.detectado":  ("critica", .08, {"arquivos", "email", "web", "aplicacao", "ci"}),
    "web.sqli":           ("alta",    1.4, {"web", "api", "proxy"}),
    "web.xss":            ("media",   1.2, {"web", "api", "proxy"}),
    "servico.parado":     ("alta",   .3, None),
    "servico.reiniciado": ("baixa",  .8, None),
    "cert.expirando":     ("media",  .15, {"web", "api", "proxy", "email", "acesso"}),
    "backup.concluido":   ("info",   .4, None),
    "backup.falhou":      ("alta",   .06, None),
    "recurso.cpu_alta":   ("baixa",   1, None),
    "recurso.disco":      ("media",  .25, None),
    "pacote.desatualizado": ("baixa", .3, None),
}
SEVERIDADES = ["critica", "alta", "media", "baixa", "info"]


def agora_iso():
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


class Cliente:
    """Um cliente por servidor. Guarda o contador de sequencia (seq) das linhas enviadas."""

    def __init__(self, hostname, funcao, so, versao=VERSAO_ATUAL, seed=None):
        self.hostname, self.funcao, self.so, self.versao = hostname, funcao, so, versao
        self.seq = 0
        self.rnd = random.Random(seed if seed is not None else hostname)
        self.familia = "windows" if so.lower().startswith("windows") else "linux"

    # ---------- geracao (ficticia) ----------
    def tipos_possiveis(self):
        return [(t, sev, peso) for t, (sev, peso, funcoes) in CATALOGO.items()
                if funcoes is None or self.funcao in funcoes]

    def sortear_tipo(self):
        tipos = self.tipos_possiveis()
        pesos = [p * (2.5 if self.funcao == "acesso" and t.startswith("auth") else 1) for t, _, p in tipos]
        return self.rnd.choices(tipos, weights=pesos)[0][:2]

    def gerar_evento(self, ts=None, tipo=None, **extra):
        """Monta um evento (dict). `ts` em ISO-8601 UTC; se omitido, usa o relogio."""
        r = self.rnd
        if tipo is None:
            tipo, sev = self.sortear_tipo()
        else:
            sev = CATALOGO[tipo][0]
        ev = {"v": PROTOCOLO, "ts": ts or agora_iso(), "host": self.hostname, "cliente": self.versao,
              "seq": 0, "tipo": tipo, "sev": sev}
        servico = r.choice(SERVICOS.get(self.funcao, ["agent"]))
        ext = r.choice(IPS_EXTERNOS)
        interno = f"10.0.{r.randint(0, 9)}.{r.randint(2, 250)}"
        if tipo == "auth.sucesso":
            ev |= {"origem": interno, "usuario": r.choice(USUARIOS_INTERNOS), "msg": "Login bem-sucedido"}
        elif tipo == "auth.falha":
            u = r.choice(USUARIOS_ALVO + USUARIOS_INTERNOS[:3])
            ev |= {"origem": ext if r.random() < .75 else interno, "usuario": u,
                   "msg": f"Falha de autenticação para '{u}'"}
        elif tipo == "auth.forca_bruta":
            n = r.randint(20, 180)
            ev |= {"origem": ext, "usuario": r.choice(USUARIOS_ALVO),
                   "msg": f"{n} tentativas de login em 60 s a partir do mesmo IP", "tentativas": n}
        elif tipo == "rede.varredura":
            n = r.randint(40, 1200)
            ev |= {"origem": ext, "msg": f"Varredura de portas: {n} portas sondadas", "portas": n}
        elif tipo == "firewall.bloqueio":
            porta = r.choice([22, 23, 445, 3389, 3306, 5432, 6379, 8080, 25, 1433])
            ev |= {"origem": ext, "msg": f"Conexão bloqueada na porta {porta}/tcp", "porta": porta}
        elif tipo == "arquivo.alterado":
            arq = r.choice(ARQUIVOS_CRITICOS[self.familia])
            ev |= {"usuario": r.choice(USUARIOS_INTERNOS + ["root"]), "msg": f"Arquivo monitorado alterado: {arq}",
                   "arquivo": arq}
        elif tipo == "priv.escalada":
            u = r.choice(USUARIOS_INTERNOS + ["www-data", "nobody"])
            ev |= {"usuario": u, "origem": interno, "msg": f"Elevação de privilégio inesperada por '{u}'"}
        elif tipo == "malware.detectado":
            nome = r.choice(["EICAR-Test-File", "Simulado.Trojan.Agent", "Simulado.Webshell.PHP"])
            ev |= {"msg": f"Antivírus detectou {nome} (arquivo isolado)", "assinatura": nome}
        elif tipo == "web.sqli":
            ev |= {"origem": ext, "msg": "Tentativa de SQL injection bloqueada pelo WAF",
                   "rota": r.choice(["/login", "/api/v1/produtos", "/busca", "/admin/relatorio"])}
        elif tipo == "web.xss":
            ev |= {"origem": ext, "msg": "Tentativa de XSS refletido bloqueada", "rota": r.choice(["/busca", "/contato"])}
        elif tipo == "servico.parado":
            ev |= {"msg": f"Serviço {servico} parou de responder", "servico": servico}
        elif tipo == "servico.reiniciado":
            ev |= {"msg": f"Serviço {servico} reiniciado automaticamente", "servico": servico}
        elif tipo == "cert.expirando":
            d = r.randint(3, 25)
            ev |= {"msg": f"Certificado TLS expira em {d} dias", "dias": d}
        elif tipo == "backup.concluido":
            ev |= {"msg": f"Backup diário concluído ({r.randint(2, 90)} GB)"}
        elif tipo == "backup.falhou":
            ev |= {"msg": "Backup diário falhou: destino indisponivel"}
        elif tipo == "recurso.cpu_alta":
            p = r.randint(86, 99)
            ev |= {"msg": f"CPU em {p}% por mais de 5 min", "cpu": p}
        elif tipo == "recurso.disco":
            p = r.randint(88, 98)
            ev |= {"msg": f"Disco principal com {p}% de uso", "disco": p}
        elif tipo == "pacote.desatualizado":
            n = r.randint(3, 40)
            ev |= {"msg": f"{n} pacotes com atualização de segurança pendente", "pacotes": n}
        ev |= extra
        return ev

    # ---------- serializacao NDJSON ----------
    def para_ndjson(self, eventos):
        """Recebe uma lista de dicts e devolve bytes NDJSON (uma linha por evento)."""
        linhas = []
        for ev in eventos:
            self.seq += 1
            ev["seq"] = self.seq
            linhas.append(json.dumps(ev, ensure_ascii=False, separators=(",", ":")))
        return ("\n".join(linhas) + "\n").encode("utf-8") if linhas else b""


if __name__ == "__main__":  # envio real de um lote para um host CyberDesk
    import argparse
    import urllib.request

    ap = argparse.ArgumentParser(description="Envia um lote de eventos NDJSON ao host CyberDesk")
    ap.add_argument("--host", default="http://localhost:5000")
    ap.add_argument("--servidor", required=True, help="hostname ja cadastrado no host")
    ap.add_argument("--funcao", default="web")
    ap.add_argument("--so", default="Ubuntu 22.04")
    ap.add_argument("-n", type=int, default=5)
    a = ap.parse_args()
    c = Cliente(a.servidor, a.funcao, a.so, seed=None)
    corpo = c.para_ndjson([c.gerar_evento() for _ in range(a.n)])
    req = urllib.request.Request(f"{a.host}/cyberdesk/api/ingest/{a.servidor}", data=corpo,
                                 headers={"Content-Type": "application/x-ndjson"}, method="POST")
    with urllib.request.urlopen(req) as resp:
        print(resp.status, resp.read().decode())
