import { createServer } from 'node:http';
import { readFile, access } from 'node:fs/promises';
import { extname, join, normalize, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as api from './api.js';
import * as onb from './onboarding.js';
import * as baileys from './whatsapp.js';
import * as evolution from './evolution.js';
import * as pausas from './pausas.js';
import { verificarBanco } from './db.js';
import * as auth from './auth.js';
import * as formulario from './formulario.js';
import * as franquias from './franquias.js';
import * as n8n from './n8n.js';
import * as campanhas from './campanhas.js';
import * as esteira from './esteira-mensagens.js';

// Card que avança na esteira manda no grupo a mensagem padrão da nova etapa.
onb.aoAvancarEtapa(esteira.aoAvancar);

// Com a Evolution configurada, a tela do WhatsApp lê da instância dela; sem ela, usa o QR code.
const whats = evolution.configurado ? evolution : baileys;

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const publicDir = join(root, 'public');
const PORT = Number(process.env.PORT ?? 3000);
const TOKEN = process.env.CRM_TOKEN ?? '';
// Responsável padrão quando a ação não vem de um usuário logado (agente, importação).
const CS_PADRAO = process.env.CRM_CS_PADRAO ?? 'Guilherme';

const MIME = {
  '.gif': 'image/gif',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon'
};

function send(res, status, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8' });
  res.end(body);
}

async function readJson(req) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 1_000_000) throw Object.assign(new Error('Corpo da requisição muito grande.'), { status: 413 });
    chunks.push(chunk);
  }
  if (!chunks.length) return {};
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    throw Object.assign(new Error('JSON inválido.'), { status: 400 });
  }
}

async function serveStatic(req, res, pathname) {
  const rel = pathname === '/' ? 'index.html' : normalize(pathname).replace(/^(\.\.[/\\])+/, '').replace(/^\//, '');
  const file = join(publicDir, rel);
  if (!file.startsWith(publicDir)) {
    res.writeHead(403).end('Forbidden');
    return;
  }
  try {
    const content = await readFile(file);
    res.writeHead(200, { 'content-type': MIME[extname(file)] ?? 'application/octet-stream', 'cache-control': 'no-cache' });
    res.end(content);
  } catch {
    res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' });
    res.end('Não encontrado');
  }
}

// Entrada de mensagens e decisões do agente: protegida por token quando CRM_TOKEN estiver definido.
function webhookAuthorized(req) {
  if (!TOKEN) return true;
  const header = req.headers.authorization ?? '';
  return header === `Bearer ${TOKEN}` || req.headers['x-crm-token'] === TOKEN;
}

// Corpo JSON com o ator preso ao usuário logado: o navegador não escolhe em nome de quem age.
async function lerCorpo(req) {
  const body = await readJson(req);
  if (req.usuario && body && typeof body === 'object') body.actor = req.usuario.nome;
  return body;
}

const PUBLICAS = new Set(['/api/health', '/api/config', '/api/marca']);

const server = createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host ?? 'localhost'}`);
  const { pathname } = url;
  const q = Object.fromEntries(url.searchParams);

  if (!pathname.startsWith('/api/')) return serveStatic(req, res, pathname);

  try {
    // Quem chama: o agente (CRM_TOKEN) ou uma pessoa logada (Supabase Auth).
    // Rotas públicas não exigem nada; as do agente conferem o token adiante, como antes.
    req.usuario = null;
    const doAgente = Boolean(TOKEN) && webhookAuthorized(req);
    if (!PUBLICAS.has(pathname) && !doAgente) req.usuario = await auth.usuarioDoPedido(req);

    if (pathname === '/api/config' && req.method === 'GET') return send(res, 200, auth.configPublica());
    if (pathname === '/api/eu' && req.method === 'GET') return send(res, 200, req.usuario);
    if (pathname === '/api/eu' && req.method === 'PATCH') {
      if (!req.usuario) return send(res, 401, { error: 'Entre no CRM para continuar.' });
      return send(res, 200, await auth.atualizarNome(req.usuario.id, (await readJson(req)).nome));
    }
    if (pathname === '/api/usuarios' && req.method === 'GET') return send(res, 200, await auth.listarEquipe());

    const idMatch = pathname.match(/^\/api\/(messages|contacts)\/(\d+)(\/[a-z]+)?$/);

    // Pausa do agente por grupo (a franquia percebeu que é robô).
    if (pathname.startsWith('/api/agent/')) {
      const acao = pathname.slice('/api/agent/'.length);
      // Tela do CRM: ver e reativar.
      if (acao === 'pausas' && req.method === 'GET') return send(res, 200, await pausas.listarPausas());
      if (acao === 'pausas/retomar' && req.method === 'POST') {
        const body = await lerCorpo(req);
        return send(res, 200, await pausas.retomar(body.group_id, { por: body.actor ?? CS_PADRAO }));
      }
      // Fluxo do agente (n8n): protegido pelo token.
      const doFluxo = ['pausa', 'envio', 'mensagem-do-guilherme', 'contexto', 'etapa'];
      if (doFluxo.includes(acao) && !webhookAuthorized(req)) return send(res, 401, { error: 'Token inválido.' });
      if (acao === 'contexto' && req.method === 'GET') return send(res, 200, await pausas.contextoDoGrupo(q.group_id));
      if (acao === 'pausa' && req.method === 'GET') return send(res, 200, await pausas.pausaDoGrupo(q.group_id));
      if (acao === 'pausa' && req.method === 'POST') return send(res, 200, await pausas.pausar(await lerCorpo(req)));
      if (acao === 'envio' && req.method === 'POST') return send(res, 200, await pausas.registrarEnvio(await lerCorpo(req)));
      // O agente identificou no grupo que a franquia concluiu uma tarefa da esteira.
      if (acao === 'etapa' && req.method === 'POST') return send(res, 200, await onb.etapaConcluidaPeloAgente(await lerCorpo(req)));
      if (acao === 'mensagem-do-guilherme' && req.method === 'POST') return send(res, 200, await pausas.mensagemDoGuilherme(await lerCorpo(req)));
    }

    // Fila do agente: mensagens que ainda esperam uma decisão.
    if (pathname === '/api/agent/queue' && req.method === 'GET') {
      if (!webhookAuthorized(req)) return send(res, 401, { error: 'Token inválido.' });
      return send(res, 200, await api.listMessages({ ...q, aguardando_agente: '1', sort: q.sort ?? 'recente' }));
    }

    if (pathname === '/api/health') return send(res, 200, { ok: true });
    // Logo da abelha: o GIF animado tem prioridade; sem ele, vale a arte parada.
    if (pathname === '/api/marca' && req.method === 'GET') {
      const existe = (nome) => access(join(publicDir, 'assets', nome)).then(() => true, () => false);
      if (await existe('abelha.gif')) return send(res, 200, { abelha: '/assets/abelha.gif', animada: true });
      for (const nome of ['abelha.webp', 'abelha.png']) {
        if (await existe(nome)) return send(res, 200, { abelha: `/assets/${nome}`, animada: false });
      }
      return send(res, 200, { abelha: null, animada: false });
    }
    if (pathname === '/api/onboarding/meta' && req.method === 'GET') return send(res, 200, onb.onboardingMeta);
    // Formulário de onboarding da franquia: CTN feito antes da hora vira tarefa concluída.
    if (pathname === '/api/onboarding/formulario' && req.method === 'GET') {
      return send(res, 200, { ultima_conferencia: await formulario.ultimaConferencia() });
    }
    if (pathname === '/api/onboarding/formulario/conferir' && req.method === 'POST') {
      return send(res, 200, await formulario.conferir());
    }
    // Carteira de franquias: ficha com acessos, agentes, campanhas e atendimento.
    if (pathname.startsWith('/api/franquias')) {
      if (pathname === '/api/franquias' && req.method === 'GET') return send(res, 200, await franquias.carteira(q));
      if (pathname === '/api/franquias/atualizar' && req.method === 'POST') {
        // O n8n responde em segundos; o formulário leva alguns minutos e segue em segundo plano.
        formulario.lerAcessos().catch((err) => console.error('Formulário: não consegui ler os acessos:', err.message));
        const leitura = await n8n.atualizar().catch((err) => ({ erro: err.message }));
        return send(res, 200, { n8n: leitura?.erro ? { erro: leitura.erro } : { lido_em: leitura?.lido_em ?? null }, formulario: 'lendo' });
      }
      // Campanhas da franquia: rodando agora, próximas e observações.
      const camp = pathname.match(/^\/api\/franquias\/(\d+)\/campanhas\/(atuais|observacoes|futuras)(?:\/(\d+)(\/comecar)?)?$/);
      if (camp) {
        const [, rawId, parte, item, comecar] = camp;
        const id = Number(rawId);
        const actor = req.usuario?.nome ?? CS_PADRAO;
        const body = req.method === 'DELETE' ? {} : await lerCorpo(req);
        if (parte === 'atuais' && req.method === 'PUT') return send(res, 200, await campanhas.definirAtuais(id, { campanhas: body.campanhas ?? [], actor }));
        if (parte === 'observacoes' && req.method === 'PUT') return send(res, 200, await campanhas.salvarObservacoes(id, { texto: body.texto ?? '', actor }));
        if (parte === 'futuras' && !item && req.method === 'POST') return send(res, 201, await campanhas.adicionarFutura(id, { ...body, actor }));
        if (parte === 'futuras' && item && comecar && req.method === 'POST') return send(res, 200, await campanhas.comecar(id, Number(item), { manter: body.manter ?? [], actor }));
        if (parte === 'futuras' && item && !comecar && req.method === 'PATCH') return send(res, 200, await campanhas.editarFutura(id, Number(item), { ...body, actor }));
        if (parte === 'futuras' && item && !comecar && req.method === 'DELETE') return send(res, 200, await campanhas.removerFutura(id, Number(item), { actor }));
      }
      const acesso = pathname.match(/^\/api\/franquias\/(\d+)\/acessos\/([a-z_]+)$/);
      if (acesso && req.method === 'PUT') {
        const body = await lerCorpo(req);
        return send(res, 200, await franquias.marcarAcesso(Number(acesso[1]), acesso[2], { ...body, actor: body.actor ?? CS_PADRAO }));
      }
      return send(res, 404, { error: 'Rota não encontrada.' });
    }
    // Mensagens automáticas da esteira: textos por etapa e chave geral de envio.
    if (pathname === '/api/esteira/mensagens' && req.method === 'GET') return send(res, 200, await esteira.listar());
    const msgEtapa = pathname.match(/^\/api\/esteira\/mensagens\/([a-z_]+)$/);
    if (msgEtapa && req.method === 'PUT') {
      const body = await lerCorpo(req);
      return send(res, 200, await esteira.salvar(msgEtapa[1], { texto: body.texto, ativo: body.ativo !== false, actor: req.usuario?.nome ?? CS_PADRAO }));
    }
    if (pathname === '/api/esteira/envio' && req.method === 'PUT') {
      return send(res, 200, await esteira.definirEnvio(Boolean((await lerCorpo(req)).ligado), { actor: req.usuario?.nome ?? CS_PADRAO }));
    }
    if (pathname === '/api/onboarding/stats' && req.method === 'GET') return send(res, 200, await onb.onboardingStats(q));

    if (pathname === '/api/onboarding') {
      if (req.method === 'GET') return send(res, 200, await onb.listOnboardings(q));
      if (req.method === 'POST') return send(res, 201, await onb.createOnboarding(await lerCorpo(req)));
    }

    // Entrada automática: um grupo novo no WhatsApp do CS vira um onboarding.
    if (pathname === '/api/onboarding/whatsapp-group' && req.method === 'POST') {
      if (!webhookAuthorized(req)) return send(res, 401, { error: 'Token inválido.' });
      return send(res, 201, await onb.fromWhatsappGroup(await lerCorpo(req)));
    }

    // Conexão com o WhatsApp do CS: Evolution API ou leitura de QR code.
    if (pathname.startsWith('/api/whatsapp/')) {
      const acao = pathname.slice('/api/whatsapp/'.length);
      // Eventos de grupo vindos da Evolution. O token pode vir no cabeçalho ou em ?token=.
      if (acao === 'evolution-webhook' && req.method === 'POST') {
        if (!evolution.configurado) return send(res, 404, { error: 'A Evolution não está configurada.' });
        if (TOKEN && !webhookAuthorized(req) && q.token !== TOKEN) return send(res, 401, { error: 'Token inválido.' });
        return send(res, 200, await evolution.receberEvento(await lerCorpo(req)));
      }
      if (acao === 'status' && req.method === 'GET') return send(res, 200, await whats.status());
      if (acao === 'conectar' && req.method === 'POST') return send(res, 200, await whats.conectar());
      if (acao === 'desconectar' && req.method === 'POST') return send(res, 200, await whats.desconectar());
      if (acao === 'grupos' && req.method === 'GET') return send(res, 200, await whats.listarGrupos());
      if (acao === 'importar' && req.method === 'POST') {
        const body = await lerCorpo(req);
        return send(res, 200, await whats.importar(body.grupos));
      }
      if (acao === 'simular-leitura' && req.method === 'POST') return send(res, 200, await whats.simularLeitura());
      if (acao === 'simular-grupo-novo' && req.method === 'POST') {
        const body = await lerCorpo(req);
        return send(res, 200, await whats.simularGrupoNovo(body.nome ?? 'Grupo novo'));
      }
      return send(res, 404, { error: 'Rota não encontrada.' });
    }

    const onbMatch = pathname.match(/^\/api\/onboarding\/(\d+)(?:\/(stage|activities|mensagem|envios|tasks\/[a-z_]+))?$/);
    if (onbMatch) {
      const id = Number(onbMatch[1]);
      const sub = onbMatch[2];
      if (sub === 'stage' && req.method === 'POST') {
        const body = await lerCorpo(req);
        return send(res, 200, await onb.moveStage(id, body.stage, {
          actor: body.actor ?? CS_PADRAO, enviar: body.enviar !== false, texto: body.texto ?? null
        }));
      }
      if (sub === 'activities' && req.method === 'GET') return send(res, 200, await onb.onboardingActivities(id));
      // Prévia da mensagem que sai ao mover o card para ?stage=, e o histórico de envios.
      if (sub === 'mensagem' && req.method === 'GET') return send(res, 200, await esteira.previa(await onb.getOnboarding(id), q.stage));
      if (sub === 'envios' && req.method === 'GET') return send(res, 200, await esteira.enviosDaFranquia(id));
      if (sub?.startsWith('tasks/') && req.method === 'PATCH') {
        return send(res, 200, await onb.setTask(id, sub.slice(6), await lerCorpo(req)));
      }
      if (!sub) {
        if (req.method === 'GET') return send(res, 200, await onb.getOnboarding(id));
        if (req.method === 'PATCH') return send(res, 200, await onb.updateOnboarding(id, await lerCorpo(req)));
        if (req.method === 'DELETE') return send(res, 200, await onb.deleteOnboarding(id));
      }
    }
    if (pathname === '/api/meta' && req.method === 'GET') return send(res, 200, api.meta);
    if (pathname === '/api/dashboard' && req.method === 'GET') return send(res, 200, await api.dashboard(q));

    if (pathname === '/api/messages') {
      if (req.method === 'GET') return send(res, 200, await api.listMessages(q));
      if (req.method === 'POST') {
        if (!webhookAuthorized(req)) return send(res, 401, { error: 'Token inválido.' });
        return send(res, 201, await api.createMessage(await lerCorpo(req)));
      }
    }

    if (pathname === '/api/contacts') {
      if (req.method === 'GET') return send(res, 200, await api.listContacts(q));
      if (req.method === 'POST') return send(res, 201, await api.createContact(await lerCorpo(req)));
    }

    if (idMatch) {
      const [, kind, rawId, sub] = idMatch;
      const id = Number(rawId);
      if (kind === 'messages') {
        if (sub === '/activities' && req.method === 'GET') return send(res, 200, await api.messageActivities(id));
        if (sub === '/rescore' && req.method === 'POST') return send(res, 200, await api.rescoreMessage(id));
        if (sub === '/agent' && req.method === 'POST') {
          if (!webhookAuthorized(req)) return send(res, 401, { error: 'Token inválido.' });
          return send(res, 200, await api.applyAgentDecision(id, await lerCorpo(req)));
        }
        if (sub === '/feedback' && req.method === 'POST') {
          return send(res, 200, await api.setHumanFeedback(id, await lerCorpo(req)));
        }
        if (sub) return send(res, 404, { error: 'Rota não encontrada.' });
        if (req.method === 'GET') return send(res, 200, await api.getMessage(id));
        if (req.method === 'PATCH') return send(res, 200, await api.updateMessage(id, await lerCorpo(req)));
        if (req.method === 'DELETE') return send(res, 200, await api.deleteMessage(id));
      } else {
        if (sub) return send(res, 404, { error: 'Rota não encontrada.' });
        if (req.method === 'GET') return send(res, 200, await api.getContact(id));
        if (req.method === 'PATCH') return send(res, 200, await api.updateContact(id, await lerCorpo(req)));
        if (req.method === 'DELETE') return send(res, 200, await api.deleteContact(id));
      }
    }

    return send(res, 404, { error: 'Rota não encontrada.' });
  } catch (err) {
    const status = err.status ?? 500;
    if (status >= 500) console.error(err);
    return send(res, status, { error: err.message ?? 'Erro interno.' });
  }
});

// Falha cedo se o Postgres não estiver acessível ou o schema não tiver sido aplicado.
await verificarBanco();

server.listen(PORT, () => {
  console.log(`CRM 7Bee rodando em http://localhost:${PORT}`);
  whats.retomarSessao();
  formulario.agendar();
  n8n.agendar();
  onb.ajustarEtapasAntigas()
    .then((n) => { if (n) console.log(`Esteira: ${n} card(s) saíram da antiga coluna CTN para Teste do agente de vendas.`); })
    .catch((err) => console.error('Esteira: não consegui ajustar a coluna CTN antiga:', err.message));
});
