/**
 * Campanhas dos agentes de relacionamento.
 *
 * Uma campanha tem um tipo (do catálogo que o CS edita: baixar o app, sorteio
 * da casa, Black...), uma situação (planejada, no ar, pausada, encerrada),
 * datas, a oferta/descrição e as unidades onde roda.
 *
 * Campanhas que hoje só existem como fluxo no n8n ("CAMPANHA BLACK - SIGLA")
 * aparecem como "detectadas no n8n" até alguém trazê-las para o CRM. Trazidas,
 * ficam ligadas pela chave (BLACK) e passam a ser editadas aqui.
 */
import { all, one, run, tx, log } from './db.js';
import { acharUnidade } from './formulario.js';
import * as n8n from './n8n.js';

export const SITUACOES = [
  { key: 'no_ar', label: 'No ar' },
  { key: 'planejada', label: 'Planejada' },
  { key: 'pausada', label: 'Pausada' },
  { key: 'encerrada', label: 'Encerrada' }
];
const SITUACAO_KEYS = SITUACOES.map((s) => s.key);
// Como a ficha da franquia mostra a campanha na linha do tempo.
export const MOMENTO = { no_ar: 'atual', planejada: 'futura', pausada: 'pausada', encerrada: 'passada' };

const bad = (msg, status = 400) => Object.assign(new Error(msg), { status });
const dataValida = (s) => (s && /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(new Date(s).getTime()) ? s : null);

let prontas = null;
export async function tabelasProntas() {
  if (prontas) return true;
  const r = await one(`SELECT to_regclass('crm.campanhas') AS c, to_regclass('crm.campanha_tipos') AS t, to_regclass('crm.campanha_unidades') AS u`);
  prontas = Boolean(r?.c && r?.t && r?.u);
  return prontas;
}
async function exigirTabelas() {
  if (!(await tabelasProntas())) throw bad('Falta aplicar a migration 20261203000002_campanhas.sql no Supabase.', 503);
}

/* ---------------------------------- leitura --------------------------------- */

/** Campanhas do CRM de cada franquia: Map onboarding_id → [campanha]. */
export async function campanhasPorUnidade(ids) {
  const mapa = new Map();
  if (!ids.length || !(await tabelasProntas())) return mapa;
  const rows = await all(`
    SELECT cu.onboarding_id, c.*, t.nome AS tipo_nome
    FROM campanha_unidades cu JOIN campanhas c ON c.id = cu.campanha_id
    LEFT JOIN campanha_tipos t ON t.id = c.tipo_id
    WHERE cu.onboarding_id = ANY(?) ORDER BY c.inicio DESC NULLS LAST, c.id DESC`, [ids]);
  for (const r of rows) {
    if (!mapa.has(r.onboarding_id)) mapa.set(r.onboarding_id, []);
    mapa.get(r.onboarding_id).push({
      id: r.id, nome: r.nome, tipo: r.tipo_nome, situacao: r.situacao, inicio: r.inicio, fim: r.fim,
      descricao: r.descricao, n8n_chave: r.n8n_chave, fonte: 'crm', momento: MOMENTO[r.situacao] ?? 'futura'
    });
  }
  return mapa;
}

/** Chaves do n8n já trazidas para o CRM (essas não aparecem de novo como "detectadas"). */
export async function chavesImportadas() {
  if (!(await tabelasProntas())) return new Set();
  return new Set((await all(`SELECT n8n_chave FROM campanhas WHERE n8n_chave IS NOT NULL`)).map((r) => r.n8n_chave));
}

/** Campanhas do n8n somadas por chave, com as franquias do CRM onde o fluxo está ligado ou desligado. */
async function detectadasNoN8n(franquias, importadas) {
  const leitura = await n8n.ultimaLeitura();
  const nomes = Object.keys(leitura?.unidades ?? {});
  const porChave = new Map();
  for (const f of franquias) {
    const nomeN8n = acharUnidade(f.franchise_name, nomes);
    if (!nomeN8n) continue;
    for (const c of leitura.unidades[nomeN8n].campanhas ?? []) {
      const chave = n8n.chaveDaCampanha(c);
      if (importadas.has(chave)) continue;
      const d = porChave.get(chave) ?? { chave, nome: c.nome, ligadas: [], desligadas: [], criada: c.criada, atualizada: c.atualizada };
      (c.ligada ? d.ligadas : d.desligadas).push({ id: f.id, nome: f.franchise_name });
      if (c.criada && (!d.criada || c.criada < d.criada)) d.criada = c.criada;
      if (c.atualizada && (!d.atualizada || c.atualizada > d.atualizada)) d.atualizada = c.atualizada;
      porChave.set(chave, d);
    }
  }
  return [...porChave.values()].sort((a, b) => b.ligadas.length - a.ligadas.length);
}

/** Tudo o que a tela de campanhas precisa. */
export async function listar() {
  const franquias = await all(`SELECT id, franchise_name, situacao FROM onboardings WHERE situacao <> 'cancelado' ORDER BY franchise_name`);
  const ok = await tabelasProntas();
  const tipos = ok ? await all(`SELECT * FROM campanha_tipos ORDER BY ativo DESC, nome`) : [];
  const campanhas = ok ? await all(`
    SELECT c.*, t.nome AS tipo_nome,
      COALESCE((SELECT array_agg(cu.onboarding_id ORDER BY cu.onboarding_id) FROM campanha_unidades cu WHERE cu.campanha_id = c.id), '{}') AS unidades
    FROM campanhas c LEFT JOIN campanha_tipos t ON t.id = c.tipo_id
    ORDER BY array_position(ARRAY['no_ar','planejada','pausada','encerrada'], c.situacao), c.inicio NULLS LAST, c.id`) : [];
  return {
    tabelas_prontas: ok,
    situacoes: SITUACOES,
    tipos,
    campanhas: campanhas.map((c) => ({ ...c, unidades: c.unidades.map(Number) })),
    franquias: franquias.map((f) => ({ id: f.id, nome: f.franchise_name, situacao: f.situacao })),
    detectadas_n8n: await detectadasNoN8n(franquias, await chavesImportadas())
  };
}

/* ---------------------------------- edição ---------------------------------- */

async function lerCampanha(input, atual = {}) {
  const v = { ...atual, ...input };
  const nome = String(v.nome ?? '').trim();
  if (!nome) throw bad('Dê um nome para a campanha.');
  const situacao = v.situacao || 'planejada';
  if (!SITUACAO_KEYS.includes(situacao)) throw bad('Situação inválida.');
  const inicio = v.inicio ? dataValida(v.inicio) : null;
  const fim = v.fim ? dataValida(v.fim) : null;
  if (v.inicio && !inicio) throw bad('Data de início inválida.');
  if (v.fim && !fim) throw bad('Data de fim inválida.');
  if (inicio && fim && fim < inicio) throw bad('A campanha termina antes de começar.');
  const tipoId = v.tipo_id ? Number(v.tipo_id) : null;
  if (tipoId && !(await one(`SELECT id FROM campanha_tipos WHERE id = ?`, [tipoId]))) throw bad('Tipo de campanha não encontrado.');
  return { nome: nome.slice(0, 120), situacao, inicio, fim, descricao: String(v.descricao ?? '').slice(0, 2000), tipo_id: tipoId };
}

async function lerUnidades(lista) {
  const ids = [...new Set((lista ?? []).map(Number).filter(Boolean))];
  if (!ids.length) return [];
  const existentes = await all(`SELECT id FROM onboardings WHERE id = ANY(?)`, [ids]);
  if (existentes.length !== ids.length) throw bad('Alguma franquia escolhida não existe mais.');
  return ids;
}

export async function criar(input = {}) {
  await exigirTabelas();
  const c = await lerCampanha(input);
  const unidades = await lerUnidades(input.unidades);
  const actor = input.actor ?? 'sistema';
  const id = await tx(async (t) => {
    const r = await t.run(`INSERT INTO campanhas (tipo_id, nome, situacao, inicio, fim, descricao, n8n_chave, criado_por)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?) RETURNING id`,
    [c.tipo_id, c.nome, c.situacao, c.inicio, c.fim, c.descricao, input.n8n_chave ?? null, actor]);
    for (const u of unidades) await t.run(`INSERT INTO campanha_unidades (campanha_id, onboarding_id) VALUES (?, ?)`, [r.id, u]);
    for (const u of unidades) await log('campanha_criada', c.nome, { onboardingId: u, actor, t });
    return r.id;
  });
  return { id };
}

export async function editar(id, input = {}) {
  await exigirTabelas();
  const atual = await one(`SELECT * FROM campanhas WHERE id = ?`, [id]);
  if (!atual) throw bad('Campanha não encontrada.', 404);
  const c = await lerCampanha(input, atual);
  const unidades = input.unidades === undefined ? null : await lerUnidades(input.unidades);
  const actor = input.actor ?? 'sistema';
  await tx(async (t) => {
    await t.run(`UPDATE campanhas SET tipo_id = ?, nome = ?, situacao = ?, inicio = ?, fim = ?, descricao = ?, atualizado_em = now() WHERE id = ?`,
      [c.tipo_id, c.nome, c.situacao, c.inicio, c.fim, c.descricao, id]);
    if (unidades) {
      await t.run(`DELETE FROM campanha_unidades WHERE campanha_id = ? AND NOT (onboarding_id = ANY(?))`, [id, unidades]);
      for (const u of unidades) {
        await t.run(`INSERT INTO campanha_unidades (campanha_id, onboarding_id) VALUES (?, ?) ON CONFLICT DO NOTHING`, [id, u]);
      }
    }
    const mudou = atual.situacao !== c.situacao ? ` · ${SITUACOES.find((s) => s.key === c.situacao).label.toLowerCase()}` : '';
    const afetadas = unidades ?? (await t.all(`SELECT onboarding_id FROM campanha_unidades WHERE campanha_id = ?`, [id])).map((r) => r.onboarding_id);
    for (const u of afetadas) await log('campanha_editada', `${c.nome}${mudou}`, { onboardingId: u, actor, t });
  });
  return { ok: true };
}

export async function apagar(id, { actor = 'sistema' } = {}) {
  await exigirTabelas();
  const atual = await one(`SELECT * FROM campanhas WHERE id = ?`, [id]);
  if (!atual) throw bad('Campanha não encontrada.', 404);
  const unidades = await all(`SELECT onboarding_id FROM campanha_unidades WHERE campanha_id = ?`, [id]);
  await run(`DELETE FROM campanhas WHERE id = ?`, [id]);
  for (const u of unidades) await log('campanha_apagada', atual.nome, { onboardingId: u.onboarding_id, actor });
  return { ok: true };
}

/** Traz uma campanha detectada no n8n para o CRM, com as unidades onde o fluxo está ligado. */
export async function importarDoN8n(chave, { actor = 'sistema' } = {}) {
  await exigirTabelas();
  const franquias = await all(`SELECT id, franchise_name FROM onboardings WHERE situacao <> 'cancelado'`);
  const d = (await detectadasNoN8n(franquias, await chavesImportadas())).find((x) => x.chave === chave);
  if (!d) throw bad('Essa campanha não está no n8n ou já foi trazida para o CRM.', 404);
  const tipo = await one(`SELECT id FROM campanha_tipos WHERE lower(nome) = lower(?)`, [d.nome]);
  const ligada = d.ligadas.length > 0;
  return criar({
    nome: d.nome,
    tipo_id: tipo?.id ?? null,
    situacao: ligada ? 'no_ar' : 'encerrada',
    inicio: d.criada,
    fim: ligada ? null : d.atualizada,
    descricao: '',
    unidades: (ligada ? d.ligadas : d.desligadas).map((u) => u.id),
    n8n_chave: chave,
    actor
  });
}

/* ------------------------------ catálogo de tipos ----------------------------- */

function lerTipo(input) {
  const nome = String(input.nome ?? '').trim();
  if (!nome) throw bad('Dê um nome para o tipo de campanha.');
  return { nome: nome.slice(0, 80), descricao: String(input.descricao ?? '').slice(0, 1000), ativo: input.ativo === undefined ? true : Boolean(input.ativo) };
}

export async function criarTipo(input = {}) {
  await exigirTabelas();
  const t = lerTipo(input);
  if (await one(`SELECT id FROM campanha_tipos WHERE lower(nome) = lower(?)`, [t.nome])) throw bad('Já existe um tipo com esse nome.');
  const r = await run(`INSERT INTO campanha_tipos (nome, descricao, ativo) VALUES (?, ?, ?) RETURNING id`, [t.nome, t.descricao, t.ativo]);
  return { id: r.id };
}

export async function editarTipo(id, input = {}) {
  await exigirTabelas();
  const atual = await one(`SELECT * FROM campanha_tipos WHERE id = ?`, [id]);
  if (!atual) throw bad('Tipo de campanha não encontrado.', 404);
  const t = lerTipo({ ...atual, ...input });
  if (await one(`SELECT id FROM campanha_tipos WHERE lower(nome) = lower(?) AND id <> ?`, [t.nome, id])) throw bad('Já existe um tipo com esse nome.');
  await run(`UPDATE campanha_tipos SET nome = ?, descricao = ?, ativo = ?, atualizado_em = now() WHERE id = ?`, [t.nome, t.descricao, t.ativo, id]);
  return { ok: true };
}
