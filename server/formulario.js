/**
 * Formulário de onboarding das franquias (onboard.7bee.ai).
 *
 * No formulário que a franquia recebe para enviar os documentos há o item
 * "Acesso da 7Bee criado no sistema do Cartão de TODOS (CTN)" (ctn_acesso_ok).
 * Normalmente o CS orienta esse passo, mas às vezes a franquia faz antes. Aqui o
 * CRM confere o formulário e, quando a franquia já confirmou, marca a tarefa CTN
 * como feita. O card continua na coluna em que está e a esteira pula o CTN
 * quando chegar a vez dele.
 *
 * O formulário guarda tudo numa planilha do Google, servida por um Apps Script.
 * As duas ações usadas aqui (listarFranquias e carregarProgresso) são as mesmas
 * que a página da franquia usa e não pedem token. Do progresso, o CRM só lê o
 * item do CTN; nada mais é guardado.
 *
 *   CRM_FORMULARIO_URL           endereço /exec do Apps Script do onboarding
 *   CRM_FORMULARIO_INTERVALO_MIN de quantos em quantos minutos conferir (padrão 30; 0 desliga)
 */
import { all, gravarAjuste, lerAjuste } from './db.js';
import { setTask } from './onboarding.js';

const URL_PADRAO = 'https://script.google.com/macros/s/AKfycbymRHYLUGIR4pGbAXJbtd6qm2FR6hkBd4PdzF14xYCAoZHz0xtSdnNpWD3wUxpzxiMj0g/exec';
const URL = process.env.CRM_FORMULARIO_URL ?? URL_PADRAO;
const INTERVALO_MIN = Number(process.env.CRM_FORMULARIO_INTERVALO_MIN ?? 30);
const ITEM_CTN = 'ctn_acesso_ok';
const ATOR = 'formulário de onboarding';
const AJUSTE = 'formulario_ultima_conferencia';

export const configurado = Boolean(URL);

/* ------------------------------ nomes das unidades ----------------------------
   O CRM chama a franquia de "Barra de São Francisco ES"; a planilha, de
   "CDT BARRA DE SÃO FRANCISCO" (ou "CDT GURIRIES"). Comparamos sem acento, sem
   o prefixo CDT, sem espaços e, se preciso, sem a sigla do estado no fim. */
const UFS = 'AC AL AP AM BA CE DF ES GO MA MT MS MG PA PB PR PE PI RJ RN RS RO RR SC SP SE TO'.split(' ');

export function normalizar(nome) {
  return String(nome ?? '')
    .normalize('NFD').replace(/[̀-ͯ]/g, '')
    .toUpperCase()
    .replace(/^\s*(IA\s+)?CDT(\.IA)?\b[\s\-–—:|]*/, '')
    .replace(/[^A-Z0-9 ]/g, ' ')
    .replace(/Y/g, 'I') // "Del Rey" e "Del Rei"
    .trim();
}

function variantes(nome) {
  const n = normalizar(nome);
  const junto = n.replace(/\s+/g, '');
  const palavras = n.split(/\s+/);
  const semUf = palavras.length > 1 && UFS.includes(palavras.at(-1)) ? palavras.slice(0, -1).join('') : junto;
  return [...new Set([junto, semUf])].filter(Boolean);
}

/** Acha a unidade do formulário que corresponde ao nome da franquia no CRM, ou null. */
export function acharUnidade(nomeNoCrm, unidades) {
  const indice = new Map();
  for (const u of unidades) for (const v of variantes(u)) if (!indice.has(v)) indice.set(v, u);
  for (const v of variantes(nomeNoCrm)) if (indice.has(v)) return indice.get(v);
  // Último recurso: um nome contém o outro (ex.: "Mogi" e "Mogi das Cruzes"), desde que só uma unidade case.
  const alvo = variantes(nomeNoCrm).at(-1);
  if (!alvo || alvo.length < 4) return null;
  const parecidas = unidades.filter((u) => variantes(u).some((v) => v.startsWith(alvo) || alvo.startsWith(v)));
  return parecidas.length === 1 ? parecidas[0] : null;
}

/* ------------------------------- Apps Script ------------------------------- */

async function chamar(acao, extra = {}, timeout = 60000) {
  const res = await fetch(URL, {
    method: 'POST',
    // text/plain evita o preflight; é o mesmo formato que a página da franquia usa.
    headers: { 'content-type': 'text/plain;charset=utf-8' },
    body: JSON.stringify({ acao, ...extra }),
    redirect: 'follow',
    signal: AbortSignal.timeout(timeout)
  });
  if (!res.ok) throw new Error(`o formulário respondeu com erro ${res.status}`);
  return res.json();
}

async function listarUnidades() {
  const lista = await chamar('listarFranquias', {}, 120000); // com ~30 unidades leva uns 20 s
  if (!Array.isArray(lista)) throw new Error('o formulário devolveu a lista de unidades num formato inesperado');
  return lista.map((u) => String(u.franquia ?? '').trim()).filter((u) => normalizar(u));
}

/** Data em que a franquia confirmou o acesso do CTN, ou null se ainda não confirmou. */
async function ctnConfirmado(unidade) {
  const progresso = await chamar('carregarProgresso', { franquia: unidade.replace(/^CDT\s+/i, '') });
  const item = progresso?.[ITEM_CTN];
  if (!item || !String(item.valor ?? '').trim()) return null;
  return item.data || new Date().toISOString();
}

const ddmmaaaa = (iso) => {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? '' : d.toLocaleDateString('pt-BR', { timeZone: 'America/Sao_Paulo' });
};

/* -------------------------------- conferência ------------------------------ */

let rodando = null;

/**
 * Confere o formulário das franquias em andamento cuja tarefa CTN ainda não foi
 * feita. Devolve o que encontrou, para a tela e para o log.
 */
export function conferir() {
  if (rodando) return rodando;
  rodando = (async () => {
    const candidatas = await all(`
      SELECT o.id, o.franchise_name
      FROM onboardings o JOIN onboarding_tasks t ON t.onboarding_id = o.id AND t.task_key = 'ctn'
      WHERE o.situacao = 'ativo' AND o.stage <> 'concluido' AND t.status <> 'feito'
      ORDER BY o.id`);
    const resultado = { conferidas: 0, marcadas: [], sem_unidade: [], erros: [] };
    if (!candidatas.length) return fechar(resultado);

    const unidades = await listarUnidades();
    for (const o of candidatas) {
      const unidade = acharUnidade(o.franchise_name, unidades);
      if (!unidade) { resultado.sem_unidade.push(o.franchise_name); continue; }
      try {
        resultado.conferidas += 1;
        const quando = await ctnConfirmado(unidade);
        if (!quando) continue;
        await setTask(o.id, 'ctn', {
          status: 'feito',
          note: `Feito pela franquia: confirmado no formulário de onboarding em ${ddmmaaaa(quando)}.`,
          actor: ATOR,
          manterEtapa: true
        });
        resultado.marcadas.push(o.franchise_name);
      } catch (err) {
        resultado.erros.push({ franquia: o.franchise_name, erro: err.message });
      }
    }
    return fechar(resultado);
  })();
  return rodando.finally(() => { rodando = null; });
}

async function fechar(resultado) {
  const quando = new Date().toISOString();
  await gravarAjuste(AJUSTE, quando);
  if (resultado.marcadas.length) console.log(`Formulário: CTN feito pela franquia em ${resultado.marcadas.join(', ')}.`);
  if (resultado.erros.length) console.error('Formulário: falhas ao conferir', resultado.erros);
  return { ...resultado, conferido_em: quando };
}

export async function ultimaConferencia() {
  return lerAjuste(AJUSTE);
}

/** Confere na subida do servidor e depois a cada CRM_FORMULARIO_INTERVALO_MIN minutos. */
export function agendar() {
  if (!configurado || !(INTERVALO_MIN > 0)) return;
  const rodar = () => conferir().catch((err) => console.error('Formulário: não consegui conferir:', err.message));
  setTimeout(rodar, 15_000).unref?.();
  setInterval(rodar, INTERVALO_MIN * 60_000).unref?.();
}
