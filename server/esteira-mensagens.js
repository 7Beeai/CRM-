/**
 * Mensagens automáticas da esteira de onboarding.
 *
 * Quando o card de uma franquia avança para uma etapa, seja movido pelo CS ou
 * pelo agente (que identificou no grupo que a franquia concluiu a etapa
 * anterior), o CRM manda no grupo da franquia a mensagem padrão daquela etapa,
 * com o que vem a seguir. Voltar o card não manda nada.
 *
 * O envio tem uma chave geral (ligado/desligado) e começa desligado. Cada
 * etapa tem um texto editável; {franquia} e {contato} são trocados na hora.
 * Tudo fica registrado em crm.esteira_envios, inclusive o que não foi enviado.
 * A mensagem sai pelo número do Guilherme (a mesma instância da Evolution do
 * agente) e é registrada como envio do agente, para o fluxo do n8n não achar
 * que foi o Guilherme escrevendo.
 */
import { all, one, run, log, gravarAjuste, lerAjuste } from './db.js';
import * as evolution from './evolution.js';
import { STAGES } from './onboarding.js';

const AJUSTE_ENVIO = 'esteira_envio';
const bad = (msg, status = 400) => Object.assign(new Error(msg), { status });
// Etapas que recebem mensagem: todas menos a de entrada.
const ETAPAS = STAGES.filter((s) => s.key !== 'nova');

let prontas = null;
async function tabelasProntas() {
  if (prontas) return true;
  const r = await one(`SELECT to_regclass('crm.esteira_mensagens') AS m, to_regclass('crm.esteira_envios') AS e`);
  prontas = Boolean(r?.m && r?.e);
  return prontas;
}
async function exigirTabelas() {
  if (!(await tabelasProntas())) throw bad('Falta aplicar a migration 20261203000003_esteira_mensagens.sql no Supabase.', 503);
}

export async function envioLigado() {
  return (await lerAjuste(AJUSTE_ENVIO)) === 'ligado';
}

export function montarTexto(modelo, onboarding) {
  return String(modelo ?? '')
    .replaceAll('{franquia}', onboarding.franchise_name ?? '')
    .replaceAll('{contato}', onboarding.contact_name || onboarding.franchise_name || '')
    .trim();
}

/** Textos de cada etapa, a chave geral e se a Evolution está configurada. */
export async function listar() {
  const ok = await tabelasProntas();
  const linhas = ok ? await all(`SELECT * FROM esteira_mensagens`) : [];
  return {
    tabelas_prontas: ok,
    envio_ligado: await envioLigado(),
    evolution_configurada: evolution.configurado,
    mensagens: ETAPAS.map((s) => {
      const m = linhas.find((l) => l.stage === s.key);
      return { stage: s.key, label: s.label, texto: m?.texto ?? '', ativo: m?.ativo ?? false, atualizado_por: m?.atualizado_por ?? '', atualizado_em: m?.atualizado_em ?? null };
    })
  };
}

export async function salvar(stage, { texto = '', ativo = true, actor = 'sistema' } = {}) {
  await exigirTabelas();
  const etapa = ETAPAS.find((s) => s.key === stage);
  if (!etapa) throw bad('Etapa sem mensagem.');
  const limpo = String(texto).slice(0, 4000);
  await run(`INSERT INTO esteira_mensagens (stage, texto, ativo, atualizado_por, atualizado_em) VALUES (?, ?, ?, ?, now())
    ON CONFLICT (stage) DO UPDATE SET texto = excluded.texto, ativo = excluded.ativo, atualizado_por = excluded.atualizado_por, atualizado_em = now()`,
  [stage, limpo, Boolean(ativo), actor]);
  await log('esteira_mensagem', `Mensagem de "${etapa.label}" ${ativo ? 'atualizada' : 'desativada'}`, { actor });
  return { ok: true };
}

export async function definirEnvio(ligado, { actor = 'sistema' } = {}) {
  await exigirTabelas();
  await gravarAjuste(AJUSTE_ENVIO, ligado ? 'ligado' : 'desligado');
  await log('esteira_envio', ligado ? 'Envio automático da esteira ligado' : 'Envio automático da esteira desligado', { actor });
  return { envio_ligado: Boolean(ligado) };
}

/** Texto que sairia para esta franquia nesta etapa (para a prévia na tela). */
export async function previa(onboarding, stage) {
  if (!(await tabelasProntas())) return { texto: '', ativo: false, envio_ligado: false, tem_grupo: Boolean(onboarding.whatsapp_group_id) };
  const m = await one(`SELECT * FROM esteira_mensagens WHERE stage = ?`, [stage]);
  return {
    texto: m ? montarTexto(m.texto, onboarding) : '',
    ativo: Boolean(m?.ativo && m.texto.trim()),
    envio_ligado: await envioLigado(),
    tem_grupo: Boolean(onboarding.whatsapp_group_id),
    evolution_configurada: evolution.configurado
  };
}

async function registrar(onboarding, stage, texto, status, { erro = '', origem, actor, messageKey = null }) {
  await run(`INSERT INTO esteira_envios (onboarding_id, stage, texto, status, erro, origem, enviado_por, message_key)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)`, [onboarding.id, stage, texto, status, erro, origem, actor, messageKey]);
  const label = STAGES.find((s) => s.key === stage)?.label ?? stage;
  const detalhe = {
    enviado: `Mensagem de "${label}" enviada no grupo`,
    falhou: `Mensagem de "${label}" não saiu: ${erro}`,
    desligado: `Mensagem de "${label}" não enviada: envio automático desligado`,
    sem_grupo: `Mensagem de "${label}" não enviada: franquia sem grupo de WhatsApp`,
    sem_texto: `Etapa "${label}" sem mensagem ativa`,
    nao_enviar: `Mensagem de "${label}" não enviada: escolhido mover sem enviar`
  }[status];
  await log('esteira_mensagem_enviada', detalhe, { onboardingId: onboarding.id, actor });
  return { status, texto, erro };
}

/**
 * Manda (ou não) a mensagem da etapa para onde o card acabou de avançar.
 * `texto` substitui o padrão só desta vez (o CS editou na prévia).
 * Nunca lança erro: o card já mudou de etapa, então a falha vira registro.
 */
export async function aoAvancar(onboarding, stage, { origem = 'crm', actor = 'sistema', enviar = true, texto = null } = {}) {
  try {
    if (!(await tabelasProntas())) return { status: 'sem_tabelas', texto: '' };
    const m = await one(`SELECT * FROM esteira_mensagens WHERE stage = ?`, [stage]);
    const corpo = texto?.trim() ? String(texto).trim().slice(0, 4000) : montarTexto(m?.texto, onboarding);
    if (!corpo || (!texto?.trim() && !m?.ativo)) return registrar(onboarding, stage, corpo, 'sem_texto', { origem, actor });
    if (!enviar) return registrar(onboarding, stage, corpo, 'nao_enviar', { origem, actor });
    if (!(await envioLigado())) return registrar(onboarding, stage, corpo, 'desligado', { origem, actor });
    if (!onboarding.whatsapp_group_id) return registrar(onboarding, stage, corpo, 'sem_grupo', { origem, actor });
    try {
      const chave = await evolution.enviarTexto(onboarding.whatsapp_group_id, corpo);
      if (chave) {
        await run(`INSERT INTO agent_envios (message_key, group_id) VALUES (?, ?) ON CONFLICT (message_key) DO NOTHING`, [chave, onboarding.whatsapp_group_id]);
      }
      return registrar(onboarding, stage, corpo, 'enviado', { origem, actor, messageKey: chave });
    } catch (err) {
      return registrar(onboarding, stage, corpo, 'falhou', { erro: err.message, origem, actor });
    }
  } catch (err) {
    console.error('Esteira: falha ao tratar a mensagem da etapa:', err.message);
    return { status: 'falhou', texto: '', erro: err.message };
  }
}

/** Últimos envios de uma franquia, para o detalhe do card. */
export async function enviosDaFranquia(id) {
  if (!(await tabelasProntas())) return [];
  return all(`SELECT id, stage, texto, status, erro, origem, enviado_por, criado_em FROM esteira_envios WHERE onboarding_id = ? ORDER BY criado_em DESC, id DESC LIMIT 20`, [id]);
}
