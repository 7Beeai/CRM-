/**
 * Campanhas dos agentes de relacionamento, por franquia.
 *
 * As campanhas são padrão: cada uma tem o mesmo nome e a mesma descrição em
 * todas as franquias, e o catálogo fica aqui no código (CATALOGO). Por
 * franquia, o CS só escolhe:
 *   - o que está rodando agora;
 *   - as próximas campanhas, com data prevista;
 *   - observações, quando o texto ou a imagem da franquia foge do padrão.
 *
 * Enquanto o CS não marcar o que está rodando, vale o que o n8n mostra:
 * fluxo "CAMPANHA <CHAVE> - SIGLA" ligado conta como rodando (fonte n8n).
 */
import { all, one, run, tx, log } from './db.js';
import * as n8n from './n8n.js';

// Catálogo padrão. Para incluir uma campanha nova, acrescente aqui.
// `n8n` é a chave do fluxo "CAMPANHA <CHAVE> - SIGLA" ou "DISPAROS CAMPANHA <CHAVE> - SIGLA".
export const CATALOGO = [
  { key: 'download_app', nome: 'Download do app', descricao: 'Leva os clientes a baixar o aplicativo.' },
  { key: 'sorteio_casa', nome: 'Sorteio da casa (Casa de Todos)', descricao: 'Divulga o sorteio da casa da Casa de Todos.' },
  { key: 'black_november', nome: 'Black November', descricao: 'Oferta de novembro.', n8n: 'BLACK' },
  { key: 'desenrola', nome: 'Desenrola', descricao: 'Renegociação de débitos.', n8n: 'DESENROLA' },
  { key: 'dia_da_beleza', nome: 'Dia da Beleza', descricao: 'Campanha do Dia da Beleza.', n8n: 'DIA BELEZA' }
];
const PELA_CHAVE = new Map(CATALOGO.map((c) => [c.key, c]));
const PELO_N8N = new Map(CATALOGO.filter((c) => c.n8n).map((c) => [c.n8n, c]));

const bad = (msg, status = 400) => Object.assign(new Error(msg), { status });
const dataValida = (s) => (s && /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(new Date(s).getTime()) ? s : null);
const nomeDa = (key) => PELA_CHAVE.get(key)?.nome ?? key;
// Marca "nada rodando" escolhido pelo CS, para o n8n não voltar a valer.
const NENHUMA = 'nenhuma';

let prontas = null;
export async function tabelasProntas() {
  if (prontas) return true;
  const r = await one(`SELECT to_regclass('crm.campanhas_da_franquia') AS c, to_regclass('crm.campanhas_observacoes') AS o`);
  prontas = Boolean(r?.c && r?.o);
  return prontas;
}
async function exigir(id) {
  if (!(await tabelasProntas())) throw bad('Falta aplicar a migration 20261203000002_campanhas.sql no Supabase.', 503);
  const o = await one(`SELECT id FROM onboardings WHERE id = ?`, [id]);
  if (!o) throw bad('Franquia não encontrada.', 404);
}

/**
 * Campanhas de cada franquia: Map onboarding_id → { atuais, fonte_atual, futuras, observacoes }.
 * `n8nDaFranquia(id)` devolve as campanhas lidas do n8n para aquela franquia (ou []).
 */
export async function porFranquia(ids, n8nDaFranquia = () => []) {
  const mapa = new Map();
  const ok = ids.length && (await tabelasProntas());
  const linhas = ok ? await all(`SELECT * FROM campanhas_da_franquia WHERE onboarding_id = ANY(?) ORDER BY previsto_para NULLS LAST, id`, [ids]) : [];
  const obs = ok ? await all(`SELECT * FROM campanhas_observacoes WHERE onboarding_id = ANY(?)`, [ids]) : [];
  for (const id of ids) {
    const minhas = linhas.filter((l) => l.onboarding_id === id);
    const marcadas = minhas.filter((l) => l.momento === 'atual');
    let atuais = marcadas.filter((l) => l.campanha !== NENHUMA).map((l) => ({ key: l.campanha, nome: nomeDa(l.campanha), desde: l.previsto_para, fonte: 'crm' }));
    let fonte = marcadas.length ? 'crm' : null;
    if (!marcadas.length) {
      // Nada marcado no CRM: vale o fluxo ligado no n8n.
      atuais = n8nDaFranquia(id).filter((c) => c.ligada).map((c) => {
        const cat = PELO_N8N.get(n8n.chaveDaCampanha(c));
        return { key: cat?.key ?? null, nome: cat?.nome ?? c.nome, desde: c.criada, fonte: 'n8n' };
      });
      fonte = atuais.length ? 'n8n' : null;
    }
    const o = obs.find((x) => x.onboarding_id === id);
    mapa.set(id, {
      atuais,
      fonte_atual: fonte,
      futuras: minhas.filter((l) => l.momento === 'futura').map((l) => ({ id: l.id, key: l.campanha, nome: nomeDa(l.campanha), previsto_para: l.previsto_para })),
      observacoes: o?.texto ?? '',
      observacoes_por: o ? `${o.atualizado_por}` : '',
      observacoes_em: o?.atualizado_em ?? null
    });
  }
  return mapa;
}

function campanhaDoCatalogo(key) {
  if (!PELA_CHAVE.has(key)) throw bad('Campanha fora do catálogo.');
  return PELA_CHAVE.get(key);
}

/** Define o que está rodando agora na franquia (lista de chaves do catálogo; vazia = nada). */
export async function definirAtuais(id, { campanhas = [], actor = 'sistema' } = {}) {
  await exigir(id);
  const escolhidas = [...new Set(campanhas)];
  escolhidas.forEach(campanhaDoCatalogo);
  const chaves = escolhidas.length ? escolhidas : [NENHUMA];
  const antes = (await all(`SELECT campanha FROM campanhas_da_franquia WHERE onboarding_id = ? AND momento = 'atual'`, [id])).map((r) => r.campanha);
  await tx(async (t) => {
    await t.run(`DELETE FROM campanhas_da_franquia WHERE onboarding_id = ? AND momento = 'atual' AND NOT (campanha = ANY(?))`, [id, chaves]);
    for (const k of chaves.filter((k) => !antes.includes(k))) {
      await t.run(`INSERT INTO campanhas_da_franquia (onboarding_id, campanha, momento, previsto_para, criado_por) VALUES (?, ?, 'atual', CURRENT_DATE, ?)`, [id, k, actor]);
    }
    const texto = escolhidas.length ? escolhidas.map(nomeDa).join(', ') : 'nenhuma';
    await log('campanhas_atuais', `Rodando agora: ${texto}`, { onboardingId: id, actor, t });
  });
  return { ok: true };
}

export async function adicionarFutura(id, { campanha, previsto_para = null, actor = 'sistema' } = {}) {
  await exigir(id);
  const c = campanhaDoCatalogo(campanha);
  const data = previsto_para ? dataValida(previsto_para) : null;
  if (previsto_para && !data) throw bad('Data prevista inválida.');
  const r = await run(`INSERT INTO campanhas_da_franquia (onboarding_id, campanha, momento, previsto_para, criado_por) VALUES (?, ?, 'futura', ?, ?) RETURNING id`,
    [id, c.key, data, actor]);
  await log('campanha_futura', `Próxima campanha: ${c.nome}${data ? ` (${data.split('-').reverse().join('/')})` : ''}`, { onboardingId: id, actor });
  return { id: r.id };
}

async function futuraDa(id, itemId) {
  const item = await one(`SELECT * FROM campanhas_da_franquia WHERE id = ? AND onboarding_id = ? AND momento = 'futura'`, [itemId, id]);
  if (!item) throw bad('Próxima campanha não encontrada.', 404);
  return item;
}

export async function editarFutura(id, itemId, { campanha, previsto_para, actor = 'sistema' } = {}) {
  await exigir(id);
  const item = await futuraDa(id, itemId);
  const key = campanha === undefined ? item.campanha : campanhaDoCatalogo(campanha).key;
  let data = item.previsto_para;
  if (previsto_para !== undefined) {
    data = previsto_para ? dataValida(previsto_para) : null;
    if (previsto_para && !data) throw bad('Data prevista inválida.');
  }
  await run(`UPDATE campanhas_da_franquia SET campanha = ?, previsto_para = ?, atualizado_em = now() WHERE id = ?`, [key, data, itemId]);
  await log('campanha_futura', `Próxima campanha alterada: ${nomeDa(key)}`, { onboardingId: id, actor });
  return { ok: true };
}

export async function removerFutura(id, itemId, { actor = 'sistema' } = {}) {
  await exigir(id);
  const item = await futuraDa(id, itemId);
  await run(`DELETE FROM campanhas_da_franquia WHERE id = ?`, [itemId]);
  await log('campanha_futura', `Próxima campanha removida: ${nomeDa(item.campanha)}`, { onboardingId: id, actor });
  return { ok: true };
}

/**
 * A próxima campanha começou: sai das próximas e entra em "rodando agora".
 * `manter`: o que a tela mostra rodando hoje. Se isso veio do n8n (nada marcado
 * no CRM ainda), passa a ser marcado no CRM, para não sumir.
 */
export async function comecar(id, itemId, { manter = [], actor = 'sistema' } = {}) {
  await exigir(id);
  const item = await futuraDa(id, itemId);
  const jaMarcadas = await one(`SELECT 1 FROM campanhas_da_franquia WHERE onboarding_id = ? AND momento = 'atual'`, [id]);
  const herdadas = jaMarcadas ? [] : [...new Set(manter)].filter((k) => PELA_CHAVE.has(k) && k !== item.campanha);
  await tx(async (t) => {
    for (const k of herdadas) {
      await t.run(`INSERT INTO campanhas_da_franquia (onboarding_id, campanha, momento, previsto_para, criado_por) VALUES (?, ?, 'atual', CURRENT_DATE, ?)`, [id, k, actor]);
    }
    await t.run(`DELETE FROM campanhas_da_franquia WHERE id = ? OR (onboarding_id = ? AND momento = 'atual' AND campanha = ?)`, [itemId, id, NENHUMA]);
    await t.run(`INSERT INTO campanhas_da_franquia (onboarding_id, campanha, momento, previsto_para, criado_por)
      VALUES (?, ?, 'atual', CURRENT_DATE, ?) ON CONFLICT (onboarding_id, campanha) WHERE momento = 'atual' DO NOTHING`, [id, item.campanha, actor]);
    await log('campanhas_atuais', `Começou: ${nomeDa(item.campanha)}`, { onboardingId: id, actor, t });
  });
  return { ok: true };
}

export async function salvarObservacoes(id, { texto = '', actor = 'sistema' } = {}) {
  await exigir(id);
  const limpo = String(texto).slice(0, 4000);
  await run(`INSERT INTO campanhas_observacoes (onboarding_id, texto, atualizado_por, atualizado_em) VALUES (?, ?, ?, now())
    ON CONFLICT (onboarding_id) DO UPDATE SET texto = excluded.texto, atualizado_por = excluded.atualizado_por, atualizado_em = now()`, [id, limpo, actor]);
  await log('campanhas_observacoes', limpo ? 'Observações das campanhas atualizadas' : 'Observações das campanhas apagadas', { onboardingId: id, actor });
  return { ok: true };
}
