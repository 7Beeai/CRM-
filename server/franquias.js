/**
 * Carteira de franquias e ficha de cada uma.
 *
 * Junta, por franquia da esteira, o que hoje está espalhado:
 *   acessos     marcação do CS > tarefa da esteira > formulário de onboarding > dedução pelo n8n
 *   agentes     fluxos ligados no n8n de produção (cobrança, relacionamento, vendas, motor, resgate)
 *   campanhas   planejadas no CRM + as que existem como fluxo no n8n
 *   atendimento mensagens do grupo registradas pelo agente nos últimos 7 dias
 *
 * Dedução ("provável"): se a unidade já tem o agente de cobrança ligado no n8n,
 * ela já opera, e não opera sem contrato, BM, números etc. Então um acesso que
 * nenhuma fonte confirmou aparece como "provável", não como pendente. O CS pode
 * confirmar ou corrigir na ficha, e a marcação dele vale sobre todo o resto.
 */
import { all, one, run, log } from './db.js';
import { acharUnidade, normalizar, ultimosAcessos } from './formulario.js';
import * as n8n from './n8n.js';

const bad = (msg, status = 400) => Object.assign(new Error(msg), { status });

export const ACESSOS = [
  { key: 'contrato',        label: 'Contrato assinado',        curto: 'Ctr',   formulario: ['contrato_assinado'] },
  { key: 'bm',              label: 'Business Manager (Meta)',  curto: 'BM',    formulario: ['business_manager'], tarefa: 'bm_facebook' },
  { key: 'cartao_meta',     label: 'Cartão na conta Meta',     curto: 'Cart',  formulario: ['meta_cartao_ok'] },
  { key: 'ctn',             label: 'Acesso ao CTN',            curto: 'CTN',   formulario: ['ctn_acesso_ok'], tarefa: 'ctn' },
  { key: 'openai',          label: 'Conta OpenAI',             curto: 'OpenAI', tarefa: 'openai' },
  { key: 'numeros',         label: 'Números de WhatsApp (2)',  curto: 'Núm',   formulario: ['celular_1', 'celular_2'] },
  { key: 'lista_devedores', label: 'Lista de devedores',       curto: 'Lista', formulario: ['planilha_devedores'] },
  { key: 'plataforma',      label: 'Acessos à plataforma',     curto: 'Plat',  formulario: ['acessos_plataforma'] }
];
const ACESSO_STATUS = ['feito', 'pendente', 'nao_se_aplica'];
const DIAS_ATENDIMENTO = 7;

const hoje = () => new Date().toISOString().slice(0, 10);
const dataValida = (s) => (s && /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(new Date(s).getTime()) ? s : null);
const ms = (s) => new Date(`${String(s).replace(' ', 'T')}Z`).getTime();

let tabelasProntas = null;
async function exigirTabelas() {
  if (tabelasProntas) return;
  const r = await one(`SELECT to_regclass('crm.franquia_acessos') AS a, to_regclass('crm.franquia_campanhas') AS c`);
  if (!r?.a || !r?.c) throw bad('Falta aplicar a migration 20261203000001_ficha_franquia.sql no Supabase.', 503);
  tabelasProntas = true;
}
async function temTabelas() {
  try { await exigirTabelas(); return true; } catch { return false; }
}

/* --------------------------------- acessos -------------------------------- */

function resolverAcesso(item, { manual, tarefas, form, opera }) {
  const m = manual?.[item.key];
  if (m) return { status: m.status, data: m.data, fonte: 'cs', nota: m.nota, por: m.atualizado_por };
  const t = item.tarefa && tarefas.find((x) => x.task_key === item.tarefa);
  if (t?.status === 'feito') return { status: 'feito', data: t.done_at?.slice(0, 10) ?? null, fonte: 'esteira' };
  if (item.formulario && form) {
    const datas = item.formulario.map((k) => form[k]).filter(Boolean);
    if (datas.length === item.formulario.length) return { status: 'feito', data: datas.sort().at(-1), fonte: 'formulario' };
    if (datas.length) return { status: opera ? 'provavel' : 'pendente', data: datas[0], fonte: 'formulario', parcial: true };
  }
  if (opera) return { status: 'provavel', data: null, fonte: 'n8n' };
  return { status: 'pendente', data: null, fonte: null, bloqueado: t?.status === 'bloqueado' };
}

/* ------------------------------- campanhas -------------------------------- */

function momentoDaCampanha(c, dia = hoje()) {
  if (c.inicio && c.inicio > dia) return 'futura';
  if (c.fim && c.fim < dia) return 'passada';
  return 'atual';
}

/* ------------------------------ atendimento ------------------------------- */

function mediana(v) {
  if (!v.length) return null;
  const s = [...v].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

async function atendimentoPorGrupo(grupos) {
  const porGrupo = new Map();
  if (!grupos.length) return porGrupo;
  const desde = new Date(Date.now() - DIAS_ATENDIMENTO * 8.64e7).toISOString().slice(0, 19).replace('T', ' ');
  const msgs = await all(`
    SELECT id, thread_id, subject, body, status, received_at, answered_at, agent_decision, agent_decided_at, needs_human
    FROM messages
    WHERE thread_id = ANY(?) AND (received_at >= ? OR (status IN ('triagem','escalada') AND answered_at IS NULL))
    ORDER BY received_at`, [grupos, desde]);
  const agora = Date.now();
  const inicioJanela = ms(desde);
  for (const g of grupos) porGrupo.set(g, { total: 0, ia: 0, time: 0, escaladas: 0, tempos: [], dias: {}, pendentes: [] });
  for (const m of msgs) {
    const a = porGrupo.get(m.thread_id);
    const recebida = ms(m.received_at);
    const aberta = ['triagem', 'escalada'].includes(m.status) && !m.answered_at;
    if (aberta) {
      a.pendentes.push({
        id: m.id,
        texto: (m.subject || m.body || '').slice(0, 140),
        horas: Math.round((agora - recebida) / 3.6e5) / 10,
        escalada: m.status === 'escalada' || Boolean(m.needs_human)
      });
    }
    if (recebida < inicioJanela) continue;
    a.total += 1;
    const dia = m.received_at.slice(0, 10);
    const d = (a.dias[dia] ??= { ia: 0, time: 0, abertas: 0 });
    if (m.agent_decision === 'escalou') a.escaladas += 1;
    if (m.status === 'auto_respondida' || m.agent_decision === 'respondeu') {
      a.ia += 1; d.ia += 1;
      if (m.agent_decided_at) a.tempos.push((ms(m.agent_decided_at) - recebida) / 60000);
    } else if (m.answered_at) {
      a.time += 1; d.time += 1;
      a.tempos.push((ms(m.answered_at) - recebida) / 60000);
    } else if (aberta) d.abertas += 1;
  }
  for (const a of porGrupo.values()) {
    const med = mediana(a.tempos.filter((t) => t >= 0));
    a.tempo_mediano_min = med === null ? null : Math.round(med);
    delete a.tempos;
    a.pendentes.sort((x, y) => y.horas - x.horas);
    a.maior_espera_horas = a.pendentes[0]?.horas ?? 0;
  }
  return porGrupo;
}

/* -------------------------------- carteira -------------------------------- */

/** Todas as franquias (menos as canceladas) com acessos, agentes, campanhas e atendimento. */
export async function carteira({ situacao = '' } = {}) {
  const prontas = await temTabelas();
  const rows = await all(
    `SELECT * FROM onboardings WHERE situacao <> 'cancelado'${situacao ? ' AND situacao = ?' : ''} ORDER BY franchise_name`,
    situacao ? [situacao] : []
  );
  const ids = rows.map((r) => r.id);
  const [tarefas, manuais, campanhas, formulario, leituraN8n] = await Promise.all([
    ids.length ? all(`SELECT * FROM onboarding_tasks WHERE onboarding_id = ANY(?)`, [ids]) : [],
    prontas && ids.length ? all(`SELECT * FROM franquia_acessos WHERE onboarding_id = ANY(?)`, [ids]) : [],
    prontas && ids.length ? all(`SELECT * FROM franquia_campanhas WHERE onboarding_id = ANY(?) ORDER BY inicio DESC NULLS LAST, id DESC`, [ids]) : [],
    ultimosAcessos(),
    n8n.ultimaLeitura()
  ]);
  const grupos = rows.map((r) => r.whatsapp_group_id).filter(Boolean);
  const atendimento = await atendimentoPorGrupo(grupos);

  const nomesForm = Object.keys(formulario?.unidades ?? {});
  const nomesN8n = Object.keys(leituraN8n?.unidades ?? {});
  const usadosForm = new Set();
  const usadosN8n = new Set();
  const dia = hoje();

  const franquias = rows.map((o) => {
    const nomeForm = acharUnidade(o.franchise_name, nomesForm);
    const nomeN8n = acharUnidade(o.franchise_name, nomesN8n);
    if (nomeForm) usadosForm.add(nomeForm);
    if (nomeN8n) usadosN8n.add(nomeN8n);
    const form = nomeForm ? formulario.unidades[nomeForm] : null;
    const n = nomeN8n ? leituraN8n.unidades[nomeN8n] : null;
    const opera = Boolean(n?.agentes?.cobranca) || o.stage === 'concluido';
    const manual = Object.fromEntries(manuais.filter((m) => m.onboarding_id === o.id).map((m) => [m.item, m]));
    const minhas = tarefas.filter((t) => t.onboarding_id === o.id);
    const acessos = ACESSOS.map((item) => ({ key: item.key, ...resolverAcesso(item, { manual, tarefas: minhas, form, opera }) }));
    const planejadas = campanhas.filter((c) => c.onboarding_id === o.id)
      .map((c) => ({ id: c.id, nome: c.nome, inicio: c.inicio, fim: c.fim, notas: c.notas, fonte: 'crm', momento: momentoDaCampanha(c, dia) }));
    const doN8n = (n?.campanhas ?? []).map((c) => ({ ...c, momento: c.ligada ? 'atual' : 'passada' }));
    const at = o.whatsapp_group_id ? atendimento.get(o.whatsapp_group_id) : null;
    return {
      id: o.id,
      nome: o.franchise_name,
      sigla: n?.sigla ?? null,
      stage: o.stage,
      situacao: o.situacao,
      fase: o.situacao !== 'ativo' ? o.situacao : opera ? 'operacao' : 'implantacao',
      whatsapp_link: o.whatsapp_group_link || '',
      no_formulario: Boolean(form),
      no_n8n: Boolean(n),
      acessos,
      agentes: n ? Object.fromEntries(n8n.AGENTES.map((a) => [a.key, Boolean(n.agentes[a.key])])) : null,
      campanhas: [...planejadas, ...doN8n],
      atendimento: at ?? null,
      tem_grupo: Boolean(o.whatsapp_group_id)
    };
  });

  // Unidades que estão no n8n ou no formulário mas não na esteira, sem repetir nomes.
  const fora = new Map();
  for (const nome of nomesN8n.filter((n) => !usadosN8n.has(n))) fora.set(normalizar(nome), nome);
  for (const nome of nomesForm.filter((n) => !usadosForm.has(n))) {
    const chave = normalizar(nome).replace(/\s+(MG|RJ|SP|ES|RS)$/, '');
    if (![...fora.keys()].some((k) => acharUnidade(k, [chave]))) {
      fora.set(chave, nome.replace(/^CDT\s+/i, '').toLowerCase().replace(/(^|\s)\S/g, (c) => c.toUpperCase()));
    }
  }

  return {
    gerado_em: new Date().toISOString(),
    fora_da_esteira: [...fora.values()].sort((a, b) => a.localeCompare(b, 'pt')),
    acessos: ACESSOS.map(({ key, label, curto }) => ({ key, label, curto })),
    agentes: n8n.AGENTES,
    dias_atendimento: DIAS_ATENDIMENTO,
    tabelas_prontas: prontas,
    fontes: {
      formulario: { lido_em: formulario?.lido_em ?? null, fora_do_crm: nomesForm.filter((n) => !usadosForm.has(n)) },
      n8n: { configurado: n8n.configurado, lido_em: leituraN8n?.lido_em ?? null, fora_do_crm: nomesN8n.filter((n) => !usadosN8n.has(n)) }
    },
    franquias
  };
}

/* ------------------------------ edição pelo CS ----------------------------- */

async function franquiaExiste(id) {
  const o = await one(`SELECT id, franchise_name FROM onboardings WHERE id = ?`, [id]);
  if (!o) throw bad('Franquia não encontrada.', 404);
  return o;
}

/** Marca um acesso à mão. status null (ou vazio) apaga a marcação e volta ao automático. */
export async function marcarAcesso(id, item, { status, data, nota = '', actor = 'sistema' } = {}) {
  await exigirTabelas();
  const o = await franquiaExiste(id);
  const def = ACESSOS.find((a) => a.key === item);
  if (!def) throw bad('Acesso desconhecido.');
  if (!status) {
    await run(`DELETE FROM franquia_acessos WHERE onboarding_id = ? AND item = ?`, [id, item]);
    await log('acesso_automatico', `${def.label}: volta a seguir as fontes automáticas`, { onboardingId: id, actor });
    return { ok: true };
  }
  if (!ACESSO_STATUS.includes(status)) throw bad('Situação do acesso inválida.');
  const dia = status === 'feito' ? (dataValida(data) ?? hoje()) : null;
  await run(`
    INSERT INTO franquia_acessos (onboarding_id, item, status, data, nota, atualizado_por, atualizado_em)
    VALUES (?, ?, ?, ?, ?, ?, now())
    ON CONFLICT (onboarding_id, item) DO UPDATE SET status = excluded.status, data = excluded.data,
      nota = excluded.nota, atualizado_por = excluded.atualizado_por, atualizado_em = now()`,
  [id, item, status, dia, String(nota).slice(0, 500), actor]);
  const texto = { feito: 'feito', pendente: 'pendente', nao_se_aplica: 'não se aplica' }[status];
  await log('acesso_marcado', `${def.label}: ${texto}${nota ? ` (${nota})` : ''}`, { onboardingId: id, actor });
  return { ok: true, franquia: o.franchise_name };
}

function lerCampanha(input) {
  const nome = String(input.nome ?? '').trim();
  if (!nome) throw bad('Dê um nome para a campanha.');
  const inicio = input.inicio ? dataValida(input.inicio) : null;
  const fim = input.fim ? dataValida(input.fim) : null;
  if (input.inicio && !inicio) throw bad('Data de início inválida.');
  if (input.fim && !fim) throw bad('Data de fim inválida.');
  if (inicio && fim && fim < inicio) throw bad('A campanha termina antes de começar.');
  return { nome: nome.slice(0, 120), inicio, fim, notas: String(input.notas ?? '').slice(0, 1000) };
}

/** Cria a mesma campanha para uma ou mais franquias. */
export async function criarCampanha(input = {}) {
  await exigirTabelas();
  const c = lerCampanha(input);
  const ids = [...new Set((input.onboarding_ids ?? []).map(Number).filter(Boolean))];
  if (!ids.length) throw bad('Escolha ao menos uma franquia.');
  const existentes = await all(`SELECT id FROM onboardings WHERE id = ANY(?)`, [ids]);
  if (existentes.length !== ids.length) throw bad('Alguma franquia escolhida não existe mais.');
  const criadas = [];
  for (const id of ids) {
    const r = await run(`INSERT INTO franquia_campanhas (onboarding_id, nome, inicio, fim, notas, criado_por)
      VALUES (?, ?, ?, ?, ?, ?) RETURNING id`, [id, c.nome, c.inicio, c.fim, c.notas, input.actor ?? 'sistema']);
    await log('campanha_criada', c.nome, { onboardingId: id, actor: input.actor ?? 'sistema' });
    criadas.push(r.id);
  }
  return { criadas };
}

export async function editarCampanha(id, input = {}) {
  await exigirTabelas();
  const atual = await one(`SELECT * FROM franquia_campanhas WHERE id = ?`, [id]);
  if (!atual) throw bad('Campanha não encontrada.', 404);
  const c = lerCampanha({ ...atual, ...input });
  await run(`UPDATE franquia_campanhas SET nome = ?, inicio = ?, fim = ?, notas = ?, atualizado_em = now() WHERE id = ?`,
    [c.nome, c.inicio, c.fim, c.notas, id]);
  await log('campanha_editada', c.nome, { onboardingId: atual.onboarding_id, actor: input.actor ?? 'sistema' });
  return { ok: true };
}

export async function apagarCampanha(id, { actor = 'sistema' } = {}) {
  await exigirTabelas();
  const atual = await one(`SELECT * FROM franquia_campanhas WHERE id = ?`, [id]);
  if (!atual) throw bad('Campanha não encontrada.', 404);
  await run(`DELETE FROM franquia_campanhas WHERE id = ?`, [id]);
  await log('campanha_apagada', atual.nome, { onboardingId: atual.onboarding_id, actor });
  return { ok: true };
}
