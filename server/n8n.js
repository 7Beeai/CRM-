/**
 * Fluxos do n8n de produção, lidos para a ficha da franquia.
 *
 * Cada unidade tem fluxos com o nome dela ou a sigla dela. Pelo nome do fluxo
 * e por estar ligado ou não, o CRM sabe quais agentes rodam na unidade e quais
 * campanhas estão no ar. Só lê a lista de fluxos (nome, ligado, datas); nada é
 * alterado no n8n.
 *
 *   N8N_BASE_URL            endereço do n8n de produção (ex.: https://api.cpt-ibirite.7bee.top)
 *   N8N_API_KEY             chave da API do n8n (cabeçalho X-N8N-API-KEY)
 *   CRM_N8N_INTERVALO_MIN   de quantos em quantos minutos reler (padrão 60; 0 desliga)
 */
import { gravarAjuste, lerAjuste } from './db.js';

const BASE = (process.env.N8N_BASE_URL ?? '').replace(/\/+$/, '');
const CHAVE = process.env.N8N_API_KEY ?? '';
const INTERVALO_MIN = Number(process.env.CRM_N8N_INTERVALO_MIN ?? 60);
const AJUSTE = 'carteira_n8n';

export const configurado = Boolean(BASE && CHAVE);

// Siglas usadas nos fluxos que não levam o nome da unidade (motor, resgate, campanhas).
export const SIGLAS = {
  ARR: 'Araruama', ARZ: 'Aracruz', BHO: 'BH Oeste', BHV: 'BH Venda Nova', BRU: 'Barueri',
  BSF: 'Barra de São Francisco', CF: 'Cabo Frio', CGT: 'Caraguatatuba', CL: 'Campo Limpo',
  COL: 'Colatina', EST: 'Estância', FGO: 'Freguesia do Ó', FMG: 'Formiga', GUR: 'Guriri',
  IBT: 'Ibirité', ITG: 'Itaguaí', ITN: 'Itaúna', ITS: 'Itapecerica da Serra', MGC: 'Mogi das Cruzes',
  MRC: 'Maricá', MRN: 'Mariana', PA: 'Porto Alegre', PAT: 'Patrocínio', PDM: 'Pará de Minas',
  PT: 'Pouso Alegre', SJDR: 'São João Del Rei', SLG: 'Sete Lagoas', SPB: 'Sapopemba',
  TC: 'Três Corações', TDF: 'Teixeira de Freitas', TT: 'Tatuapé', VDA: 'Vale do Aço',
  VG: 'Varginha', VTA: 'Vitória', VT: 'Vitória'
};

export const AGENTES = [
  { key: 'cobranca', label: 'Cobrança' },
  { key: 'relacionamento', label: 'Relacionamento' },
  { key: 'vendas', label: 'Vendas' },
  { key: 'motor', label: 'Motor de disparos' },
  { key: 'resgate', label: 'Resgate IA 3h' }
];

const CAMPANHAS = { BLACK: 'Black November', DESENROLA: 'Desenrola' };

const limparUnidade = (s) => s.replace(/\s*-\s*(MG|RS|SP|RJ|ES)$/i, '').replace(/-(MG|RS|SP|RJ|ES)$/i, '').trim();

/**
 * Lê os nomes dos fluxos e monta, por unidade, os agentes e campanhas.
 * Entrada: [{ name, active, createdAt, updatedAt }]. Saída: { unidade: { sigla, agentes, campanhas } }.
 */
export function interpretar(fluxos) {
  const unidades = {};
  const da = (nome, sigla = null) => {
    const u = (unidades[nome] ??= { sigla: null, agentes: {}, campanhas: [] });
    if (sigla && !u.sigla) u.sigla = sigla;
    return u;
  };
  const dia = (s) => String(s ?? '').slice(0, 10) || null;
  for (const f of fluxos) {
    const nome = String(f.name ?? '').trim();
    const ligado = Boolean(f.active);
    let m;
    if ((m = nome.match(/^CDT (Cobrança|Relacionamento|Vendas) - (.+)$/i))) {
      if (/cad[êe]ncia/i.test(m[2])) continue;
      const chave = m[1].toLowerCase().replace('ç', 'c');
      const u = da(limparUnidade(m[2]));
      u.agentes[chave] = u.agentes[chave] || ligado; // fluxo duplicado: basta um ligado
    } else if ((m = nome.match(/^DISPAROS MOTOR V2 - (\w+)$/i)) && SIGLAS[m[1]]) {
      const u = da(SIGLAS[m[1]], m[1]);
      u.agentes.motor = u.agentes.motor || ligado;
    } else if ((m = nome.match(/^RESGATE IA 3H - (\w+)$/i)) && SIGLAS[m[1]]) {
      const u = da(SIGLAS[m[1]], m[1]);
      u.agentes.resgate = u.agentes.resgate || ligado;
    } else if ((m = nome.match(/^CAMPANHA (\w+) - (\w+)$/i)) && SIGLAS[m[2]]) {
      const tipo = m[1].toUpperCase();
      da(SIGLAS[m[2]], m[2]).campanhas.push({
        chave: tipo,
        nome: CAMPANHAS[tipo] ?? tipo.charAt(0) + tipo.slice(1).toLowerCase(),
        ligada: ligado, criada: dia(f.createdAt), atualizada: dia(f.updatedAt), fonte: 'n8n'
      });
    } else if ((m = nome.match(/^DISPAROS CAMPANHA (.+) - (\w+)$/i)) && SIGLAS[m[2]]) {
      const titulo = m[1].toLowerCase().replace(/(^|\s)\S/g, (c) => c.toUpperCase()).replace(/\bDa\b/g, 'da');
      da(SIGLAS[m[2]], m[2]).campanhas.push({
        chave: m[1].toUpperCase().trim(), nome: titulo, ligada: ligado, criada: dia(f.createdAt), atualizada: dia(f.updatedAt), fonte: 'n8n'
      });
    }
  }
  return unidades;
}

async function listarFluxos() {
  const fluxos = [];
  let cursor = '';
  for (let pagina = 0; pagina < 20; pagina += 1) {
    const url = `${BASE}/api/v1/workflows?limit=250&excludePinnedData=true${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`;
    const res = await fetch(url, { headers: { 'X-N8N-API-KEY': CHAVE, accept: 'application/json' }, signal: AbortSignal.timeout(60000) });
    if (!res.ok) throw new Error(`o n8n respondeu com erro ${res.status}`);
    const corpo = await res.json();
    for (const f of corpo.data ?? []) fluxos.push({ name: f.name, active: f.active, createdAt: f.createdAt, updatedAt: f.updatedAt });
    cursor = corpo.nextCursor;
    if (!cursor) break;
  }
  return fluxos;
}

let rodando = null;

/** Relê o n8n e guarda o resumo por unidade. */
export function atualizar() {
  if (!configurado) return Promise.resolve(null);
  if (rodando) return rodando;
  rodando = (async () => {
    const fluxos = await listarFluxos();
    const leitura = { lido_em: new Date().toISOString(), total_fluxos: fluxos.length, unidades: interpretar(fluxos) };
    await gravarAjuste(AJUSTE, JSON.stringify(leitura));
    return leitura;
  })();
  return rodando.finally(() => { rodando = null; });
}

/** Chave que liga uma campanha do n8n à campanha do CRM (leituras antigas não tinham o campo). */
export const chaveDaCampanha = (c) => String(c.chave ?? Object.keys(CAMPANHAS).find((k) => CAMPANHAS[k] === c.nome) ?? c.nome ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toUpperCase().trim();

/** Última leitura guardada: { lido_em, total_fluxos, unidades } ou null. */
export async function ultimaLeitura() {
  const texto = await lerAjuste(AJUSTE);
  try { return texto ? JSON.parse(texto) : null; } catch { return null; }
}

export function agendar() {
  if (!configurado || !(INTERVALO_MIN > 0)) return;
  const rodar = () => atualizar().catch((err) => console.error('n8n: não consegui ler os fluxos:', err.message));
  setTimeout(rodar, 20_000).unref?.();
  setInterval(rodar, INTERVALO_MIN * 60_000).unref?.();
}
