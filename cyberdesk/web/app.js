/* CyberDesk — interface do host (JavaScript puro, sem build). */
"use strict";

// ================================================================ utilidades
const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const API = "/cyberdesk/api";

async function api(caminho, opcoes) {
  const r = await fetch(API + caminho, opcoes);
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw Object.assign(new Error(j.erro || `Erro ${r.status}`), { dados: j, status: r.status });
  return j;
}
const enviar = (caminho, corpo) =>
  api(caminho, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(corpo) });

const nf = new Intl.NumberFormat("pt-BR");
const num = n => nf.format(n ?? 0);
const dec = (n, c = 1) => (n ?? 0).toLocaleString("pt-BR", { maximumFractionDigits: c });
const bytes = b => {
  b = b || 0;
  if (b < 1024) return `${num(b)} B`;
  if (b < 1048576) return `${dec(b / 1024)} KB`;
  return `${dec(b / 1048576)} MB`;
};
const paraData = s => new Date(s.replace(" ", "T") + (s.endsWith("Z") ? "" : "Z")); // SQLite guarda UTC
const hora = s => paraData(s).toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit", second: "2-digit" });
const dataHora = s => paraData(s).toLocaleString("pt-BR", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" });
const diaCurto = s => paraData(s).toLocaleDateString("pt-BR", { day: "2-digit", month: "2-digit" });
function relativo(s) {
  if (!s) return "nunca";
  const seg = (Date.now() - paraData(s)) / 1000;
  if (seg < 60) return `há ${Math.max(1, Math.round(seg))} s`;
  if (seg < 3600) return `há ${Math.round(seg / 60)} min`;
  if (seg < 86400) return `há ${dec(seg / 3600, 0)} h`;
  return `há ${Math.round(seg / 86400)} d`;
}
const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

const SEV = ["critica", "alta", "media", "baixa", "info"];
const SEV_NOME = { critica: "Crítica", alta: "Alta", media: "Média", baixa: "Baixa", info: "Rotina" };
const SEV_COR = { critica: "#7A1616", alta: "#B8321F", media: "#E0683A", baixa: "#EFA071", info: "#C3C9D1" };
const STATUS = ["online", "atrasado", "sem_sinal", "pausado"];
const STATUS_NOME = { online: "Online", atrasado: "Atrasado", sem_sinal: "Sem sinal", pausado: "Leitura pausada" };
const TIPO_NOME = {
  "auth.sucesso": "Login bem-sucedido", "auth.falha": "Falha de login", "auth.forca_bruta": "Força bruta",
  "rede.varredura": "Varredura de portas", "firewall.bloqueio": "Bloqueio no firewall",
  "arquivo.alterado": "Arquivo crítico alterado", "priv.escalada": "Elevação de privilégio",
  "malware.detectado": "Malware detectado", "web.sqli": "SQL injection", "web.xss": "XSS",
  "servico.parado": "Serviço parado", "servico.reiniciado": "Serviço reiniciado",
  "cert.expirando": "Certificado expirando", "backup.concluido": "Backup concluído", "backup.falhou": "Backup falhou",
  "recurso.cpu_alta": "CPU alta", "recurso.disco": "Disco quase cheio", "pacote.desatualizado": "Pacotes desatualizados",
};
const FUNCAO_NOME = {
  web: "Web", api: "API", banco: "Banco de dados", cache: "Cache", fila: "Fila", acesso: "Acesso remoto",
  diretorio: "Diretório (AD)", arquivos: "Arquivos", email: "E-mail", dns: "DNS", proxy: "Proxy",
  aplicacao: "Aplicação", backup: "Backup", monitoramento: "Monitoramento", ci: "Integração contínua",
};
const AMB_NOME = { producao: "Produção", homologacao: "Homologação", desenvolvimento: "Desenvolvimento" };
const tipoNome = t => TIPO_NOME[t] || t;
const sevTag = s => `<span class="sev sev-${s}">${SEV_NOME[s] || s}</span>`;
const stTag = s => `<span class="st st-${s}">${STATUS_NOME[s] || s}</span>`;

const ICONES = {
  visao: '<path d="M4 13h4v7H4zM10 4h4v16h-4zM16 9h4v11h-4z"/>',
  servidores: '<rect x="4" y="4" width="16" height="6" rx="1.5"/><rect x="4" y="14" width="16" height="6" rx="1.5"/><path d="M8 7h.01M8 17h.01"/>',
  eventos: '<path d="M4 6h16M4 12h10M4 18h13"/>',
  banco: '<ellipse cx="12" cy="6" rx="7" ry="2.5"/><path d="M5 6v12c0 1.4 3.1 2.5 7 2.5s7-1.1 7-2.5V6M5 12c0 1.4 3.1 2.5 7 2.5s7-1.1 7-2.5"/>',
  arquitetura: '<rect x="3" y="4" width="6" height="5" rx="1"/><rect x="15" y="4" width="6" height="5" rx="1"/><rect x="9" y="15" width="6" height="5" rx="1"/><path d="M6 9v3h12V9M12 12v3"/>',
};
const PAGINAS = [
  ["visao", "Visão geral", "Visão"], ["servidores", "Servidores", "Servidores"], ["eventos", "Eventos", "Eventos"],
  ["banco", "Banco de dados", "Banco"], ["arquitetura", "Arquitetura", "Arquitetura"],
];

// ================================================================ estado da página
const estado = { timers: [], graficos: [], meta: null };
function limparPagina() {
  estado.timers.forEach(clearInterval);
  estado.graficos.forEach(g => g.destroy());
  estado.timers = [];
  estado.graficos = [];
}
const repetir = (fn, ms) => estado.timers.push(setInterval(() => { if (!document.hidden) fn(); }, ms));
const pagina = () => $("#pagina");

// ================================================================ navegação
function montarNav() {
  const ic = k => `<svg viewBox="0 0 24 24" aria-hidden="true">${ICONES[k]}</svg>`;
  $("#nav").innerHTML = PAGINAS.map(([k, nome]) => `<a href="#/${k}" data-k="${k}">${ic(k)}${nome}</a>`).join("");
  $("#abas").innerHTML = PAGINAS.map(([k, , curto]) => `<a href="#/${k}" data-k="${k}">${ic(k)}${curto}</a>`).join("");
}

function rota() {
  const [caminho, qs] = location.hash.replace(/^#\/?/, "").split("?");
  const partes = caminho.split("/").filter(Boolean);
  return { pagina: partes[0] || "visao", id: partes[1], params: new URLSearchParams(qs || "") };
}

function navegar() {
  limparPagina();
  fecharGaveta();
  const r = rota();
  $$("#nav a, #abas a").forEach(a => { if (a.dataset.k !== r.pagina) a.removeAttribute("aria-current"); else a.setAttribute("aria-current", "page"); });
  const nome = (PAGINAS.find(p => p[0] === r.pagina) || [])[1] || "CyberDesk";
  document.title = `${nome} · CyberDesk`;
  window.scrollTo(0, 0);
  const telas = { visao: telaVisao, servidores: r.id ? telaServidor : telaServidores, eventos: telaEventos, banco: telaBanco, arquitetura: telaArquitetura };
  (telas[r.pagina] || telaVisao)(r);
}

async function statusHost() {
  try {
    const m = await api("/meta");
    estado.meta = m;
    const h = m.host;
    const ok = h.ultimo_ciclo && (Date.now() - paraData(h.ultimo_ciclo)) < 30000;
    $("#host-status").innerHTML = `<span class="ao-vivo ${ok ? "" : "parado"}"><b>${ok ? "Ingestor ativo" : "Ingestor parado"}</b></span>
      <span>Último ciclo ${relativo(h.ultimo_ciclo)}</span><span>${num(h.ciclos)} ciclos desde ${dataHora(h.iniciado_em)}</span>`;
    $("#ao-vivo-movel").className = `ao-vivo ${ok ? "" : "parado"}`;
    $("#ao-vivo-movel").textContent = ok ? `lido ${relativo(h.ultimo_ciclo)}` : "ingestor parado";
  } catch { /* o próximo ciclo tenta de novo */ }
}

// ================================================================ gráficos
Chart.defaults.font.family = getComputedStyle(document.body).getPropertyValue("--ui") || "system-ui";
Chart.defaults.font.size = 11;
Chart.defaults.color = "#858C96";

const JANELA_SEG = { "24h": [24, 3600], "7d": [28, 21600], "14d": [28, 43200] };
function baldes(janela) {
  const [n, seg] = JANELA_SEG[janela];
  const fim = Math.floor(Date.now() / 1000 / seg) * seg;
  return Array.from({ length: n }, (_, i) => new Date((fim - (n - 1 - i) * seg) * 1000).toISOString().slice(0, 19).replace("T", " "));
}
function rotuloBalde(chave, janela) {
  const d = paraData(chave);
  if (janela === "24h") return `${String(d.getHours()).padStart(2, "0")}h`;
  return `${d.toLocaleDateString("pt-BR", { day: "2-digit", month: "2-digit" })} ${String(d.getHours()).padStart(2, "0")}h`;
}

function dadosSeveridade(serie, janela) {
  const chaves = baldes(janela);
  const idx = Object.fromEntries(chaves.map((k, i) => [k, i]));
  const por = Object.fromEntries(SEV.map(s => [s, chaves.map(() => 0)]));
  serie.forEach(r => { if (r.balde in idx && por[r.severidade]) por[r.severidade][idx[r.balde]] = r.n; });
  return {
    chaves,
    labels: chaves.map(k => rotuloBalde(k, janela)),
    datasets: SEV.map(s => ({
      label: SEV_NOME[s], data: por[s], backgroundColor: SEV_COR[s], borderColor: "#FFFFFF",
      borderWidth: { top: 1.5, bottom: 0, left: 0, right: 0 }, borderSkipped: false, stack: "s",
      categoryPercentage: .86, barPercentage: .92,
    })),
  };
}

function graficoSeveridade(canvas, serie, janela) {
  const d = dadosSeveridade(serie, janela);
  const g = new Chart(canvas, {
    type: "bar",
    data: { labels: d.labels, datasets: d.datasets },
    options: {
      maintainAspectRatio: false, animation: false,
      interaction: { mode: "index", intersect: false },
      scales: {
        x: { stacked: true, grid: { display: false }, border: { color: "#C9CED6" },
             ticks: { maxRotation: 0, autoSkipPadding: 12 } },
        y: { stacked: true, beginAtZero: true, grid: { color: "#ECEEF1" }, border: { display: false },
             ticks: { precision: 0, maxTicksLimit: 5 } },
      },
      plugins: {
        legend: { display: false },
        tooltip: {
          backgroundColor: "#15171A", padding: 10, boxPadding: 4, usePointStyle: false,
          filter: i => i.raw > 0,
          callbacks: {
            title: itens => itens.length ? dataHora(d.chaves[itens[0].dataIndex]) : "",
            footer: itens => `Total: ${num(itens.reduce((a, i) => a + i.raw, 0))}`,
          },
        },
      },
    },
  });
  g._janela = janela;
  estado.graficos.push(g);
  return g;
}
function atualizarSeveridade(g, serie, janela) {
  const d = dadosSeveridade(serie, janela);
  g.data.labels = d.labels;
  g.data.datasets.forEach((ds, i) => { ds.data = d.datasets[i].data; });
  g.options.plugins.tooltip.callbacks.title = itens => itens.length ? dataHora(d.chaves[itens[0].dataIndex]) : "";
  g.update("none");
}
const legendaSev = () => `<div class="legenda" aria-hidden="true">${SEV.map(s => `<span><i style="background:${SEV_COR[s]}"></i>${SEV_NOME[s]}</span>`).join("")}</div>`;
function tabelaSev(serie, janela) {
  const d = dadosSeveridade(serie, janela);
  const linhasT = d.chaves.map((k, i) => `<tr><td>${dataHora(k)}</td>${SEV.map(s => `<td class="num">${num(d.datasets[SEV.indexOf(s)].data[i])}</td>`).join("")}</tr>`).reverse().join("");
  return `<div class="rolagem"><table class="tab"><thead><tr><th>Início</th>${SEV.map(s => `<th class="num">${SEV_NOME[s]}</th>`).join("")}</tr></thead><tbody>${linhasT}</tbody></table></div>`;
}

function dadosIngestao(linhasIng) {
  const fim = Math.floor(Date.now() / 60000) * 60;
  const chaves = Array.from({ length: 60 }, (_, i) => new Date((fim - (59 - i) * 60) * 1000).toISOString().slice(0, 19).replace("T", " "));
  const mapa = Object.fromEntries(linhasIng.map(r => [r.minuto, r]));
  return { chaves, rows: chaves.map(k => mapa[k] || { linhas: 0, bytes: 0, erros: 0 }) };
}
function graficoIngestao(canvas, linhasIng) {
  const d = dadosIngestao(linhasIng);
  const g = new Chart(canvas, {
    type: "bar",
    data: {
      labels: d.chaves.map(k => { const t = paraData(k); return `${String(t.getHours()).padStart(2, "0")}:${String(t.getMinutes()).padStart(2, "0")}`; }),
      datasets: [{ label: "Linhas lidas", data: d.rows.map(r => r.linhas), backgroundColor: "#257DE0", borderRadius: { topLeft: 2, topRight: 2 }, borderSkipped: "bottom", categoryPercentage: .9, barPercentage: .9 }],
    },
    options: {
      maintainAspectRatio: false, animation: false,
      interaction: { mode: "index", intersect: false },
      scales: {
        x: { grid: { display: false }, border: { color: "#C9CED6" }, ticks: { maxRotation: 0, autoSkipPadding: 18 } },
        y: { beginAtZero: true, grid: { color: "#ECEEF1" }, border: { display: false }, ticks: { precision: 0, maxTicksLimit: 4 } },
      },
      plugins: {
        legend: { display: false },
        tooltip: {
          backgroundColor: "#15171A", padding: 10,
          callbacks: {
            label: i => ` ${num(i.raw)} linhas`,
            afterLabel: i => { const r = g._rows[i.dataIndex]; return ` ${bytes(r.bytes)}${r.erros ? `, ${r.erros} inválidas` : ""}`; },
          },
        },
      },
    },
  });
  g._rows = d.rows;
  estado.graficos.push(g);
  return g;
}
function atualizarIngestao(g, linhasIng) {
  const d = dadosIngestao(linhasIng);
  g._rows = d.rows;
  g.data.labels = d.chaves.map(k => { const t = paraData(k); return `${String(t.getHours()).padStart(2, "0")}:${String(t.getMinutes()).padStart(2, "0")}`; });
  g.data.datasets[0].data = d.rows.map(r => r.linhas);
  g.update("none");
}

// ================================================================ pedaços reutilizados
function trilha(s, grande = false) {
  const tam = s.tamanho_bytes || 0, off = s.offset_bytes || 0;
  const pct = tam ? Math.min(100, (off / tam) * 100) : 100;
  const pend = tam - off;
  return `<div class="trilha ${grande ? "grande" : ""}" role="img" aria-label="Lido ${bytes(off)} de ${bytes(tam)}; pendente ${bytes(pend)}">
    <div class="trilha-barra"><span class="lido" style="width:${pct}%"></span></div>
    <div class="trilha-num"><span>offset <b>${num(off)}</b> de ${num(tam)} bytes</span><span>${pend > 0 ? `<b>${bytes(pend)}</b> pendentes` : "em dia"}</span></div>
  </div>`;
}

function itemEvento(e, comServidor = true) {
  return `<li><button class="ev" data-evento="${e.id}">
    <span class="ev-sev" style="--c:${SEV_COR[e.severidade]}"><i></i></span>
    <span class="ev-hora">${hora(e.ts)}<br><small>${diaCurto(e.ts)}</small></span>
    <span class="ev-l1"><span>${SEV_NOME[e.severidade]}, ${esc(tipoNome(e.tipo))}</span><span class="ev-hora-m">${dataHora(e.ts)}</span></span>
    <span class="ev-msg">${esc(e.mensagem)}</span>
    <span class="ev-l3">${comServidor ? `<span>${esc(e.hostname)}</span>` : ""}${e.origem ? `<span class="mono">${esc(e.origem)}</span>` : ""}${e.usuario ? `<span>usuário ${esc(e.usuario)}</span>` : ""}</span>
  </button></li>`;
}
function ligarEventos(raiz) {
  raiz.addEventListener("click", ev => {
    const b = ev.target.closest("[data-evento]");
    if (b) abrirEvento(+b.dataset.evento);
  });
}

// ================================================================ gaveta
function abrirGaveta(titulo, html) {
  $("#gaveta-titulo").textContent = titulo;
  $("#gaveta-corpo").innerHTML = html;
  $("#gaveta").hidden = false;
  document.body.style.overflow = "hidden";
  setTimeout(() => ($("#gaveta-corpo input, #gaveta-corpo select") || $("#gaveta [data-fechar].icone-btn")).focus(), 30);
}
function fecharGaveta() {
  $("#gaveta").hidden = true;
  document.body.style.overflow = "";
}

async function abrirEvento(id) {
  abrirGaveta("Evento", '<p class="aviso-carregando">Carregando…</p>');
  try {
    const e = await api(`/eventos/${id}`);
    let bonito = e.linha_original;
    try { bonito = JSON.stringify(JSON.parse(e.linha_original), null, 2); } catch { /* mostra como veio */ }
    $("#gaveta-titulo").textContent = tipoNome(e.tipo);
    $("#gaveta-corpo").innerHTML = `
      <p style="margin-bottom:12px">${sevTag(e.severidade)}</p>
      <p style="font-size:15px;margin-bottom:14px">${esc(e.mensagem)}</p>
      <dl class="fatos">
        <div><dt>Servidor</dt><dd><a href="#/servidores/${e.servidor_id}">${esc(e.hostname)}</a></dd></div>
        <div><dt>Aconteceu em</dt><dd>${dataHora(e.ts)}:${String(paraData(e.ts).getSeconds()).padStart(2, "0")}</dd></div>
        <div><dt>Lido pelo host</dt><dd>${dataHora(e.lido_em)}</dd></div>
        <div><dt>Origem</dt><dd class="mono">${esc(e.origem || "—")}</dd></div>
        <div><dt>Usuário</dt><dd>${esc(e.usuario || "—")}</dd></div>
        <div><dt>Sequência do cliente</dt><dd class="mono">${num(e.seq)}</dd></div>
      </dl>
      <h3 style="font-size:14px;margin:18px 0 4px">Linha original no NDJSON</h3>
      <p class="nota">Arquivo <code>${esc(e.arquivo_ndjson)}</code>, a partir do byte <code>${num(e.offset_linha)}</code>. O SQLite guarda esse offset em <code>eventos.offset_linha</code>, então todo evento pode ser rastreado até a linha que o cliente enviou.</p>
      <pre class="json">${esc(bonito)}</pre>`;
  } catch (err) {
    $("#gaveta-corpo").innerHTML = `<p class="erro-sql">${esc(err.message)}</p>`;
  }
}

// ================================================================ tela: visão geral
async function telaVisao(r) {
  let janela = r.params.get("janela") || "24h";
  pagina().innerHTML = `
    <div class="cab">
      <h1>Visão geral</h1>
      <div class="cab-acoes">
        <div class="seg" role="group" aria-label="Período">${["24h", "7d", "14d"].map(j => `<button data-j="${j}" aria-pressed="${j === janela}">${j === "24h" ? "24 horas" : j === "7d" ? "7 dias" : "14 dias"}</button>`).join("")}</div>
      </div>
      <p class="sub">Eventos de segurança enviados pelos servidores em NDJSON e consolidados no SQLite do host. Dados fictícios, atualizados a cada 10 segundos.</p>
    </div>
    <dl class="kpis" id="kpis"></dl>
    <section class="painel" style="margin-bottom:12px">
      <header><h2>Eventos por severidade</h2><p id="sev-desc"></p></header>
      ${legendaSev()}
      <div class="painel-corpo"><div class="grafico"><canvas id="g-sev" aria-label="Eventos por severidade ao longo do tempo"></canvas></div></div>
      <details class="tabela-grafico"><summary>Ver como tabela</summary><div id="tab-sev"></div></details>
    </section>
    <div class="grade g2-1" style="margin-bottom:12px">
      <section class="painel">
        <header><h2>Ingestor na última hora</h2><p>Linhas lidas dos arquivos NDJSON, por minuto</p></header>
        <div class="painel-corpo"><div class="grafico" style="height:190px"><canvas id="g-ing" aria-label="Linhas lidas por minuto"></canvas></div></div>
      </section>
      <section class="painel">
        <header><h2>Precisa de atenção</h2><p>Servidores fora do normal</p></header>
        <ul class="lista" id="atencao"></ul>
      </section>
    </div>
    <div class="grade g2" style="margin-bottom:12px">
      <section class="painel">
        <header><h2>Servidores com mais eventos graves</h2><p>Crítica e alta, no período</p></header>
        <ul class="barras painel-corpo sem-pad" id="top"></ul>
      </section>
      <section class="painel">
        <header><h2>Tipos de evento</h2><p>No período</p></header>
        <ul class="barras painel-corpo sem-pad" id="tipos"></ul>
      </section>
    </div>
    <div class="grade g2">
      <section class="painel">
        <header><h2>Últimos eventos graves</h2><a href="#/eventos?sev=critica,alta" style="font-size:13px">Ver todos</a></header>
        <ul class="ev-lista" id="recentes" style="margin-top:6px"></ul>
      </section>
      <section class="painel">
        <header><h2>Origens externas mais ativas</h2><p>Login, varredura e ataques web</p></header>
        <div class="rolagem" id="origens" style="margin-top:6px"></div>
      </section>
    </div>`;
  ligarEventos(pagina());
  let gSev, gIng;

  async function carregar() {
    const v = await api(`/visao?janela=${janela}`);
    const st = v.status, total = STATUS.reduce((a, s) => a + (st[s] || 0), 0), k = v.kpis;
    const horas = { "24h": 24, "7d": 168, "14d": 336 }[janela];
    $("#kpis").innerHTML = `
      <div class="kpi"><a href="#/servidores"><dt>Servidores online</dt><dd>${num(st.online || 0)} <small>de ${num(total)}</small></dd></a>
        <div class="det">${["sem_sinal", "atrasado", "pausado"].filter(s => st[s]).map(s => `<span>${st[s]} ${STATUS_NOME[s].toLowerCase()}</span>`).join("") || "<span>todos enviando</span>"}</div></div>
      <div class="kpi"><dt>Eventos</dt><dd>${num(k.eventos)}</dd><div class="det"><span>${dec(k.eventos / horas)} por hora</span></div></div>
      <div class="kpi"><a href="#/eventos?sev=critica,alta"><dt>Graves</dt><dd>${num(k.criticos + k.altos)}</dd></a><div class="det"><span>${num(k.criticos)} críticos</span><span>${num(k.altos)} altos</span></div></div>
      <div class="kpi"><dt>Linhas lidas (5 min)</dt><dd>${num(k.linhas_5min)}</dd><div class="det"><span>em ${num(k.leituras_5min)} leituras</span></div></div>
      <div class="kpi"><dt>Pendente de leitura</dt><dd>${bytes(k.lag_bytes)}</dd><div class="det"><span>${k.servidores_com_lag ? `em ${k.servidores_com_lag} ${k.servidores_com_lag > 1 ? "servidores" : "servidor"}` : "tudo lido"}</span></div></div>
      <div class="kpi"><dt>Linhas inválidas (24h)</dt><dd>${num(k.erros_24h)}</dd><div class="det"><span>descartadas no parse</span></div></div>`;
    $("#sev-desc").textContent = janela === "24h" ? "Por hora" : janela === "7d" ? "A cada 6 horas" : "A cada 12 horas";
    if (!gSev) gSev = graficoSeveridade($("#g-sev"), v.serie, janela); else atualizarSeveridade(gSev, v.serie, janela);
    if (!gIng) gIng = graficoIngestao($("#g-ing"), v.ingestao); else atualizarIngestao(gIng, v.ingestao);
    if ($("#tab-sev").closest("details").open || !$("#tab-sev").innerHTML) $("#tab-sev").innerHTML = tabelaSev(v.serie, janela);

    $("#atencao").innerHTML = v.atencao.length ? v.atencao.map(s => `<li><a class="item" href="#/servidores/${s.id}">
        <span class="item-l1"><b>${esc(s.hostname)}</b>${stTag(s.status)}</span>
        <span class="item-l2">${s.status === "pausado" ? `Host parou de ler o arquivo; ${bytes(s.lag_bytes)} acumulados` :
          s.status === "sem_sinal" ? `Nenhum dado novo; último evento ${relativo(s.ultimo_evento)}` :
          `${bytes(s.lag_bytes)} esperando leitura`}</span></a></li>`).join("")
      : '<li class="vazio">Todos os servidores estão enviando e sendo lidos.</li>';

    const maxG = Math.max(1, ...v.top.map(t => t.n));
    $("#top").innerHTML = v.top.map(t => `<li>
        <a class="rot" href="#/servidores/${t.id}" style="color:inherit">${esc(t.hostname)} <span class="nota">${esc(FUNCAO_NOME[t.funcao] || t.funcao)}</span></a>
        <span class="val">${num(t.graves)} <small>de ${num(t.n)}</small></span>
        <span class="tr" aria-hidden="true"><i style="width:${t.graves / maxG * 100}%;background:${SEV_COR.alta}"></i><i style="width:${(t.n - t.graves) / maxG * 100}%;background:#C9CED6"></i></span>
      </li>`).join("");

    const maxT = Math.max(1, ...v.por_tipo.map(t => t.n));
    $("#tipos").innerHTML = v.por_tipo.slice(0, 10).map(t => `<li>
        <span class="rot">${esc(tipoNome(t.tipo))} <span class="nota">${SEV_NOME[t.severidade]}</span></span>
        <span class="val">${num(t.n)}</span>
        <span class="tr" aria-hidden="true"><i style="width:${t.n / maxT * 100}%;background:${SEV_COR[t.severidade]}"></i></span>
      </li>`).join("");

    $("#recentes").innerHTML = v.recentes.map(e => itemEvento(e)).join("") || '<li class="vazio">Nenhum evento grave.</li>';
    $("#origens").innerHTML = `<table class="tab"><thead><tr><th>IP de origem</th><th class="num">Eventos</th><th class="num">Servidores</th></tr></thead><tbody>
      ${v.origens.map(o => `<tr><td class="mono">${esc(o.origem)}</td><td class="num">${num(o.n)}</td><td class="num">${o.servidores}</td></tr>`).join("")}</tbody></table>
      <p class="nota" style="padding:8px 10px 12px">IPs da faixa de documentação (RFC 5737): não pertencem a ninguém.</p>`;
  }

  $(".seg", pagina()).addEventListener("click", async ev => {
    const b = ev.target.closest("[data-j]");
    if (!b) return;
    janela = b.dataset.j;
    $$(".seg button", pagina()).forEach(x => x.setAttribute("aria-pressed", x === b));
    history.replaceState(null, "", `#/visao?janela=${janela}`);
    await carregar();
  });
  $("#tab-sev").closest("details").addEventListener("toggle", carregar);
  await carregar();
  repetir(carregar, 10000);
}

// ================================================================ tela: servidores
async function telaServidores(r) {
  let filtro = r.params.get("status") || "todos", busca = "";
  pagina().innerHTML = `
    <div class="cab">
      <h1>Servidores</h1>
      <div class="cab-acoes"><button class="btn" id="novo"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 5v14M5 12h14"/></svg>Cadastrar servidor</button></div>
      <p class="sub">Cada servidor tem um cliente que envia eventos em NDJSON. O host guarda o que chega num arquivo por servidor e anota no SQLite até onde já leu (o offset).</p>
    </div>
    <div style="display:grid;gap:10px;margin-bottom:12px">
      <div class="chips" id="chips" role="group" aria-label="Filtrar por status"></div>
      <input type="search" id="busca" placeholder="Buscar por nome, endereço ou função" aria-label="Buscar servidor">
    </div>
    <section class="painel"><table class="tab servidores-tab" id="tabela">
      <thead><tr><th>Servidor</th><th>Endereço</th><th>Cliente</th><th>Status</th><th>Arquivo NDJSON (lido / total)</th><th class="num">Eventos 24h</th><th class="num">Arquivo alterado</th></tr></thead>
      <tbody></tbody></table></section>`;
  let dados = [];

  function desenhar() {
    const cont = { todos: dados.length };
    STATUS.forEach(s => { cont[s] = dados.filter(d => d.status === s).length; });
    $("#chips").innerHTML = ["todos", ...STATUS].map(s => `<button class="chip" data-s="${s}" aria-pressed="${filtro === s}">${s === "todos" ? "Todos" : STATUS_NOME[s]} <span class="n">${cont[s]}</span></button>`).join("");
    const q = busca.toLowerCase();
    const lista = dados.filter(d => (filtro === "todos" || d.status === filtro) &&
      (!q || [d.hostname, d.endereco, d.funcao, FUNCAO_NOME[d.funcao], d.ambiente].join(" ").toLowerCase().includes(q)));
    $("#tabela tbody").innerHTML = lista.map(d => `<tr data-id="${d.id}">
        <td class="c-nome"><span class="nome-srv"><b>${esc(d.hostname)}</b><span>${esc(FUNCAO_NOME[d.funcao] || d.funcao)}, ${esc(AMB_NOME[d.ambiente] || d.ambiente)}</span></span></td>
        <td class="c-end mono">${esc(d.endereco)}</td>
        <td class="c-cli"><span class="mono">${esc(d.versao_cliente)}</span>${d.versao_cliente < "2.2.0" ? ' <span class="tag aviso">desatualizado</span>' : ""}</td>
        <td class="c-status">${stTag(d.status)}</td>
        <td class="c-arq">${trilha(d)}</td>
        <td class="c-ev num">${num(d.eventos_24h)} eventos${d.graves_24h ? `, ${num(d.graves_24h)} graves` : ""}</td>
        <td class="c-ult num">${relativo(d.arquivo_modificado_em)}</td>
      </tr>`).join("") || `<tr><td class="vazio" colspan="7">Nenhum servidor com esse filtro.</td></tr>`;
  }
  async function carregar() { dados = await api("/servidores"); desenhar(); }

  $("#chips").addEventListener("click", e => { const b = e.target.closest("[data-s]"); if (b) { filtro = b.dataset.s; desenhar(); } });
  $("#busca").addEventListener("input", e => { busca = e.target.value; desenhar(); });
  $("#tabela").addEventListener("click", e => { const tr = e.target.closest("tr[data-id]"); if (tr) location.hash = `#/servidores/${tr.dataset.id}`; });
  $("#novo").addEventListener("click", formCadastro);
  await carregar();
  repetir(carregar, 10000);
}

function formCadastro() {
  const m = estado.meta || {};
  const opc = (lista, nomes) => lista.map(v => `<option value="${v}">${esc(nomes ? nomes[v] || v : v)}</option>`).join("");
  abrirGaveta("Cadastrar servidor", `
    <form class="form-grid" id="form-srv" novalidate>
      <p class="nota" style="font-size:13px">Ao cadastrar, o host cria o arquivo <code>ndjson/&lt;nome&gt;.ndjson</code>, grava o endereço e o caminho no SQLite com offset 0, e um cliente simulado começa a enviar eventos.</p>
      <div class="campo"><label for="f-host">Nome do servidor</label><input type="text" id="f-host" name="hostname" placeholder="web-prod-04" autocomplete="off" autocapitalize="none" spellcheck="false"><span class="erro" data-erro="hostname"></span></div>
      <div class="campo"><label for="f-end">Endereço do cliente</label><input type="text" id="f-end" name="endereco" placeholder="10.0.8.15:7400" inputmode="decimal" autocomplete="off"><span class="dica">IP e porta onde o cliente CyberDesk escuta</span><span class="erro" data-erro="endereco"></span></div>
      <div class="campo"><label for="f-amb">Ambiente</label><select id="f-amb" name="ambiente">${opc(m.ambientes || ["producao"], AMB_NOME)}</select><span class="erro" data-erro="ambiente"></span></div>
      <div class="campo"><label for="f-fun">Função</label><select id="f-fun" name="funcao">${opc(m.funcoes || ["web"], FUNCAO_NOME)}</select><span class="erro" data-erro="funcao"></span></div>
      <div class="campo"><label for="f-so">Sistema operacional</label><select id="f-so" name="so">${opc(m.sistemas || ["Ubuntu 22.04"])}</select><span class="erro" data-erro="so"></span></div>
      <div class="form-acoes"><button type="button" class="btn btn-sec" data-fechar>Cancelar</button><button class="btn" type="submit">Cadastrar</button></div>
    </form>`);
  $("#form-srv").addEventListener("submit", async e => {
    e.preventDefault();
    const f = e.target, corpo = Object.fromEntries(new FormData(f));
    $$("[data-erro]", f).forEach(x => (x.textContent = ""));
    const b = $("button[type=submit]", f);
    b.disabled = true;
    try {
      const r = await enviar("/servidores", corpo);
      fecharGaveta();
      location.hash = `#/servidores/${r.id}`;
    } catch (err) {
      const erros = (err.dados && err.dados.erros) || { hostname: err.message };
      Object.entries(erros).forEach(([k, v]) => { const x = $(`[data-erro="${k}"]`, f); if (x) x.textContent = v; });
      const primeiro = $(`[name="${Object.keys(erros)[0]}"]`, f);
      if (primeiro) primeiro.focus();
    } finally { b.disabled = false; }
  });
}

// ================================================================ tela: um servidor
async function telaServidor(r) {
  const id = +r.id;
  pagina().innerHTML = '<p class="aviso-carregando">Carregando…</p>';
  let gSev;

  async function carregar(primeira) {
    let d, arq;
    try { [d, arq] = await Promise.all([api(`/servidores/${id}`), api(`/servidores/${id}/ndjson?n=${matchMedia("(max-width: 699px)").matches ? 3 : 5}`)]); }
    catch (err) { pagina().innerHTML = `<p class="vazio">Servidor não encontrado. <a href="#/servidores">Voltar à lista</a></p>`; return; }
    const s = d.servidor;
    if (primeira) {
      pagina().innerHTML = `
        <p style="margin-bottom:8px"><a href="#/servidores" style="font-size:13px">Servidores</a></p>
        <div class="cab">
          <h1 id="s-nome"></h1>
          <div class="cab-acoes" id="s-acoes"></div>
          <p class="sub" id="s-sub"></p>
        </div>
        <section class="painel" style="margin-bottom:12px">
          <header><h2>Arquivo NDJSON e offset</h2><p id="arq-nome" class="mono"></p></header>
          <div class="painel-corpo" id="arq-trilha"></div>
          <div class="ndjson" id="arq-linhas"></div>
          <p class="nota" style="padding:10px 14px 12px">Linhas acima da marca já foram lidas e estão no SQLite. A próxima leitura do ingestor começa exatamente no byte marcado e vai até o último <code>\\n</code> completo.</p>
        </section>
        <section class="painel" style="margin-bottom:12px"><dl class="fatos" id="fatos"></dl></section>
        <section class="painel" style="margin-bottom:12px">
          <header><h2>Eventos nos últimos 7 dias</h2><p>A cada 6 horas</p></header>
          ${legendaSev()}
          <div class="painel-corpo"><div class="grafico" style="height:200px"><canvas id="g-srv" aria-label="Eventos do servidor por severidade"></canvas></div></div>
        </section>
        <div class="grade g2">
          <section class="painel">
            <header><h2>Últimas leituras do ingestor</h2><p>Cada linha é um ciclo que encontrou dados novos</p></header>
            <div class="rolagem" id="leituras" style="margin-top:6px"></div>
          </section>
          <section class="painel">
            <header><h2>Eventos recentes</h2><a id="ver-ev" style="font-size:13px">Ver todos</a></header>
            <ul class="ev-lista" id="s-eventos" style="margin-top:6px"></ul>
          </section>
        </div>`;
      ligarEventos(pagina());
      $("#ver-ev").href = `#/eventos?servidor=${id}`;
      $("#s-acoes").addEventListener("click", async e => {
        const b = e.target.closest("[data-ativa]");
        if (!b) return;
        b.disabled = true;
        await enviar(`/servidores/${id}/leitura`, { ativa: b.dataset.ativa === "1" });
        await carregar();
      });
    }
    document.title = `${s.hostname} · CyberDesk`;
    $("#s-nome").innerHTML = `${esc(s.hostname)} ${stTag(s.status)}`;
    $("#s-sub").textContent = `${FUNCAO_NOME[s.funcao] || s.funcao}, ${AMB_NOME[s.ambiente] || s.ambiente}, ${s.so}`;
    $("#s-acoes").innerHTML = s.leitura_ativa
      ? `<button class="btn btn-sec" data-ativa="0">Pausar leitura</button>`
      : `<button class="btn" data-ativa="1">Retomar leitura</button>`;
    $("#arq-nome").textContent = arq.arquivo;
    $("#arq-trilha").innerHTML = trilha(s, true);
    const linhaNd = (l, cls) => `<li class="${cls}${l.completa === false ? " incompleta" : ""}"><span class="off">${num(l.offset)}</span><span>${esc(l.texto)}${l.completa === false ? "   ← linha ainda sem \\n" : ""}</span></li>`;
    $("#arq-linhas").innerHTML = `<ol>
      ${arq.lidas.map(l => linhaNd(l, "lida")).join("")}
      <li class="ponteiro"><span class="off">${num(arq.offset)}</span><span>offset salvo no SQLite: a próxima leitura começa aqui${arq.pendentes.length ? "" : ". Nada pendente por enquanto."}</span></li>
      ${arq.pendentes.map(l => linhaNd(l, "pendente")).join("")}
    </ol>`;
    $("#fatos").innerHTML = `
      <div><dt>Endereço do cliente</dt><dd class="mono">${esc(s.endereco)}</dd></div>
      <div><dt>Versão do cliente</dt><dd><span class="mono">${esc(s.versao_cliente)}</span>${s.versao_cliente < "2.2.0" ? ' <span class="tag aviso">desatualizado</span>' : ""}</dd></div>
      <div><dt>Linhas lidas</dt><dd>${num(s.linhas_lidas)}</dd></div>
      <div><dt>Última leitura com dados novos</dt><dd>${relativo(s.ultima_leitura)}</dd></div>
      <div><dt>Arquivo alterado pela última vez</dt><dd>${relativo(s.arquivo_modificado_em)}</dd></div>
      <div><dt>Cadastrado em</dt><dd>${paraData(s.cadastrado_em).toLocaleDateString("pt-BR")}</dd></div>`;
    if (!gSev) gSev = graficoSeveridade($("#g-srv"), d.serie, "7d"); else atualizarSeveridade(gSev, d.serie, "7d");
    $("#leituras").innerHTML = d.leituras.length ? `<table class="tab"><thead><tr><th>Quando</th><th class="num">Offset de</th><th class="num">até</th><th class="num">Linhas</th><th class="num">Inválidas</th><th class="num">ms</th></tr></thead><tbody>
      ${d.leituras.map(l => `<tr><td>${hora(l.inicio)}<br><span class="nota">${diaCurto(l.inicio)}</span></td><td class="num mono">${num(l.offset_de)}</td><td class="num mono">${num(l.offset_ate)}</td><td class="num">${num(l.linhas)}</td><td class="num">${l.erros || "—"}</td><td class="num">${dec(l.duracao_ms, 2)}</td></tr>`).join("")}
      </tbody></table>` : '<p class="vazio">Nenhuma leitura ainda.</p>';
    $("#s-eventos").innerHTML = d.eventos.map(e => itemEvento(e, false)).join("") || '<li class="vazio">Nenhum evento lido ainda.</li>';
  }
  await carregar(true);
  repetir(carregar, 5000);
}

// ================================================================ tela: eventos
async function telaEventos(r) {
  const f = {
    sev: new Set((r.params.get("sev") || "").split(",").filter(Boolean)),
    servidor: r.params.get("servidor") || "", tipo: r.params.get("tipo") || "", q: "",
  };
  const servidores = await api("/servidores");
  pagina().innerHTML = `
    <div class="cab">
      <h1>Eventos</h1>
      <div class="cab-acoes"><button class="btn btn-sec" id="recarregar">Atualizar</button></div>
      <p class="sub" id="ev-total"></p>
    </div>
    <div style="display:grid;gap:10px;margin-bottom:12px">
      <div class="chips" id="f-sev" role="group" aria-label="Severidade">${SEV.map(s => `<button class="chip" data-s="${s}" aria-pressed="${f.sev.has(s)}"><span class="sev sev-${s}">${SEV_NOME[s]}</span></button>`).join("")}</div>
      <div class="grade g2" style="gap:8px">
        <select id="f-srv" aria-label="Servidor"><option value="">Todos os servidores</option>${servidores.map(s => `<option value="${s.id}" ${String(s.id) === f.servidor ? "selected" : ""}>${esc(s.hostname)}</option>`).join("")}</select>
        <select id="f-tipo" aria-label="Tipo"><option value="">Todos os tipos</option>${Object.keys(TIPO_NOME).map(t => `<option value="${t}" ${t === f.tipo ? "selected" : ""}>${esc(TIPO_NOME[t])}</option>`).join("")}</select>
      </div>
      <input type="search" id="f-q" placeholder="Buscar na mensagem, IP ou usuário" aria-label="Buscar eventos">
    </div>
    <section class="painel"><ul class="ev-lista" id="lista"></ul><div class="mais" id="mais" hidden><button class="btn btn-sec">Carregar mais</button></div></section>`;
  ligarEventos(pagina());
  let ultimoId = null, carregando = false;

  const qs = extra => {
    const p = new URLSearchParams();
    if (f.sev.size) p.set("sev", [...f.sev].join(","));
    if (f.servidor) p.set("servidor", f.servidor);
    if (f.tipo) p.set("tipo", f.tipo);
    if (f.q) p.set("q", f.q);
    Object.entries(extra || {}).forEach(([k, v]) => p.set(k, v));
    return p.toString();
  };
  async function carregar(mais) {
    if (carregando) return;
    carregando = true;
    try {
      const d = await api(`/eventos?${qs(mais && ultimoId ? { antes: ultimoId } : {})}`);
      const html = d.eventos.map(e => itemEvento(e)).join("");
      if (mais) $("#lista").insertAdjacentHTML("beforeend", html);
      else $("#lista").innerHTML = html || '<li class="vazio">Nenhum evento com esses filtros.</li>';
      if (d.eventos.length) ultimoId = d.eventos[d.eventos.length - 1].id;
      $("#mais").hidden = d.eventos.length < 40;
      $("#ev-total").textContent = `${num(d.total)} eventos encontrados no SQLite (os mais recentes primeiro).`;
      if (!mais) history.replaceState(null, "", `#/eventos${qs() ? "?" + qs() : ""}`);
    } finally { carregando = false; }
  }
  $("#f-sev").addEventListener("click", e => {
    const b = e.target.closest("[data-s]");
    if (!b) return;
    f.sev.has(b.dataset.s) ? f.sev.delete(b.dataset.s) : f.sev.add(b.dataset.s);
    b.setAttribute("aria-pressed", f.sev.has(b.dataset.s));
    carregar();
  });
  $("#f-srv").addEventListener("change", e => { f.servidor = e.target.value; carregar(); });
  $("#f-tipo").addEventListener("change", e => { f.tipo = e.target.value; carregar(); });
  let t;
  $("#f-q").addEventListener("input", e => { clearTimeout(t); t = setTimeout(() => { f.q = e.target.value.trim(); carregar(); }, 300); });
  $("#mais button").addEventListener("click", () => carregar(true));
  $("#recarregar").addEventListener("click", () => carregar());
  await carregar();
}

// ================================================================ tela: banco de dados
const CONSULTAS = [
  ["Ingestão: arquivos e offset", [
    ["Onde está o NDJSON de cada servidor", "Endereço, caminho do arquivo e até onde o host já leu",
      `SELECT hostname, endereco, arquivo_ndjson, offset_bytes, tamanho_bytes, lag_bytes, status
FROM v_servidores
ORDER BY hostname;`],
    ["Servidores com leitura pendente", "Bytes no arquivo que ainda não viraram eventos",
      `SELECT hostname, status, lag_bytes,
       ROUND(100.0 * offset_bytes / MAX(tamanho_bytes, 1), 1) AS pct_lido
FROM v_servidores
WHERE lag_bytes > 0
ORDER BY lag_bytes DESC;`],
    ["Últimas leituras do ingestor", "Cada ciclo grava de qual byte a qual byte leu",
      `SELECT l.inicio, s.hostname, l.offset_de, l.offset_ate,
       l.offset_ate - l.offset_de AS bytes_lidos, l.linhas, l.erros, l.duracao_ms
FROM leituras l
JOIN servidores s ON s.id = l.servidor_id
ORDER BY l.id DESC
LIMIT 30;`],
    ["Continuidade do offset", "Cada leitura começa onde a anterior terminou",
      `SELECT l.inicio, l.offset_de, l.offset_ate,
       LAG(l.offset_ate) OVER (ORDER BY l.id) AS fim_da_anterior,
       l.offset_de = LAG(l.offset_ate) OVER (ORDER BY l.id) AS continua
FROM leituras l
JOIN servidores s ON s.id = l.servidor_id
WHERE s.hostname = 'web-prod-01'
ORDER BY l.id DESC
LIMIT 20;`],
    ["Leituras com linhas inválidas", "Linhas que não eram JSON válido foram descartadas",
      `SELECT s.hostname, s.versao_cliente, l.inicio, l.linhas, l.erros
FROM leituras l
JOIN servidores s ON s.id = l.servidor_id
WHERE l.erros > 0
ORDER BY l.id DESC;`],
    ["Volume lido por servidor (24h)", "Leituras, linhas e bytes processados",
      `SELECT s.hostname, COUNT(*) AS leituras, SUM(l.linhas) AS linhas,
       SUM(l.bytes) AS bytes, ROUND(AVG(l.duracao_ms), 2) AS ms_medio
FROM leituras l
JOIN servidores s ON s.id = l.servidor_id
WHERE l.inicio >= datetime('now', '-24 hours')
GROUP BY s.id
ORDER BY bytes DESC;`],
    ["Linhas lidas por minuto", "Última hora, horário UTC",
      `SELECT strftime('%H:%M', inicio) AS minuto_utc, COUNT(*) AS leituras,
       SUM(linhas) AS linhas, SUM(bytes) AS bytes
FROM leituras
WHERE inicio >= datetime('now', '-60 minutes')
GROUP BY minuto_utc
ORDER BY minuto_utc DESC;`],
    ["Rastrear evento até o arquivo", "Arquivo e byte de origem de cada evento",
      `SELECT e.id, s.arquivo_ndjson, e.offset_linha, e.seq, e.tipo, e.lido_em
FROM eventos e
JOIN servidores s ON s.id = e.servidor_id
ORDER BY e.id DESC
LIMIT 15;`],
    ["Tempo entre acontecer e ser lido", "Segundos médios na última hora",
      `SELECT s.hostname,
       ROUND(AVG((julianday(e.lido_em) - julianday(e.ts)) * 86400), 1) AS seg_medio,
       ROUND(MAX((julianday(e.lido_em) - julianday(e.ts)) * 86400), 1) AS seg_maximo,
       COUNT(*) AS eventos
FROM eventos e
JOIN servidores s ON s.id = e.servidor_id
WHERE e.lido_em >= datetime('now', '-1 hour')
GROUP BY s.id
ORDER BY seg_medio DESC;`],
    ["Configurações do host", "Parâmetros que o ingestor lê do próprio SQLite",
      `SELECT chave, valor, descricao
FROM configuracoes;`],
  ]],
  ["Eventos", [
    ["Eventos por severidade (24h)", "Contagem simples com GROUP BY",
      `SELECT severidade, COUNT(*) AS total
FROM eventos
WHERE ts >= datetime('now', '-24 hours')
GROUP BY severidade
ORDER BY CASE severidade
  WHEN 'critica' THEN 1 WHEN 'alta' THEN 2 WHEN 'media' THEN 3
  WHEN 'baixa' THEN 4 ELSE 5 END;`],
    ["Eventos por hora (24h)", "Total e graves por hora, em UTC",
      `SELECT strftime('%Y-%m-%d %H:00', ts) AS hora_utc,
       COUNT(*) AS total,
       SUM(severidade IN ('critica', 'alta')) AS graves
FROM eventos
WHERE ts >= datetime('now', '-24 hours')
GROUP BY hora_utc
ORDER BY hora_utc;`],
    ["Últimos eventos críticos", "Com o servidor de origem",
      `SELECT e.ts, s.hostname, e.tipo, e.mensagem, e.usuario, e.origem
FROM eventos e
JOIN servidores s ON s.id = e.servidor_id
WHERE e.severidade = 'critica'
ORDER BY e.ts DESC
LIMIT 20;`],
    ["IPs externos com mais falhas de login", "Quantos servidores e usuários cada IP tentou",
      `SELECT origem, COUNT(*) AS falhas,
       COUNT(DISTINCT servidor_id) AS servidores,
       COUNT(DISTINCT usuario) AS usuarios,
       MIN(ts) AS primeira, MAX(ts) AS ultima
FROM eventos
WHERE tipo = 'auth.falha' AND origem NOT LIKE '10.%'
GROUP BY origem
ORDER BY falhas DESC
LIMIT 15;`],
    ["Usuários mais visados", "Falhas e força bruta por nome de usuário",
      `SELECT usuario, COUNT(*) AS tentativas
FROM eventos
WHERE tipo IN ('auth.falha', 'auth.forca_bruta')
GROUP BY usuario
ORDER BY tentativas DESC
LIMIT 10;`],
    ["Força bruta: falhas antes do alerta", "Subconsulta correlacionada nos 5 min anteriores",
      `SELECT b.ts AS alerta, s.hostname, b.origem, b.usuario,
       (SELECT COUNT(*) FROM eventos f
         WHERE f.servidor_id = b.servidor_id AND f.origem = b.origem
           AND f.tipo = 'auth.falha'
           AND f.ts BETWEEN datetime(b.ts, '-5 minutes') AND b.ts) AS falhas_5min
FROM eventos b
JOIN servidores s ON s.id = b.servidor_id
WHERE b.tipo = 'auth.forca_bruta'
ORDER BY b.ts DESC
LIMIT 15;`],
    ["Tipos de evento", "Todos os tipos registrados",
      `SELECT tipo, severidade, COUNT(*) AS total
FROM eventos
GROUP BY tipo
ORDER BY total DESC;`],
    ["Ataques web por rota", "Lê campos extras com json_extract",
      `SELECT json_extract(dados, '$.rota') AS rota, tipo, COUNT(*) AS total
FROM eventos
WHERE tipo IN ('web.sqli', 'web.xss')
GROUP BY rota, tipo
ORDER BY total DESC;`],
    ["Arquivos críticos alterados", "Integridade de arquivos (FIM)",
      `SELECT e.ts, s.hostname, json_extract(e.dados, '$.arquivo') AS arquivo, e.usuario
FROM eventos e
JOIN servidores s ON s.id = e.servidor_id
WHERE e.tipo = 'arquivo.alterado'
ORDER BY e.ts DESC
LIMIT 20;`],
    ["Eventos por dia da semana", "strftime('%w') devolve 0 = domingo",
      `SELECT CASE strftime('%w', ts)
         WHEN '0' THEN 'domingo' WHEN '1' THEN 'segunda' WHEN '2' THEN 'terça'
         WHEN '3' THEN 'quarta' WHEN '4' THEN 'quinta' WHEN '5' THEN 'sexta'
         ELSE 'sábado' END AS dia,
       COUNT(*) AS total
FROM eventos
GROUP BY strftime('%w', ts)
ORDER BY strftime('%w', ts);`],
  ]],
  ["Servidores", [
    ["Inventário por ambiente e função", "GROUP_CONCAT junta os nomes",
      `SELECT ambiente, funcao, COUNT(*) AS servidores,
       GROUP_CONCAT(hostname, ', ') AS hosts
FROM servidores
GROUP BY ambiente, funcao
ORDER BY ambiente, funcao;`],
    ["Versões do cliente em uso", "Compara com a versão mínima configurada",
      `SELECT versao_cliente, COUNT(*) AS servidores,
       GROUP_CONCAT(hostname, ', ') AS hosts,
       versao_cliente < (SELECT valor FROM configuracoes
                         WHERE chave = 'versao_cliente_minima') AS abaixo_da_minima
FROM servidores
GROUP BY versao_cliente
ORDER BY versao_cliente DESC;`],
    ["Servidores sem sinal", "Arquivo sem dados novos além do limite",
      `SELECT hostname, endereco, arquivo_modificado_em, ultimo_evento,
       ROUND((julianday('now') - julianday(arquivo_modificado_em)) * 24, 1) AS horas_sem_dados
FROM v_servidores
WHERE status = 'sem_sinal';`],
    ["Mais eventos graves na semana", "Ranking por críticos e altos",
      `SELECT s.hostname, s.funcao,
       SUM(e.severidade = 'critica') AS criticas,
       SUM(e.severidade = 'alta') AS altas,
       COUNT(*) AS total
FROM eventos e
JOIN servidores s ON s.id = e.servidor_id
WHERE e.ts >= datetime('now', '-7 days')
GROUP BY s.id
ORDER BY criticas DESC, altas DESC
LIMIT 10;`],
    ["Status calculado pela view", "Como v_servidores decide o status",
      `SELECT hostname, leitura_ativa, arquivo_modificado_em, lag_bytes, status
FROM v_servidores
ORDER BY status, hostname;`],
  ]],
  ["Esquema", [
    ["Tabelas, views e índices", "Lidos de sqlite_master",
      `SELECT type, name, tbl_name
FROM sqlite_master
WHERE name NOT LIKE 'sqlite_%'
ORDER BY type, name;`],
    ["Colunas da tabela eventos", "PRAGMA de consulta (permitido)",
      `PRAGMA table_info(eventos);`],
    ["Definição da view v_servidores", "O SQL que calcula lag e status",
      `SELECT sql
FROM sqlite_master
WHERE name = 'v_servidores';`],
    ["Plano de execução com índice", "Mostra o índice ix_eventos_sev sendo usado",
      `EXPLAIN QUERY PLAN
SELECT * FROM eventos
WHERE severidade = 'critica'
  AND ts >= datetime('now', '-1 day');`],
    ["Linhas por tabela", "UNION ALL de contagens",
      `SELECT 'servidores' AS tabela, COUNT(*) AS linhas FROM servidores
UNION ALL SELECT 'eventos', COUNT(*) FROM eventos
UNION ALL SELECT 'leituras', COUNT(*) FROM leituras
UNION ALL SELECT 'configuracoes', COUNT(*) FROM configuracoes;`],
  ]],
];

async function telaBanco() {
  const todas = CONSULTAS.flatMap(([, l]) => l);
  pagina().innerHTML = `
    <div class="cab">
      <h1>Banco de dados</h1>
      <p class="sub" id="banco-sub">SQLite do host com dados fictícios. Escolha uma consulta pronta ou escreva a sua. O console é somente leitura: aceita SELECT, WITH e alguns PRAGMA.</p>
    </div>
    <div class="banco">
      <div class="lado grade" style="gap:12px">
        <section class="painel consultas">
          <details id="det-consultas" open>
            <summary><header style="display:flex;justify-content:space-between;padding:12px 14px"><h2 style="font-size:14px">Consultas prontas <span class="nota">(${todas.length})</span></h2><span class="nota" id="det-dica">mostrar</span></header></summary>
            <div id="lista-consultas">${CONSULTAS.map(([g, l]) => `<div class="grupo-consultas"><h3>${esc(g)}</h3>${l.map(([t, d]) => `<button class="consulta-btn" data-i="${todas.findIndex(x => x[0] === t)}"><b>${esc(t)}</b><span>${esc(d)}</span></button>`).join("")}</div>`).join("")}</div>
          </details>
        </section>
        <section class="painel esquema" id="esquema"><header><h2>Esquema</h2><p id="esq-tam"></p></header><div style="margin-top:8px" id="esq-lista"></div></section>
      </div>
      <div class="grade" style="gap:12px">
        <section class="painel editor">
          <header><h2 id="q-titulo">Consulta</h2><p id="q-desc"></p></header>
          <div style="margin-top:10px"><label for="sql" class="nota" style="position:absolute;left:-9999px">SQL</label><textarea id="sql" spellcheck="false" autocapitalize="none" autocomplete="off"></textarea></div>
          <div class="editor-barra"><span class="meta" id="q-meta">Ctrl + Enter executa</span><button class="btn" id="executar"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7 5l12 7-12 7z" fill="currentColor" stroke="none"/></svg>Executar</button></div>
        </section>
        <section class="painel" id="resultado-painel"><div id="resultado"></div></section>
      </div>
    </div>`;
  const ta = $("#sql");
  const mobile = matchMedia("(max-width: 1039px)");
  if (mobile.matches) $("#det-consultas").open = false;
  const dica = () => { $("#det-dica").textContent = $("#det-consultas").open ? "esconder" : "mostrar"; };
  $("#det-consultas").addEventListener("toggle", dica); dica();

  function escolher(i, rodar = true) {
    const [t, d, q] = todas[i];
    ta.value = q;
    $("#q-titulo").textContent = t;
    $("#q-desc").textContent = d;
    $$(".consulta-btn").forEach(b => b.setAttribute("aria-current", b.dataset.i === String(i)));
    ajustarAltura();
    if (rodar) executar();
    if (mobile.matches) { $("#det-consultas").open = false; $(".editor").scrollIntoView({ behavior: "smooth", block: "start" }); }
  }
  function ajustarAltura() { ta.style.height = "auto"; ta.style.height = Math.min(Math.max(ta.scrollHeight + 2, 140), 420) + "px"; }
  async function executar() {
    const b = $("#executar");
    b.disabled = true;
    $("#q-meta").textContent = "Executando…";
    try {
      const r = await enviar("/sql", { sql: ta.value });
      $("#q-meta").textContent = `${num(r.linhas.length)}${r.truncado ? "+" : ""} ${r.linhas.length === 1 ? "linha" : "linhas"} em ${dec(r.ms, 2)} ms`;
      $("#resultado").innerHTML = r.colunas.length ? `<div class="rolagem resultado" style="max-height:70dvh"><table class="tab">
          <thead><tr>${r.colunas.map(c => `<th>${esc(c)}</th>`).join("")}</tr></thead>
          <tbody>${r.linhas.map(l => `<tr>${l.map(v => v === null ? '<td class="nulo">null</td>' : `<td title="${esc(v)}">${esc(typeof v === "number" ? v : v)}</td>`).join("")}</tr>`).join("")}</tbody>
        </table></div>${r.truncado ? '<p class="nota" style="padding:8px 14px">Mostrando as primeiras 500 linhas.</p>' : ""}`
        : '<p class="vazio">A consulta não retornou colunas.</p>';
    } catch (err) {
      $("#q-meta").textContent = "Erro";
      $("#resultado").innerHTML = `<p class="erro-sql">${esc(err.message)}</p>`;
    } finally { b.disabled = false; }
  }
  $("#lista-consultas").addEventListener("click", e => { const b = e.target.closest("[data-i]"); if (b) escolher(+b.dataset.i); });
  $("#executar").addEventListener("click", executar);
  ta.addEventListener("keydown", e => { if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) { e.preventDefault(); executar(); } });
  ta.addEventListener("input", () => { $("#q-titulo").textContent = "Consulta personalizada"; $("#q-desc").textContent = ""; $$(".consulta-btn").forEach(b => b.removeAttribute("aria-current")); ajustarAltura(); });

  escolher(0);
  const esq = await api("/esquema");
  $("#banco-sub").textContent = `SQLite do host com dados fictícios: ${bytes(esq.tamanho_db)} no banco e ${bytes(esq.tamanho_ndjson)} em ${esq.arquivos_ndjson} arquivos NDJSON. Escolha uma consulta pronta ou escreva a sua. O console é somente leitura: aceita SELECT, WITH e alguns PRAGMA.`;
  $("#esq-tam").textContent = `${esq.objetos.filter(o => o.tipo === "table").length} tabelas, ${esq.objetos.filter(o => o.tipo === "view").length} view, ${esq.objetos.filter(o => o.tipo === "index").length} índices`;
  $("#esq-lista").innerHTML = esq.objetos.filter(o => o.colunas).map(o => `<details>
      <summary><b>${esc(o.nome)}</b><span>${o.tipo === "view" ? "view, " : ""}${num(o.linhas)} linhas</span></summary>
      <ul>${o.colunas.map(c => `<li>${esc(c.nome)}${c.pk ? " (pk)" : ""}<span>${esc(c.tipo || "")}</span></li>`).join("")}</ul>
    </details>`).join("");
}

// ================================================================ tela: arquitetura
async function telaArquitetura() {
  pagina().innerHTML = `
    <div class="cab">
      <h1>Arquitetura</h1>
      <p class="sub">Projeto acadêmico: um host central que recebe eventos de segurança de vários servidores. Os servidores e os eventos são fictícios; o caminho que os dados percorrem é real e está rodando agora.</p>
    </div>

    <div class="fluxo" id="fluxo">
      <div class="no"><h3>Clientes</h3><p>Cada servidor roda o cliente CyberDesk, que transforma o que acontece na máquina em eventos JSON.</p><span class="vivo" id="v-cli"></span></div>
      <div class="seta" aria-hidden="true"><svg viewBox="0 0 16 16"><path d="M8 2v12M3 9l5 5 5-5"/></svg></div>
      <div class="no"><h3>Envio em NDJSON</h3><p>Lotes com um JSON por linha via <code>POST /cyberdesk/api/ingest/&lt;servidor&gt;</code>.</p><span class="vivo">application/x-ndjson</span></div>
      <div class="seta" aria-hidden="true"><svg viewBox="0 0 16 16"><path d="M8 2v12M3 9l5 5 5-5"/></svg></div>
      <div class="no"><h3>Um arquivo por servidor</h3><p>O host só anexa o lote ao fim de <code>ndjson/&lt;servidor&gt;.ndjson</code>. Receber não depende do banco.</p><span class="vivo" id="v-arq"></span></div>
      <div class="seta" aria-hidden="true"><svg viewBox="0 0 16 16"><path d="M8 2v12M3 9l5 5 5-5"/></svg></div>
      <div class="no destaque"><h3>Ingestor por offset</h3><p>A cada ciclo, retoma cada arquivo do byte onde parou e lê só linhas completas.</p><span class="vivo" id="v-ing"></span></div>
      <div class="seta" aria-hidden="true"><svg viewBox="0 0 16 16"><path d="M8 2v12M3 9l5 5 5-5"/></svg></div>
      <div class="no"><h3>SQLite do host</h3><p>Servidores, endereços, caminhos, offsets, configurações, leituras e eventos.</p><span class="vivo" id="v-db"></span></div>
      <div class="seta" aria-hidden="true"><svg viewBox="0 0 16 16"><path d="M8 2v12M3 9l5 5 5-5"/></svg></div>
      <div class="no"><h3>Painel e consultas</h3><p>Tudo o que aparece nesta interface sai de consultas ao SQLite.</p><span class="vivo">Flask + JavaScript</span></div>
    </div>

    <section class="secao-arq">
      <h2>1. O cliente envia NDJSON</h2>
      <div class="texto"><p>NDJSON é JSON delimitado por nova linha: cada linha é um objeto completo e independente. Isso permite <strong>acrescentar</strong> eventos ao fim do arquivo sem reescrever nada e ler o arquivo aos pedaços, linha a linha. Esta é a última linha que chegou de um dos servidores:</p></div>
      <pre class="json" id="linha-exemplo" style="margin-top:12px">…</pre>
      <div class="painel" style="margin-top:12px"><div class="rolagem"><table class="tab">
        <thead><tr><th>Campo</th><th>Para que serve</th></tr></thead>
        <tbody>
          <tr><td class="mono">v</td><td>Versão do formato da linha (protocolo). O host sabe interpretar a versão 1.</td></tr>
          <tr><td class="mono">ts</td><td>Quando aconteceu no servidor, em UTC (ISO 8601).</td></tr>
          <tr><td class="mono">host, cliente</td><td>Quem enviou e com qual versão do cliente. O host atualiza a versão no cadastro a partir daqui.</td></tr>
          <tr><td class="mono">seq</td><td>Contador do cliente, crescente. Ajuda a perceber lacunas.</td></tr>
          <tr><td class="mono">tipo, sev</td><td>Classificação do evento e severidade (critica, alta, media, baixa, info).</td></tr>
          <tr><td class="mono">origem, usuario, msg</td><td>Detalhes comuns. Campos extras (porta, rota, arquivo…) vão para a coluna <code>dados</code> como JSON.</td></tr>
        </tbody></table></div></div>
    </section>

    <section class="secao-arq">
      <h2>2. Cadastrar um servidor cria o arquivo dele</h2>
      <div class="texto"><p>Ao cadastrar, o host cria <code>ndjson/&lt;servidor&gt;.ndjson</code> vazio e grava no SQLite o <strong>endereço do cliente</strong>, o <strong>caminho do arquivo</strong> e o <strong>offset 0</strong>. A partir daí, tudo o que o cliente mandar é anexado a esse arquivo. O SQLite funciona como o catálogo: diz onde está o "banco" de cada servidor e até onde ele já foi lido.</p></div>
    </section>

    <section class="secao-arq">
      <h2>3. O ingestor lê por offset</h2>
      <div class="texto"><p>Offset é a posição, em bytes, até onde o arquivo já foi processado. A cada <span id="v-intervalo">5</span> segundos o ingestor faz, para cada servidor:</p></div>
      <ol class="passos-lista texto">
        <li>Consulta o tamanho atual do arquivo. <strong>Tamanho menos offset</strong> é o que falta ler (o atraso).</li>
        <li>Abre o arquivo e faz <code>seek(offset)</code>: pula direto para o primeiro byte não lido, sem reler o começo.</li>
        <li>Lê no máximo <span id="v-max">32 KB</span> e corta no último <code>\\n</code>. Uma linha sem quebra pode estar sendo escrita agora e fica para o próximo ciclo.</li>
        <li>Valida cada linha. Linha que não é JSON válido é contada como inválida e descartada, sem travar o resto.</li>
        <li>Grava os eventos, o novo offset e o registro da leitura <strong>na mesma transação</strong>. Se algo falhar, nada é gravado e o offset não anda: nenhuma linha é perdida nem duplicada.</li>
      </ol>
      <div class="painel" style="margin-top:14px">
        <header><h2>Ao vivo: <a id="demo-link"></a></h2><p>Atualiza a cada 5 segundos</p></header>
        <div class="painel-corpo" id="demo-trilha"></div>
        <div class="ndjson" id="demo-linhas"></div>
      </div>
      <pre class="codigo"><span class="c"># cyberdesk/host.py (resumo de ler_servidor)</span>
tamanho = os.stat(caminho).st_size
<span class="k">with</span> open(caminho, <span class="k">"rb"</span>) <span class="k">as</span> f:
    f.seek(offset)                              <span class="c"># retoma de onde parou</span>
    bloco = f.read(min(tamanho - offset, max_bytes))
fim = bloco.rfind(b<span class="k">"\\n"</span>)                       <span class="c"># só linhas completas</span>
<span class="k">for</span> linha <span class="k">in</span> bloco[:fim + 1].split(b<span class="k">"\\n"</span>)[:-1]:
    ev = json.loads(linha)                      <span class="c"># inválida -> erros += 1</span>
    novos.append(...)
novo_offset = offset + fim + 1
<span class="c"># uma transação: INSERT eventos + UPDATE servidores.offset_bytes + INSERT leituras</span></pre>
    </section>

    <section class="secao-arq">
      <h2>4. O que fica no SQLite</h2>
      <div class="painel"><div class="rolagem"><table class="tab">
        <thead><tr><th>Tabela</th><th>Guarda</th><th class="num">Linhas agora</th></tr></thead>
        <tbody id="tabelas">
          <tr><td class="mono">servidores</td><td>Cadastro: endereço do cliente, caminho do NDJSON, offset, tamanho visto, se a leitura está ativa</td><td class="num" data-t="servidores"></td></tr>
          <tr><td class="mono">configuracoes</td><td>Parâmetros do host: intervalo do ciclo, limite por leitura, limites de atraso, retenção, versão mínima</td><td class="num" data-t="configuracoes"></td></tr>
          <tr><td class="mono">leituras</td><td>Um registro por ciclo com dados novos: offset de, offset até, linhas, inválidas, duração</td><td class="num" data-t="leituras"></td></tr>
          <tr><td class="mono">eventos</td><td>Eventos já interpretados, com o byte da linha de origem (offset_linha) para rastreio</td><td class="num" data-t="eventos"></td></tr>
          <tr><td class="mono">v_servidores</td><td>View que calcula o atraso (tamanho − offset) e o status a partir das configurações</td><td class="num" data-t="v_servidores"></td></tr>
        </tbody></table></div></div>
      <p class="nota" style="margin-top:8px">A tela <a href="#/banco">Banco de dados</a> roda consultas diretamente nesse arquivo, em modo somente leitura.</p>
    </section>

    <section class="secao-arq">
      <h2>5. Por que ler por offset</h2>
      <ul class="vantagens">
        <li><b>Não relê o que já leu</b>O custo de cada ciclo depende do que chegou de novo, não do tamanho do arquivo.</li>
        <li><b>Retoma depois de parar</b>Se o host reinicia ou a leitura é pausada, continua do offset salvo. Teste com o botão "Pausar leitura" na página de um servidor.</li>
        <li><b>Atraso mensurável</b>Tamanho menos offset diz exatamente quantos bytes faltam. É o que a tela mostra como pendente.</li>
        <li><b>Receber e processar são separados</b>Um pico de envios só aumenta o arquivo; o ingestor alcança no seu ritmo.</li>
        <li><b>Linha incompleta não quebra nada</b>O corte no último \\n garante que só linhas inteiras são interpretadas.</li>
        <li><b>Rastreável</b>Cada evento guarda o byte de origem. Dá para voltar do banco até a linha exata que o cliente enviou.</li>
      </ul>
    </section>

    <section class="secao-arq">
      <h2>6. O que é simulado nesta demonstração</h2>
      <div class="texto">
        <p>Os <strong>24 servidores iniciais e seus eventos são fictícios</strong>. Os clientes rodam como uma thread dentro do próprio host e chamam a mesma função de recebimento que a rota HTTP usa. O histórico de 14 dias é gerado na inicialização, escrevendo nos arquivos e lendo-os por offset hora a hora, para que as tabelas tenham dados realistas.</p>
        <p>Há três situações montadas de propósito: <strong>mail-01</strong> parou de enviar (sem sinal), <strong>backup-01</strong> está com a leitura pausada (o arquivo cresce e o offset fica para trás) e <strong>crm-01</strong> usa um cliente antigo que às vezes envia linhas cortadas (contadas como inválidas).</p>
        <p>O banco e os arquivos são recriados a cada novo deploy.</p>
      </div>
    </section>

    <section class="secao-arq">
      <h2>Estrutura do código</h2>
      <div class="painel"><div class="arvore"><b>cyberdesk/</b>
├── <b>cliente.py</b>     cliente: gera eventos e serializa em NDJSON
├── <b>host.py</b>        recebimento, ingestor por offset, SQLite e API
├── <b>mock.py</b>        frota fictícia e geração do histórico
└── <b>web/</b>           esta interface (HTML, CSS, JavaScript, Chart.js)
<b>data/cyberdesk/</b>     criado ao iniciar, fora do Git
├── cyberdesk.db    SQLite
└── ndjson/         um arquivo .ndjson por servidor</div></div>
    </section>`;

  let demoId = null;
  async function carregar() {
    const [v, esq, srvs] = await Promise.all([api("/visao?janela=24h"), api("/esquema"), api("/servidores")]);
    const total = srvs.length, online = srvs.filter(s => s.status === "online").length;
    $("#v-cli").textContent = `${total} servidores, ${online} online`;
    $("#v-arq").textContent = `${esq.arquivos_ndjson} arquivos, ${bytes(esq.tamanho_ndjson)}`;
    $("#v-ing").textContent = `${num(v.kpis.linhas_5min)} linhas em 5 min`;
    const ev = esq.objetos.find(o => o.nome === "eventos");
    $("#v-db").textContent = `${num(ev ? ev.linhas : 0)} eventos, ${bytes(esq.tamanho_db)}`;
    esq.objetos.forEach(o => { const c = $(`[data-t="${o.nome}"]`); if (c) c.textContent = num(o.linhas); });
    if (estado.meta) { /* nada */ }
    if (!demoId) {
      const alvo = srvs.filter(s => s.status === "online").sort((a, b) => b.eventos_24h - a.eventos_24h)[0] || srvs[0];
      demoId = alvo.id;
      $("#demo-link").textContent = alvo.hostname;
      $("#demo-link").href = `#/servidores/${alvo.id}`;
    }
    const s = srvs.find(x => x.id === demoId);
    const arq = await api(`/servidores/${demoId}/ndjson?n=3`);
    $("#demo-trilha").innerHTML = trilha(s, true);
    const l = (x, c) => `<li class="${c}"><span class="off">${num(x.offset)}</span><span>${esc(x.texto)}</span></li>`;
    $("#demo-linhas").innerHTML = `<ol>${arq.lidas.map(x => l(x, "lida")).join("")}<li class="ponteiro"><span class="off">${num(arq.offset)}</span><span>offset salvo: próxima leitura começa aqui</span></li>${arq.pendentes.map(x => l(x, "pendente")).join("")}</ol>`;
    const ultima = arq.pendentes.length ? arq.pendentes[arq.pendentes.length - 1] : arq.lidas[arq.lidas.length - 1];
    if (ultima) { try { $("#linha-exemplo").textContent = ultima.texto; } catch { /* */ } }
  }
  try {
    const cfg = await enviar("/sql", { sql: "SELECT chave, valor FROM configuracoes WHERE chave IN ('intervalo_leitura_s','max_bytes_por_ciclo')" });
    cfg.linhas.forEach(([k, v]) => { if (k === "intervalo_leitura_s") $("#v-intervalo").textContent = v; else $("#v-max").textContent = bytes(+v); });
  } catch { /* mantém os valores padrão do texto */ }
  await carregar();
  repetir(carregar, 5000);
}

// ================================================================ início
document.addEventListener("click", e => { if (e.target.closest("[data-fechar]")) fecharGaveta(); });
document.addEventListener("keydown", e => { if (e.key === "Escape" && !$("#gaveta").hidden) fecharGaveta(); });
window.addEventListener("hashchange", navegar);
montarNav();
statusHost();
setInterval(() => { if (!document.hidden) statusHost(); }, 5000);
if (!location.hash) history.replaceState(null, "", "#/visao");
navegar();
