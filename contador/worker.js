/* Contador anônimo do catálogo Rede Presentes (Cloudflare Worker).
   Guarda só: tipo do clique + código do produto + mês. Sem cookies, sem IP, sem dados pessoais.
   Tipos: v = visita, a = adicionou ao orçamento, q = perguntou no WhatsApp, o = enviou o orçamento.
   Precisa de: KV com o nome CONTAGEM, segredo GITHUB_TOKEN e um cron diário. */

const SITE = 'https://catalogo.redepresentes.workers.dev';
const REPO = 'anagazoli/catalogo';
const BRANCH = 'dados';          // branch separada, o site não é afetado
const ARQUIVO = 'counts.json';
const TIPOS = ['v', 'a', 'q', 'o'];

const CORS = { 'Access-Control-Allow-Origin': SITE, 'Access-Control-Allow-Methods': 'POST, OPTIONS', 'Access-Control-Allow-Headers': 'content-type' };

function mes() {
  // mês no horário de Brasília
  const d = new Date(Date.now() - 3 * 3600 * 1000);
  return d.toISOString().slice(0, 7);
}

async function soma(env, chave) {
  const atual = parseInt((await env.CONTAGEM.get(chave)) || '0', 10);
  await env.CONTAGEM.put(chave, String(atual + 1));
}

export default {
  async fetch(req, env) {
    if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: CORS });
    if (req.method !== 'POST') return new Response('ok', { status: 200 });
    if ((req.headers.get('Origin') || '') !== SITE) return new Response(null, { status: 204 });
    let corpo;
    try {
      const txt = await req.text();
      if (txt.length > 2000) return new Response(null, { status: 204 });
      corpo = JSON.parse(txt);
    } catch (e) { return new Response(null, { status: 204 }); }
    const t = corpo && corpo.t;
    if (!TIPOS.includes(t)) return new Response(null, { status: 204 });
    const m = mes();
    if (t === 'v') {
      await soma(env, `c:${m}:v:-`);
    } else {
      const ids = Array.isArray(corpo.i) ? corpo.i.slice(0, 40) : [];
      const vistos = new Set();
      for (const id of ids) {
        const s = String(id);
        if (!/^[0-9A-Za-z_-]{1,12}$/.test(s) || vistos.has(s)) continue;
        vistos.add(s);
        await soma(env, `c:${m}:${t}:${s}`);
      }
      if (t === 'o' && vistos.size) await soma(env, `c:${m}:pedidos:-`);
    }
    return new Response(null, { status: 204, headers: CORS });
  },

  // roda uma vez por dia: junta tudo em counts.json e guarda no GitHub (branch "dados")
  async scheduled(event, env) {
    const dados = {};
    let cursor;
    do {
      const r = await env.CONTAGEM.list({ prefix: 'c:', cursor });
      for (const k of r.keys) {
        const [, mm, t, id] = k.name.split(':');
        const n = parseInt((await env.CONTAGEM.get(k.name)) || '0', 10);
        dados[mm] = dados[mm] || {};
        dados[mm][t] = dados[mm][t] || {};
        dados[mm][t][id] = n;
      }
      cursor = r.list_complete ? undefined : r.cursor;
    } while (cursor);
    const conteudo = JSON.stringify({ atualizado: new Date().toISOString(), meses: dados }, null, 1);

    const h = { Authorization: `Bearer ${env.GITHUB_TOKEN}`, 'User-Agent': 'contador-rede', Accept: 'application/vnd.github+json' };
    const api = `https://api.github.com/repos/${REPO}`;
    // garante a branch "dados"
    let ref = await fetch(`${api}/git/ref/heads/${BRANCH}`, { headers: h });
    if (ref.status === 404) {
      const main = await (await fetch(`${api}/git/ref/heads/main`, { headers: h })).json();
      const c = await fetch(`${api}/git/refs`, { method: 'POST', headers: h, body: JSON.stringify({ ref: `refs/heads/${BRANCH}`, sha: main.object.sha }) });
      if (!c.ok) throw new Error('não criou a branch: ' + c.status);
    }
    // pega o sha do arquivo, se já existir
    let sha;
    const g = await fetch(`${api}/contents/${ARQUIVO}?ref=${BRANCH}`, { headers: h });
    if (g.ok) {
      const j = await g.json();
      sha = j.sha;
      const antigo = atob(j.content.replace(/\n/g, ''));
      const velho = JSON.parse(antigo).meses;
      if (JSON.stringify(velho) === JSON.stringify(dados)) return; // nada mudou
    }
    const corpo = { message: 'Contagem do catálogo', branch: BRANCH, content: btoa(unescape(encodeURIComponent(conteudo))) };
    if (sha) corpo.sha = sha;
    const p = await fetch(`${api}/contents/${ARQUIVO}`, { method: 'PUT', headers: h, body: JSON.stringify(corpo) });
    if (!p.ok) throw new Error('não gravou no GitHub: ' + p.status + ' ' + (await p.text()));
  },
};
