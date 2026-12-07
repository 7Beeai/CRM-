import { iniciarSessao, tokenAtual, usuarioAtual, sair, trocarSenha, sessaoExpirou } from './sessao.js';

const $ = (sel) => document.querySelector(sel);
const $$ = (sel) => [...document.querySelectorAll(sel)];
// Quem está logado. O servidor grava o ator pelo token; o nome aqui é só para
// preencher os campos de responsável.
let CS_PADRAO = '';

const FILAS = {
  precisa: { needs_human: '1' },
  aguardando: { aguardando_agente: '1' },
  auto: { status: 'auto_respondida' },
  respondidas: { status: 'respondida' },
  arquivadas: { status: 'arquivada' },
  todas: {}
};

const state = {
  view: 'triagem',
  fila: 'precisa',
  msgFilters: { q: '', priority: '', channel: '', sort: 'score' },
  contactFilters: { q: '', stage: '' }
};

/* --------------------------------- helpers -------------------------------- */

async function apiCall(path, options = {}) {
  const res = await fetch(`/api${path}`, {
    ...options,
    headers: { 'content-type': 'application/json', authorization: `Bearer ${tokenAtual()}`, ...(options.headers ?? {}) },
    body: options.body ? JSON.stringify(options.body) : undefined
  });
  const data = await res.json().catch(() => ({}));
  if (res.status === 401) {
    await sessaoExpirou(data.error);
    return apiCall(path, options);
  }
  if (!res.ok) throw new Error(data.error ?? `Falha na requisição (${res.status})`);
  return data;
}

function toast(text) {
  const el = $('#toast');
  el.textContent = text;
  el.classList.add('show');
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => el.classList.remove('show'), 2600);
}

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) =>
  ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

// Números no formato brasileiro: 7,3h e não 7.3h.
const num = (v) => (typeof v === 'number' ? v.toLocaleString('pt-BR') : v);

const CANAIS = {
  whatsapp: 'WhatsApp', email: 'E-mail', instagram: 'Instagram',
  site: 'Site', telefone: 'Telefone', chat: 'Chat', outro: 'Outro'
};

// Ícones de traço 2px, sempre ao lado de um rótulo.
const traco = (d) => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"
  stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`;
const ICON = {
  check: traco('<path d="M5 12.5l4.5 4.5L19 7.5"/>'),
  flag: traco('<path d="M5 21V4h11l-2 4 2 4H5"/>'),
  note: traco('<path d="M5 4h14v12l-4 4H5z"/><path d="M15 20v-4h4"/>'),
  x: traco('<path d="M6 6l12 12M18 6L6 18"/>'),
  plus: traco('<path d="M12 5v14M5 12h14"/>'),
  robot: traco('<rect x="4" y="8" width="16" height="11" rx="3"/><path d="M12 4v4M9 13h.01M15 13h.01"/>'),
  copy: traco('<rect x="9" y="9" width="11" height="11" rx="2"/><path d="M5 15V5h10"/>'),
  undo: traco('<path d="M20 11a8 8 0 1 0-2.3 5.7"/><path d="M20 5v6h-6"/>'),
  arrow: traco('<path d="M5 12h14M13 6l6 6-6 6"/>'),
  clock: traco('<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>'),
  eye: traco('<path d="M2 12s3.5-6 10-6 10 6 10 6-3.5 6-10 6-10-6-10-6z"/><circle cx="12" cy="12" r="3"/>'),
  chat: traco('<path d="M20 15a3 3 0 0 1-3 3H8l-4 3V6a3 3 0 0 1 3-3h10a3 3 0 0 1 3 3z"/>'),
  calendar: traco('<rect x="3" y="5" width="18" height="16" rx="2"/><path d="M3 10h18M8 3v4M16 3v4"/>'),
  chevron: traco('<path d="M6 9l6 6 6-6"/>'),
  user: traco('<circle cx="12" cy="8" r="4"/><path d="M4 21a8 8 0 0 1 16 0"/>'),
  grid: traco('<rect x="3" y="3" width="7" height="7" rx="1"/><rect x="14" y="3" width="7" height="7" rx="1"/><rect x="3" y="14" width="7" height="7" rx="1"/><rect x="14" y="14" width="7" height="7" rx="1"/>'),
  group: traco('<circle cx="9" cy="9" r="3"/><path d="M3 20a6 6 0 0 1 12 0"/><path d="M16 7a3 3 0 0 1 0 6M18 20a6 6 0 0 0-2-4.5"/>')
};

function waitLabel(hours) {
  if (hours < 1) return `há ${Math.max(1, Math.round(hours * 60))} min`;
  if (hours < 48) return `há ${Math.round(hours)} h`;
  return `há ${Math.round(hours / 24)} dias`;
}

const debounce = (fn, ms = 300) => {
  let t;
  return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); };
};

/* ---------------------------------- modal --------------------------------- */

// Fecha a janela e espera o evento de fechamento terminar. Sem essa espera, o
// "close" atrasado da janela anterior cancelava o formulário aberto em seguida.
function fecharModal() {
  const dialog = $('#modal');
  if (!dialog.open) return Promise.resolve();
  return new Promise((resolve) => {
    dialog.addEventListener('close', () => resolve(), { once: true });
    dialog.close();
  });
}

async function openModal({ title, fields, confirmLabel = 'Salvar' }) {
  await fecharModal();
  // A janela de detalhe da franquia deixa ouvintes próprios no corpo; o formulário não usa.
  $('#modal-body').onclick = null;
  $('#modal-body').onchange = null;
  return new Promise((resolve) => {
    const dialog = $('#modal');
    $('#modal-title').textContent = title;
    $('#modal-confirm').textContent = confirmLabel;
    $('#modal-body').innerHTML = fields.map((f) => {
      const req = f.required ? 'required' : '';
      if (f.type === 'textarea') {
        return `<label>${esc(f.label)}<textarea name="${f.name}" ${req}>${esc(f.value ?? '')}</textarea></label>`;
      }
      if (f.type === 'select') {
        const opts = f.options.map((o) =>
          `<option value="${esc(o.value)}"${o.value === f.value ? ' selected' : ''}>${esc(o.label)}</option>`).join('');
        return `<label>${esc(f.label)}<select name="${f.name}">${opts}</select></label>`;
      }
      if (f.type === 'multi') {
        const marcados = new Set((f.value ?? []).map(String));
        return `<fieldset class="full"><legend>${esc(f.label)}</legend><div class="fq-multi">${f.options.map((o) =>
          `<label><input type="checkbox" name="${f.name}" value="${esc(o.value)}"${marcados.has(String(o.value)) ? ' checked' : ''} />${esc(o.label)}</label>`).join('')}</div></fieldset>`;
      }
      if (f.type === 'info') return `<p class="modal-nota${f.tom ? ` modal-nota--${f.tom}` : ''}">${esc(f.label)}</p>`;
      if (f.type === 'checkbox') {
        return `<label class="check">
          <input type="checkbox" name="${f.name}" ${f.value ? 'checked' : ''} />
          ${esc(f.label)}</label>`;
      }
      return `<label>${esc(f.label)}<input type="${f.type ?? 'text'}" name="${f.name}" value="${esc(f.value ?? '')}" ${req} /></label>`;
    }).join('');

    dialog.showModal();
    $('#modal-form').onsubmit = null;
    dialog.addEventListener('close', function handler() {
      dialog.removeEventListener('close', handler);
      if (dialog.returnValue !== 'confirm') return resolve(null);
      const data = new FormData($('#modal-form'));
      const out = {};
      for (const f of fields.filter((x) => x.type !== 'info')) {
        out[f.name] = f.type === 'checkbox' ? data.get(f.name) === 'on'
          : f.type === 'multi' ? data.getAll(f.name)
          : (data.get(f.name) ?? '');
      }
      resolve(out);
    });
  });
}

/* --------------------------------- período -------------------------------- */

// O navegador calcula o início e o fim do dia local e manda em UTC, no mesmo
// formato que o banco guarda. Assim "hoje" é o hoje de quem está usando.
const utc = (d) => d.toISOString().slice(0, 19).replace('T', ' ');
const inicioDoDia = (d) => new Date(d.getFullYear(), d.getMonth(), d.getDate(), 0, 0, 0);
const fimDoDia = (d) => new Date(d.getFullYear(), d.getMonth(), d.getDate(), 23, 59, 59);
const somaDias = (d, n) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + n);
const ddmm = (d) => d.toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit' });

const PERIODOS = {
  tudo: { rotulo: 'Todo o período', faixa: () => null },
  hoje: { rotulo: 'Hoje', faixa: (h) => [inicioDoDia(h), fimDoDia(h)] },
  ontem: { rotulo: 'Ontem', faixa: (h) => [inicioDoDia(somaDias(h, -1)), fimDoDia(somaDias(h, -1))] },
  '7d': { rotulo: 'Últimos 7 dias', faixa: (h) => [inicioDoDia(somaDias(h, -6)), fimDoDia(h)] },
  mes: { rotulo: 'Este mês', faixa: (h) => [new Date(h.getFullYear(), h.getMonth(), 1), fimDoDia(h)] },
  mes_anterior: {
    rotulo: 'Mês anterior',
    faixa: (h) => [new Date(h.getFullYear(), h.getMonth() - 1, 1), fimDoDia(new Date(h.getFullYear(), h.getMonth(), 0))]
  },
  '30d': { rotulo: 'Últimos 30 dias', faixa: (h) => [inicioDoDia(somaDias(h, -29)), fimDoDia(h)] }
};

const periodo = { chave: 'tudo', inicio: null, fim: null };

function faixaAtual() {
  if (periodo.chave === 'custom') {
    return periodo.inicio && periodo.fim ? [periodo.inicio, periodo.fim] : null;
  }
  return PERIODOS[periodo.chave]?.faixa(new Date()) ?? null;
}

/** Acrescenta o período escolhido aos parâmetros de qualquer consulta. */
function comPeriodo(params = new URLSearchParams()) {
  const faixa = faixaAtual();
  if (faixa) {
    params.set('desde', utc(faixa[0]));
    params.set('ate', utc(faixa[1]));
  }
  return params;
}

function rotuloDoPeriodo() {
  const faixa = faixaAtual();
  const rotulo = periodo.chave === 'custom' ? 'Personalizado' : PERIODOS[periodo.chave].rotulo;
  if (!faixa) return { rotulo, faixa: '' };
  const [a, b] = faixa;
  return { rotulo, faixa: ddmm(a) === ddmm(b) ? ddmm(a) : `${ddmm(a)}–${ddmm(b)}` };
}

function avisoForaDoPeriodo(alvo, quantidade, texto) {
  const caixa = $(alvo);
  if (!quantidade) { caixa.hidden = true; caixa.innerHTML = ''; return; }
  caixa.hidden = false;
  caixa.innerHTML = `
    <div class="sb-notice" role="status">
      <span><b>${quantidade}</b> ${texto}</span>
      <button class="sb-btn sb-btn--sm" type="button" data-periodo-tudo>Ver todo o período</button>
    </div>`;
}

/* --------------------------------- triagem -------------------------------- */

function agentBlock(m) {
  if (!m.agent_decision) {
    return m.agente_atrasado
      ? `<div class="sb-agent sb-agent--waiting is-late">O agente ainda não decidiu esta mensagem
           (${waitLabel(m.waiting_hours)}). Talvez ele esteja fora do ar.</div>`
      : `<div class="sb-agent sb-agent--waiting">Aguardando a análise do agente.</div>`;
  }

  const decisao = {
    respondeu: 'Respondeu sozinho',
    escalou: 'Escalou para você',
    ignorou: 'Descartou'
  }[m.agent_decision] ?? m.agent_decision;
  const escalou = Boolean(m.needs_human);
  const conf = m.agent_confidence === null || m.agent_confidence === undefined
    ? null : Math.round(m.agent_confidence * 100);
  const texto = m.agent_reply || m.agent_suggested_reply;
  const rotulo = m.agent_reply ? 'Respondeu ao cliente' : 'Rascunho sugerido para você';

  return `
    <div class="sb-agent ${escalou ? 'sb-agent--escalated' : 'sb-agent--resolved'}">
      <div class="sb-agent__head">
        <span class="sb-agent__who">${ICON.robot}${esc(m.agent_name || 'agente')}</span>
        <span class="sb-badge ${escalou ? 'sb-badge--honey' : 'sb-badge--info'} sb-badge--plain">${esc(decisao)}</span>
        ${m.agent_intent ? `<span>${esc(m.agent_intent)}</span>` : ''}
        ${conf === null ? '' : `<span class="sb-conf">confiança
          <span class="sb-conf__bar"><i style="width:${conf}%"></i></span>
          <span class="sb-score">${conf}%</span></span>`}
      </div>
      ${m.agent_reason ? `<div class="sb-agent__reason"><b>Motivo:</b> ${esc(m.agent_reason)}</div>` : ''}
      ${texto ? `<details><summary>${rotulo}</summary><p>${esc(texto)}</p>
        <button type="button" class="sb-btn sb-btn--sm" data-act="copiar" data-id="${m.id}">
          ${ICON.copy}Copiar texto</button></details>` : ''}
    </div>`;
}

function feedbackRow(m) {
  if (!m.agent_decision) return '';
  if (m.human_feedback) {
    const rotulo = {
      acertou: 'Você marcou: o agente acertou',
      deveria_escalar: 'Você marcou: deveria ter escalado',
      nao_precisava_escalar: 'Você marcou: não precisava escalar',
      resposta_ruim: 'Você marcou: a resposta ficou ruim'
    }[m.human_feedback] ?? m.human_feedback;
    return `<div class="sb-feedback">${esc(rotulo)}</div>`;
  }
  const opcao = (valor, rotulo, classe = 'sb-btn--ghost', icone = '') =>
    `<button class="sb-btn sb-btn--sm ${classe}" data-act="feedback" data-id="${m.id}"
      data-feedback="${valor}">${icone}${rotulo}</button>`;
  return `<div class="sb-feedback">O agente acertou?
    ${opcao('acertou', 'Acertou', 'sb-btn--success', ICON.check)}
    ${m.needs_human
      ? opcao('nao_precisava_escalar', 'Não precisava me chamar')
      : opcao('deveria_escalar', 'Deveria ter me chamado')}
    ${m.agent_reply ? opcao('resposta_ruim', 'Resposta ruim') : ''}</div>`;
}

function whyChips(reasons) {
  if (!reasons) return '';
  const chips = reasons.split(' · ').map((fator) => {
    const [, sinal, rotulo] = fator.match(/^([+-]\d+)\s+(.*)$/) ?? [null, '', fator];
    return `<span>${sinal ? `<b>${esc(sinal)}</b> ` : ''}${esc(rotulo)}</span>`;
  }).join('');
  return `<div class="sb-why">Por que priorizar: ${chips}</div>`;
}

function iniciaisDe(nome) {
  const partes = String(nome ?? '').trim().split(/\s+/).slice(0, 2);
  return partes.map((p) => p[0]?.toUpperCase() ?? '').join('') || '?';
}

function messageCard(m) {
  const done = ['respondida', 'arquivada', 'auto_respondida'].includes(m.status);
  const nome = m.contact_name ?? m.sender_name;

  const prioridade = { alta: 'Alta', media: 'Média', baixa: 'Baixa' }[m.priority] ?? m.priority;
  const prioBadge = `<span class="sb-badge ${m.priority === 'alta' ? 'sb-badge--danger' : ''} sb-badge--plain">${prioridade}</span>`;
  const status = {
    triagem: '<span class="sb-badge">Em análise do agente</span>',
    escalada: '<span class="sb-badge sb-badge--honey">Precisa de você</span>',
    auto_respondida: '<span class="sb-badge sb-badge--info">Agente respondeu</span>',
    respondida: '<span class="sb-badge sb-badge--success">Respondida</span>',
    arquivada: '<span class="sb-badge">Descartada</span>'
  }[m.status] ?? '';

  const regua = m.priority === 'alta' ? '' : m.priority === 'media' ? ' sb-msg__prio--mid' : ' sb-msg__prio--low';
  const org = [
    m.contact_company,
    m.is_customer ? 'cliente ativo' : null,
    m.onboarding ? `onboarding em ${m.onboarding.stage_label}` : null
  ].filter(Boolean).join(' · ');

  const abrirWhats = m.whatsapp_link
    ? `<a class="sb-btn" href="${esc(m.whatsapp_link)}" target="_blank" rel="noopener noreferrer">
         ${m.whatsapp_destino === 'grupo' ? `${ICON.group}Abrir grupo` : `${ICON.chat}Abrir conversa`}
       </a>`
    : '';

  const acoes = done
    ? `<button class="sb-btn" data-act="reabrir" data-id="${m.id}">${ICON.undo}Assumir de volta</button>${abrirWhats}`
    : `<button class="sb-btn sb-btn--primary" data-act="responder" data-id="${m.id}">${ICON.check}Marcar respondida</button>
       ${m.status === 'triagem'
        ? `<button class="sb-btn" data-act="escalar" data-id="${m.id}">${ICON.arrow}Trazer para mim</button>` : ''}
       <button class="sb-btn" data-act="prioridade" data-id="${m.id}">${ICON.flag}Prioridade</button>
       <button class="sb-btn" data-act="nota" data-id="${m.id}">${ICON.note}Nota</button>
       ${abrirWhats}
       <button class="sb-btn sb-btn--danger" data-act="arquivar" data-id="${m.id}">${ICON.x}Descartar</button>`;

  return `
  <article class="sb-msg ${done ? 'is-done' : ''}">
    <span class="sb-msg__prio${regua}" aria-hidden="true"></span>
    <div class="sb-msg__head">
      <span class="sb-avatar">${esc(iniciaisDe(nome))}</span>
      <div class="sb-msg__who">
        <span class="sb-msg__name">${esc(nome)}</span>
        ${org ? `<span class="sb-msg__org">${esc(org)}</span>` : ''}
      </div>
      <div class="sb-msg__meta">
        ${prioBadge}
        <span class="sb-score ${m.score >= 80 ? 'sb-score--high' : ''}">${m.score}</span>
        ${status}
        ${m.overdue ? '<span class="sb-badge sb-badge--danger">Fora do prazo</span>' : ''}
        <span>${esc(CANAIS[m.channel] ?? m.channel)} · ${waitLabel(m.waiting_hours)}</span>
      </div>
    </div>
    ${m.subject ? `<div class="sb-msg__org">${esc(m.subject)}</div>` : ''}
    <p class="sb-msg__text">${esc(m.body)}</p>
    ${agentBlock(m)}
    ${whyChips(m.reasons)}
    <div class="sb-msg__actions">
      ${acoes}
      <span class="sb-msg__owner">Responsável: <b>${esc(m.assigned_to || 'ninguém')}</b></span>
    </div>
    ${m.internal_note ? `<div class="sb-msg__note">${esc(m.internal_note)}</div>` : ''}
    ${feedbackRow(m)}
  </article>`;
}

const quando = (s) => `pausado em ${doBanco(s).toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })}`;

// Grupos em que o agente parou porque a franquia percebeu que é robô.
async function renderPausas() {
  const caixa = $('#pausas-notice');
  let lista = [];
  try { lista = await apiCall('/agent/pausas'); } catch { /* sem pausas, sem aviso */ }
  if (!lista.length) { caixa.hidden = true; caixa.innerHTML = ''; return; }
  caixa.hidden = false;
  caixa.innerHTML = `
    <div class="sb-notice sb-notice--danger" role="alert">
      <span><b>Agente pausado em ${lista.length} ${lista.length === 1 ? 'grupo' : 'grupos'}.</b>
        A franquia percebeu que estava falando com um robô. Ele volta sozinho quando você escrever no grupo.</span>
      ${lista.map((p) => `
        <div class="sb-notice__row">
          <span class="sb-notice__grupo"><b>${esc(p.franchise_name || p.group_name)}</b>${p.trecho ? ` · “${esc(p.trecho.slice(0, 90))}${p.trecho.length > 90 ? '…' : ''}”` : ''}
            <small> · ${esc(quando(p.pausado_em))}</small></span>
          ${p.whatsapp_group_link ? `<a class="sb-btn sb-btn--sm" href="${esc(p.whatsapp_group_link)}" target="_blank" rel="noopener noreferrer">${ICON.group}Abrir grupo</a>` : ''}
          <button class="sb-btn sb-btn--sm" type="button" data-retomar="${esc(p.group_id)}">Reativar agente</button>
        </div>`).join('')}
    </div>`;
}

$('#pausas-notice').addEventListener('click', async (e) => {
  const id = e.target.closest('[data-retomar]')?.dataset.retomar;
  if (!id) return;
  try {
    await apiCall('/agent/pausas/retomar', { method: 'POST', body: { group_id: id, actor: 'guilherme' } });
    toast('Agente reativado neste grupo.');
    await renderPausas();
  } catch (err) { toast(err.message); }
});

async function renderMessages() {
  renderPausas();
  const params = comPeriodo(new URLSearchParams(
    Object.entries({ ...state.msgFilters, ...FILAS[state.fila] }).filter(([, v]) => v)
  ));
  const list = await apiCall(`/messages?${params}`);
  $('#msg-list').innerHTML = list.length
    ? list.map(messageCard).join('')
    : '<div class="empty">Nenhuma mensagem com esses filtros.</div>';
}

// tom: 'accent' (lima, o destaque positivo), 'attention' (amarelo, precisa de
// gente) ou 'danger' (vermelho). Sem tom, o card fica neutro.
function statCard({ label, value, delta = null, tom = '', barra = null }) {
  return `
    <div class="sb-stat ${tom ? `sb-stat--${tom}` : ''}">
      <span class="sb-stat__label">${esc(label)}</span>
      <span class="sb-stat__value">${esc(value)}</span>
      ${delta ? `<span class="sb-stat__delta ${delta.tom}">${esc(delta.texto)}</span>` : ''}
      ${barra === null ? '' : `<span class="sb-stat__bar" aria-hidden="true"><i style="width:${Math.max(0, Math.min(100, barra))}%"></i></span>`}
    </div>`;
}

async function renderKpis() {
  const d = await apiCall(`/dashboard?${comPeriodo()}`);
  const horas = `${num(d.tempo_medio_resposta_horas)}h`;
  const cards = [
    {
      label: 'Precisam de você',
      value: d.escaladas,
      tom: d.escaladas > 0 ? 'attention' : '',
      delta: d.escaladas > 0 ? { tom: '', texto: `${d.alta_prioridade} com prioridade alta` } : { tom: 'is-up', texto: 'Fila vazia' }
    },
    {
      label: 'Fora do prazo',
      value: d.atrasadas,
      tom: d.atrasadas > 0 ? 'danger' : '',
      delta: d.atrasadas === 0 ? { tom: 'is-up', texto: 'Tudo em dia' } : { tom: 'is-down', texto: 'Responder primeiro' }
    },
    { label: 'Aguardando o agente', value: d.aguardando_agente },
    { label: 'Respondidas pelo agente', value: d.auto_respondidas },
    {
      label: 'Resolvidas sem humano',
      value: `${d.taxa_automacao}%`,
      tom: 'accent',
      barra: d.taxa_automacao
    },
    { label: 'Tempo médio de resposta', value: horas }
  ];
  $('#kpis').innerHTML = cards.map(statCard).join('');

  $('#kpis-panel').innerHTML = cards.map(statCard).join('') +
    statCard({ label: 'Contatos', value: num(d.contatos) }) +
    statCard({ label: 'Clientes ativos', value: num(d.clientes) });

  avisoForaDoPeriodo('#msg-notice', d.pendentes_fora_do_periodo,
    d.pendentes_fora_do_periodo === 1
      ? 'mensagem pendente chegou fora deste período e não aparece na fila.'
      : 'mensagens pendentes chegaram fora deste período e não aparecem na fila.');

  // Contadores das abas de filtro.
  const contagens = { precisa: d.escaladas, aguardando: d.aguardando_agente, auto: d.auto_respondidas };
  for (const [chave, valor] of Object.entries(contagens)) {
    const alvo = $(`[data-count="${chave}"]`);
    if (alvo) alvo.textContent = valor;
  }

  const bars = (rows, keyName) => {
    if (!rows.length) return '<div class="sb-msg__org">Sem dados.</div>';
    const max = Math.max(...rows.map((r) => r.n));
    return rows.map((r) => `
      <div class="bar-row"><span>${esc(r[keyName])}</span>
        <span class="bar" style="width:${Math.round((r.n / max) * 100)}%"></span>
        <span class="n">${r.n}</span></div>`).join('');
  };
  $('#chart-channel').innerHTML = bars(
    d.por_canal.map((r) => ({ channel: CANAIS[r.channel] ?? r.channel, n: r.n })), 'channel');
  $('#chart-stage').innerHTML = bars(d.pipeline, 'stage');

  const rotuloDecisao = {
    respondeu: 'respondeu sozinho', escalou: 'escalou para humano',
    ignorou: 'descartou', 'sem decisão': 'ainda sem decisão'
  };
  $('#chart-agent').innerHTML = bars(
    d.por_decisao_do_agente.map((r) => ({ decisao: rotuloDecisao[r.decisao] ?? r.decisao, n: r.n })), 'decisao');

  const rotuloFeedback = {
    acertou: 'acertou', deveria_escalar: 'deveria ter escalado',
    nao_precisava_escalar: 'escalou sem precisar', resposta_ruim: 'resposta ruim'
  };
  $('#chart-feedback').innerHTML = d.feedback_agente.length
    ? bars(d.feedback_agente.map((r) => ({ feedback: rotuloFeedback[r.feedback] ?? r.feedback, n: r.n })), 'feedback')
    : '<div class="sb-msg__org">Ninguém avaliou o agente ainda. Use os botões nos cards da triagem.</div>';
}

async function handleMessageAction(act, id) {
  if (act === 'responder') await apiCall(`/messages/${id}`, { method: 'PATCH', body: { status: 'respondida', actor: CS_PADRAO } });
  else if (act === 'escalar') await apiCall(`/messages/${id}`, { method: 'PATCH', body: { status: 'escalada', assigned_to: CS_PADRAO, actor: CS_PADRAO } });
  else if (act === 'copiar') {
    const m = await apiCall(`/messages/${id}`);
    const texto = m.agent_reply || m.agent_suggested_reply;
    try {
      await navigator.clipboard.writeText(texto);
      toast('Texto copiado.');
    } catch {
      toast('Seu navegador bloqueou a cópia. Selecione o texto na tela.');
    }
    return;
  }
  else if (act === 'arquivar') await apiCall(`/messages/${id}`, { method: 'PATCH', body: { status: 'arquivada', actor: CS_PADRAO } });
  else if (act === 'reabrir') await apiCall(`/messages/${id}`, { method: 'PATCH', body: { status: 'escalada', assigned_to: CS_PADRAO, actor: CS_PADRAO } });
  else if (act === 'prioridade') {
    const form = await openModal({
      title: 'Ajustar prioridade',
      fields: [{ name: 'priority', label: 'Prioridade', type: 'select', options: [
        { value: 'alta', label: 'Alta (responder em até 2h)' },
        { value: 'media', label: 'Média (até 8h)' },
        { value: 'baixa', label: 'Baixa (até 24h)' }
      ] }]
    });
    if (!form) return;
    await apiCall(`/messages/${id}`, { method: 'PATCH', body: { ...form, actor: CS_PADRAO } });
  } else if (act === 'nota') {
    const current = await apiCall(`/messages/${id}`);
    const form = await openModal({
      title: 'Nota interna',
      fields: [{ name: 'internal_note', label: 'Nota para a equipe', type: 'textarea', value: current.internal_note }]
    });
    if (!form) return;
    await apiCall(`/messages/${id}`, { method: 'PATCH', body: { ...form, actor: CS_PADRAO } });
  }
  toast('Mensagem atualizada.');
  await Promise.all([renderMessages(), renderKpis()]);
}

async function enviarFeedback(id, feedback) {
  await apiCall(`/messages/${id}/feedback`, { method: 'POST', body: { feedback, actor: CS_PADRAO } });
  toast('Avaliação registrada. Isso ajuda a ajustar o agente.');
  await Promise.all([renderMessages(), renderKpis()]);
}

/* -------------------------------- contatos -------------------------------- */

const STAGES = [
  { value: 'lead', label: 'Lead' }, { value: 'qualificado', label: 'Qualificado' },
  { value: 'proposta', label: 'Proposta' }, { value: 'cliente', label: 'Cliente' },
  { value: 'perdido', label: 'Perdido' }
];

async function renderContacts() {
  const params = comPeriodo(new URLSearchParams(Object.entries(state.contactFilters).filter(([, v]) => v)));
  const rows = await apiCall(`/contacts?${params}`);
  const tbody = $('#contact-table tbody');
  tbody.innerHTML = rows.length ? rows.map((c) => `
    <tr>
      <td><b>${esc(c.name)}</b>${c.tags ? `<div class="meta">${esc(c.tags)}</div>` : ''}</td>
      <td>${esc(c.company || '—')}</td>
      <td class="meta">${esc(c.email || '')}${c.email && c.phone ? '<br>' : ''}${esc(c.phone || '')}</td>
      <td><span class="sb-badge sb-badge--plain">${esc(c.stage)}</span></td>
      <td>${esc(c.owner || '—')}</td>
      <td>${c.is_customer
        ? '<span class="sb-badge sb-badge--success">Cliente</span>'
        : '<span class="meta">não</span>'}</td>
      <td><button class="sb-btn sb-btn--sm" data-contact="${c.id}">Editar</button></td>
    </tr>`).join('')
    : '<tr><td colspan="7" class="empty">Nenhum contato encontrado.</td></tr>';
}

function contactFields(c = {}) {
  return [
    { name: 'name', label: 'Nome', value: c.name, required: true },
    { name: 'company', label: 'Empresa', value: c.company },
    { name: 'email', label: 'E-mail', type: 'email', value: c.email },
    { name: 'phone', label: 'Telefone / WhatsApp', value: c.phone },
    { name: 'stage', label: 'Etapa', type: 'select', options: STAGES, value: c.stage ?? 'lead' },
    { name: 'owner', label: 'Responsável', value: c.owner ?? CS_PADRAO },
    { name: 'tags', label: 'Tags (separadas por vírgula)', value: c.tags },
    { name: 'is_customer', label: 'É cliente ativo (prioriza as mensagens dele)', type: 'checkbox', value: Boolean(c.is_customer) },
    { name: 'notes', label: 'Observações', type: 'textarea', value: c.notes }
  ];
}

/* -------------------------------- onboarding ------------------------------- */

const onb = { stages: [], filtros: { q: '', situacao: 'ativo' } };

async function carregarEtapas() {
  if (onb.stages.length) return onb.stages;
  const meta = await apiCall('/onboarding/meta');
  onb.stages = meta.STAGES;
  onb.prazoDias = meta.PRAZO_DIAS ?? 5;
  onb.prazoUteis = Boolean(meta.PRAZO_UTEIS);
  const texto = `Meta de agilidade: todas as tarefas concluídas em até ${onb.prazoDias} dias${onb.prazoUteis ? ' úteis' : ''} desde o início.`;
  if ($('#onb-meta')) $('#onb-meta').textContent = texto;
  return onb.stages;
}

// Selo da meta de agilidade: onboarding completo em até N dias.
const diasTexto = (n) => {
  const v = Math.round(Math.abs(n) * 10) / 10;
  const inteiro = Math.max(1, Math.round(v));
  return v < 1 ? 'menos de 1 dia' : `${inteiro} ${inteiro === 1 ? 'dia' : 'dias'}`;
};

function seloDoPrazo(p) {
  if (!p) return '';
  const titulo = `Meta: tudo concluído em até ${p.dias} dias${p.uteis ? ' úteis' : ''}`;
  switch (p.situacao) {
    case 'no_prazo':
      return `<span class="sb-badge sb-badge--success sb-badge--plain prazo-ok" title="${titulo}">${ICON.check}No prazo · ${esc(diasTexto(p.dias_decorridos))}</span>`;
    case 'fora_do_prazo':
      return `<span class="sb-badge sb-badge--danger sb-badge--plain" title="${titulo}">${ICON.clock}Fora do prazo · ${esc(diasTexto(p.dias_decorridos))}</span>`;
    case 'anterior':
      return `<span class="sb-badge sb-badge--plain" title="Concluída antes do CRM: fica fora da meta de ${p.dias} dias">${ICON.check}Antes do CRM</span>`;
    case 'estourado':
      return `<span class="sb-badge sb-badge--danger sb-badge--plain" title="${titulo}">${ICON.clock}Atrasada ${esc(diasTexto(p.dias_restantes))}</span>`;
    case 'vence_logo':
      return `<span class="sb-badge sb-badge--honey sb-badge--plain" title="${titulo}">${ICON.clock}Falta ${esc(diasTexto(p.dias_restantes))}</span>`;
    default:
      return `<span class="sb-badge sb-badge--plain" title="${titulo}">${ICON.clock}Faltam ${esc(diasTexto(p.dias_restantes))}</span>`;
  }
}

function onbCard(o) {
  const progresso = o.total_tarefas ? Math.round((o.tarefas_feitas / o.total_tarefas) * 100) : 0;
  const etapaAtual = onb.stages.findIndex((s) => s.key === o.stage);
  const proxima = onb.stages[etapaAtual + 1];
  const tags = [];
  if (o.origem === 'whatsapp') tags.push('<span class="sb-badge sb-badge--info">Veio do WhatsApp</span>');
  if (o.bloqueada) tags.push('<span class="sb-badge sb-badge--danger">Tarefa travada</span>');
  if (o.agente_pausado) tags.push('<span class="sb-badge sb-badge--danger">Agente pausado</span>');
  for (const t of o.antecipadas ?? []) {
    tags.push(`<span class="sb-badge sb-badge--accent" title="${esc(t.note || 'Feito antes de chegar a vez desta etapa')}">${ICON.check}${esc(t.title)} já feito</span>`);
  }
  // Tarefas sem coluna (o CTN): o card mostra se já foram feitas. Concluir exige que estejam.
  if (o.stage !== 'concluido') {
    const colunasFeitas = o.tasks.filter((t) => onb.stages.some((s) => s.key === t.task_key)).every((t) => t.status === 'feito');
    for (const t of o.sem_coluna ?? []) {
      if (t.status === 'feito') {
        tags.push(`<span class="sb-badge sb-badge--accent" title="${esc(t.note || `${t.title} feito`)}">${ICON.check}${esc(t.title)} feito</span>`);
      } else if (t.status === 'bloqueado') {
        tags.push(`<span class="sb-badge sb-badge--danger" title="${esc(t.note)}">${esc(t.title)} travado</span>`);
      } else if (colunasFeitas) {
        tags.push(`<span class="sb-badge sb-badge--honey" title="Marque o ${esc(t.title)} no card para concluir">Falta só o ${esc(t.title)}</span>`);
      } else {
        tags.push(`<span class="sb-badge" title="Ainda não feito. Pode ser feito a qualquer momento, inclusive pela franquia no formulário de onboarding.">${esc(t.title)} pendente</span>`);
      }
    }
  }
  if (o.parada) tags.push(`<span class="sb-badge sb-badge--honey">Parada há ${o.dias_na_etapa}d</span>`);
  const prazo = seloDoPrazo(o.prazo);
  if (prazo) tags.unshift(prazo);

  return `
  <article class="onb" draggable="true" data-id="${o.id}">
    <div class="onb__top">
      <span class="sb-avatar" style="width:28px;height:28px;font-size:11px">${esc(iniciaisDe(o.franchise_name))}</span>
      <span class="onb__name">${esc(o.franchise_name)}</span>
      ${o.whatsapp_link
        ? `<a class="sb-btn sb-btn--sm onb__whats" href="${esc(o.whatsapp_link)}" target="_blank" rel="noopener noreferrer"
             title="${o.whatsapp_destino === 'grupo' ? 'Abrir o grupo da franquia' : 'Abrir a conversa com o contato'}"
             aria-label="${o.whatsapp_destino === 'grupo' ? 'Abrir o grupo da franquia no WhatsApp' : 'Abrir a conversa no WhatsApp'}">
             ${o.whatsapp_destino === 'grupo' ? ICON.group : ICON.chat}</a>`
        : ''}
    </div>
    <div class="onb__meta">
      ${o.plan ? `${esc(o.plan)} · ` : ''}há ${o.dias_desde_o_inicio}d${o.owner ? ` · ${esc(o.owner)}` : ''}
    </div>
    ${tags.length ? `<div class="onb__tags">${tags.join('')}</div>` : ''}
    <div class="progress" title="${o.tarefas_feitas} de ${o.total_tarefas} tarefas">
      <i style="width:${progresso}%"></i>
    </div>
    <div class="onb__actions">
      <button class="sb-btn sb-btn--sm" data-onb="abrir" data-id="${o.id}">${ICON.eye}Abrir</button>
      ${proxima
        ? `<button class="sb-btn sb-btn--sm ${proxima.key === 'concluido' ? 'sb-btn--primary' : ''}"
             data-onb="avancar" data-id="${o.id}" data-stage="${proxima.key}">
             ${proxima.key === 'concluido' ? `${ICON.check}Concluir` : `${ICON.arrow}Avançar`}
           </button>`
        : `<button class="sb-btn sb-btn--sm" data-onb="reabrir" data-id="${o.id}">${ICON.undo}Reabrir</button>`}
    </div>
  </article>`;
}

async function renderOnboarding() {
  await carregarEtapas();
  const params = comPeriodo(new URLSearchParams(Object.entries(onb.filtros).filter(([, v]) => v)));
  const [lista, stats, mensagens] = await Promise.all([
    apiCall(`/onboarding?${params}`),
    apiCall(`/onboarding/stats?${comPeriodo()}`),
    apiCall('/esteira/mensagens').catch(() => null)
  ]);
  onb.mensagens = mensagens;
  atualizarBotaoMensagens();

  const totalAtivo = stats.em_andamento + stats.concluidos;
  const pz = stats.prazo;
  const unidade = `${pz.dias} dias${pz.uteis ? ' úteis' : ''}`;
  $('#onb-kpis').innerHTML = [
    {
      label: 'Em implantação',
      value: stats.em_andamento,
      delta: pz.em_andamento_estourado
        ? { tom: 'is-down', texto: `${pz.em_andamento_estourado} com prazo estourado` }
        : (stats.em_andamento ? { tom: 'is-up', texto: 'Todas dentro do prazo' } : null)
    },
    {
      label: `No prazo de ${unidade}`,
      value: pz.concluidas ? `${pz.taxa_no_prazo}%` : '—',
      tom: pz.concluidas ? 'accent' : '',
      delta: { tom: '', texto: pz.concluidas ? `${pz.no_prazo} de ${pz.concluidas} concluídas` : (pz.anteriores_ao_crm ? 'Nenhuma concluída pelo CRM ainda' : 'Nenhuma concluída ainda') },
      barra: pz.concluidas ? pz.taxa_no_prazo : null
    },
    { label: `Paradas há ${stats.alerta_dias}+ dias`, value: stats.paradas, tom: stats.paradas > 0 ? 'attention' : '' },
    { label: 'Com tarefa travada', value: stats.bloqueadas, tom: stats.bloqueadas > 0 ? 'danger' : '' },
    {
      label: 'Concluídas',
      value: stats.concluidos,
      barra: totalAtivo ? Math.round((stats.concluidos / totalAtivo) * 100) : 0
    },
    { label: 'Dias até concluir', value: num(stats.dias_medios_para_concluir) }
  ].map(statCard).join('');

  avisoForaDoPeriodo('#onb-notice', stats.em_andamento_fora_do_periodo,
    stats.em_andamento_fora_do_periodo === 1
      ? 'franquia em implantação começou fora deste período e não aparece na esteira.'
      : 'franquias em implantação começaram fora deste período e não aparecem na esteira.');

  $('#onb-board').innerHTML = onb.stages.map((stage) => {
    const cards = lista.filter((o) => o.stage === stage.key);
    return `
      <section class="col is-${esc(stage.tone ?? 'neutral')}" data-stage="${stage.key}">
        <header class="col-head"><span class="dot"></span>${esc(stage.label)}${iconeMensagem(stage.key)}
          <span class="count">${cards.length}</span></header>
        <div class="col-body">
          ${cards.length ? cards.map(onbCard).join('') : '<div class="col-empty">Arraste franquias para cá</div>'}
        </div>
      </section>`;
  }).join('');
}

// Datas do formulário: o campo mostra o dia local; o banco guarda em UTC.
const paraData = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const doBanco = (s) => new Date(`${String(s).replace(' ', 'T')}Z`);

function inicioParaEnvio(valor, original) {
  if (!valor) return undefined;
  // Sem mudança, mantém o horário exato que já estava salvo.
  if (original && valor === paraData(doBanco(original))) return undefined;
  // Franquia nova começando hoje: o servidor usa a hora atual.
  if (!original && valor === paraData(new Date())) return undefined;
  const [a, m, d] = valor.split('-').map(Number);
  // Data escolhida à mão conta do começo do dia, o jeito mais conservador para a meta.
  return utc(new Date(a, m - 1, d, 0, 0, 0));
}

function prepararFranquia(form, original) {
  const { inicio, ...resto } = form;
  const started = inicioParaEnvio(inicio, original);
  return started ? { ...resto, started_at: started } : resto;
}

function textoDoPrazo(o) {
  const p = o.prazo;
  if (!p) return '';
  const inicio = doBanco(o.started_at).toLocaleDateString('pt-BR');
  const vence = new Date(p.vence_em).toLocaleDateString('pt-BR');
  const meta = `${p.dias} dias${p.uteis ? ' úteis' : ''}`;
  const base = `Início em <b>${esc(inicio)}</b> · meta de ${esc(meta)}, até <b>${esc(vence)}</b>`;
  if (p.situacao === 'anterior') return `${seloDoPrazo(p)} Concluída antes do CRM, por isso fica fora da meta de ${esc(meta)}.`;
  if (p.situacao === 'no_prazo') return `${base}<br>${seloDoPrazo(p)} Concluída em ${esc(diasTexto(p.dias_decorridos))}.`;
  if (p.situacao === 'fora_do_prazo') return `${base}<br>${seloDoPrazo(p)} Concluída em ${esc(diasTexto(p.dias_decorridos))}.`;
  return `${base}<br>${seloDoPrazo(p)}`;
}

function camposFranquia(o = {}) {
  return [
    { name: 'franchise_name', label: 'Nome da franquia', value: o.franchise_name, required: true },
    { name: 'contact_name', label: 'Pessoa de contato', value: o.contact_name },
    { name: 'phone', label: 'WhatsApp', value: o.phone },
    { name: 'plan', label: 'Produto ou plano', value: o.plan },
    { name: 'owner', label: 'Responsável pela implantação', value: o.owner ?? CS_PADRAO },
    { name: 'whatsapp_group_name', label: 'Nome do grupo no WhatsApp', value: o.whatsapp_group_name },
    { name: 'whatsapp_group_link', label: 'Link de convite do grupo (chat.whatsapp.com/…)', value: o.whatsapp_group_link },
    {
      name: 'inicio',
      label: `Início do onboarding (a meta de ${onb.prazoDias ?? 5} dias conta a partir deste dia)`,
      type: 'date',
      value: paraData(o.started_at ? doBanco(o.started_at) : new Date())
    },
    { name: 'notes', label: 'Observações', type: 'textarea', value: o.notes }
  ];
}

async function abrirOnboarding(id) {
  const o = await apiCall(`/onboarding/${id}`);
  const etapa = onb.stages.find((s) => s.key === o.stage);
  const dialog = $('#modal');
  $('#modal-title').textContent = o.franchise_name;
  $('#modal-confirm').textContent = 'Fechar';
  $('#modal-body').innerHTML = `
    <div class="modal-info">Etapa atual: <b>${esc(etapa?.label ?? o.stage)}</b> · há ${o.dias_na_etapa}d nesta etapa
      · ${o.tarefas_feitas} de ${o.total_tarefas} tarefas
      <br>${textoDoPrazo(o)}
      ${o.whatsapp_group_name ? `<br>Grupo: ${esc(o.whatsapp_group_name)}` : ''}
      ${o.notes ? `<br>${esc(o.notes)}` : ''}
      ${o.whatsapp_link
        ? `<br><a href="${esc(o.whatsapp_link)}" target="_blank" rel="noopener noreferrer">
             ${o.whatsapp_destino === 'grupo' ? 'Abrir o grupo no WhatsApp' : 'Abrir a conversa no WhatsApp'}</a>`
        : '<br>Sem link do grupo. Cole o convite em Editar dados para abrir daqui.'}
    </div>
    <div class="tasks">
      ${o.tasks.map((t) => `
        <label class="task ${t.status === 'feito' ? 'done' : ''} ${t.status === 'bloqueado' ? 'blocked' : ''}">
          <input type="checkbox" data-task="${t.task_key}" ${t.status === 'feito' ? 'checked' : ''} />
          <span class="task__title">${esc(t.title)}
            ${t.done_at ? `<small>concluída em ${esc(t.done_at.slice(0, 10).split('-').reverse().join('/'))}</small>` : ''}
            ${t.status === 'bloqueado' ? '<small>travada, esperando o franqueado</small>' : ''}
          </span>
          <button type="button" class="sb-btn sb-btn--sm sb-btn--ghost" data-travar="${t.task_key}">
            ${t.status === 'bloqueado' ? 'Destravar' : 'Travar'}
          </button>
        </label>`).join('')}
    </div>
    <div class="modal-actions" style="justify-content:flex-start">
      <button type="button" class="sb-btn sb-btn--sm" data-editar="${o.id}">Editar dados</button>
      <button type="button" class="sb-btn sb-btn--sm" data-pausar="${o.id}">
        ${o.situacao === 'ativo' ? 'Pausar' : 'Retomar'}
      </button>
    </div>`;
  dialog.showModal();

  $('#modal-body').onclick = async (e) => {
    const alvoTravar = e.target.closest('[data-travar]');
    const alvoEditar = e.target.closest('[data-editar]');
    const alvoPausar = e.target.closest('[data-pausar]');
    try {
      if (alvoTravar) {
        const task = o.tasks.find((t) => t.task_key === alvoTravar.dataset.travar);
        await apiCall(`/onboarding/${id}/tasks/${task.task_key}`, {
          method: 'PATCH',
          body: { status: task.status === 'bloqueado' ? 'pendente' : 'bloqueado', actor: CS_PADRAO }
        });
        await fecharModal();
        await renderOnboarding();
        abrirOnboarding(id);
      } else if (alvoEditar) {
        await fecharModal();
        const form = await openModal({ title: `Editar ${o.franchise_name}`, fields: camposFranquia(o) });
        if (form) {
          await apiCall(`/onboarding/${id}`, { method: 'PATCH', body: { ...prepararFranquia(form, o.started_at), actor: CS_PADRAO } });
          toast('Franquia atualizada.');
        }
        await renderOnboarding();
      } else if (alvoPausar) {
        await apiCall(`/onboarding/${id}`, {
          method: 'PATCH',
          body: { situacao: o.situacao === 'ativo' ? 'pausado' : 'ativo', actor: CS_PADRAO }
        });
        dialog.close();
        toast(o.situacao === 'ativo' ? 'Implantação pausada.' : 'Implantação retomada.');
        await renderOnboarding();
      }
    } catch (err) { toast(err.message); }
  };

  $('#modal-body').onchange = async (e) => {
    const check = e.target.closest('input[data-task]');
    if (!check) return;
    try {
      const depoisDaTarefa = await apiCall(`/onboarding/${id}/tasks/${check.dataset.task}`, {
        method: 'PATCH',
        body: { status: check.checked ? 'feito' : 'pendente', actor: CS_PADRAO }
      });
      const aviso = avisoDoEnvio(depoisDaTarefa.mensagem);
      if (aviso) toast(aviso);
      await renderOnboarding();
      const atualizado = await apiCall(`/onboarding/${id}`);
      if (atualizado.stage === 'concluido') {
        dialog.close();
        toast(`${atualizado.franchise_name}: implantação concluída 🎉`);
      }
    } catch (err) { toast(err.message); }
  };
}

$('#new-onboarding').addEventListener('click', async () => {
  const form = await openModal({
    title: 'Nova franquia na esteira',
    confirmLabel: 'Começar onboarding',
    fields: camposFranquia()
  });
  if (!form) return;
  try {
    const criada = await apiCall('/onboarding', { method: 'POST', body: { ...prepararFranquia(form), actor: CS_PADRAO } });
    toast(`${criada.franchise_name} entrou na esteira.`);
    await renderOnboarding();
  } catch (err) { toast(err.message); }
});

$('#onb-search').addEventListener('input', debounce((e) => {
  onb.filtros.q = e.target.value.trim();
  renderOnboarding();
}));
$('#onb-situacao').addEventListener('change', (e) => {
  onb.filtros.situacao = e.target.value;
  renderOnboarding();
});

$('#onb-board').addEventListener('click', async (e) => {
  const btn = e.target.closest('button[data-onb]');
  if (!btn) return;
  try {
    if (btn.dataset.onb === 'abrir') return abrirOnboarding(btn.dataset.id);
    const stage = btn.dataset.onb === 'reabrir' ? 'teste_agente' : btn.dataset.stage;
    await moverCard(btn.dataset.id, stage);
  } catch (err) { toast(err.message); }
});

// Arrastar cards entre colunas.
let arrastando = null;
$('#onb-board').addEventListener('dragstart', (e) => {
  const card = e.target.closest('.onb');
  if (!card) return;
  arrastando = card.dataset.id;
  card.classList.add('is-dragging');
  e.dataTransfer.effectAllowed = 'move';
  e.dataTransfer.setData('text/plain', card.dataset.id);
});
$('#onb-board').addEventListener('dragend', (e) => {
  e.target.closest('.onb')?.classList.remove('is-dragging');
  $$('.col').forEach((c) => c.classList.remove('is-over'));
  arrastando = null;
});
$('#onb-board').addEventListener('dragover', (e) => {
  const col = e.target.closest('.col');
  if (!col || !arrastando) return;
  e.preventDefault();
  $$('.col').forEach((c) => c.classList.toggle('is-over', c === col));
});
$('#onb-board').addEventListener('drop', async (e) => {
  const col = e.target.closest('.col');
  if (!col) return;
  e.preventDefault();
  const id = e.dataTransfer.getData('text/plain') || arrastando;
  $$('.col').forEach((c) => c.classList.remove('is-over'));
  if (!id) return;
  try {
    await moverCard(id, col.dataset.stage);
  } catch (err) { toast(err.message); }
});

/* ------------------------- mensagens automáticas da esteira ------------------------- */
// Avançar o card manda no grupo da franquia a mensagem padrão da nova etapa.
// Movendo à mão, o CS vê a mensagem antes e pode editar ou mover sem enviar.

const STATUS_ENVIO = {
  enviado: 'Mensagem enviada no grupo.',
  desligado: 'Envio automático desligado: nenhuma mensagem saiu.',
  sem_grupo: 'Franquia sem grupo de WhatsApp: nenhuma mensagem saiu.',
  sem_texto: 'Essa etapa não tem mensagem ativa.',
  nao_enviar: 'Movido sem enviar mensagem.',
  sem_tabelas: 'Mensagens da esteira ainda não configuradas no banco.'
};
const avisoDoEnvio = (m) => (m ? (m.status === 'falhou' ? `A mensagem não saiu: ${m.erro}` : STATUS_ENVIO[m.status] ?? '') : '');

function iconeMensagem(stage) {
  const m = onb.mensagens?.mensagens?.find((x) => x.stage === stage);
  if (!m?.ativo || !m.texto.trim()) return '';
  const ligado = onb.mensagens.envio_ligado;
  return ` <span class="col-msg${ligado ? ' is-on' : ''}" title="Ao entrar aqui, a franquia recebe a mensagem padrão desta etapa${ligado ? '' : ' (envio desligado)'}">${ICON.chat}</span>`;
}

function atualizarBotaoMensagens() {
  const b = $('#onb-mensagens');
  if (!b || !onb.mensagens) return;
  b.querySelector('.estado').textContent = onb.mensagens.envio_ligado ? 'ligado' : 'desligado';
  b.classList.toggle('is-on', onb.mensagens.envio_ligado);
}

async function moverCard(id, stage) {
  const atual = await apiCall(`/onboarding/${id}`);
  const etapas = onb.stages.map((s) => s.key);
  const avanca = etapas.indexOf(stage) > etapas.indexOf(atual.stage);
  let corpo = { stage, actor: CS_PADRAO };
  if (avanca) {
    const p = await apiCall(`/onboarding/${id}/mensagem?stage=${encodeURIComponent(stage)}`);
    if (p.texto && p.ativo) {
      const rotulo = onb.stages.find((s) => s.key === stage)?.label ?? stage;
      const aviso = !p.envio_ligado ? 'O envio automático está desligado: o card muda de etapa e a mensagem não sai. Ligue em "Mensagens da esteira".'
        : !p.tem_grupo ? 'Esta franquia não tem grupo de WhatsApp ligado no CRM: a mensagem não tem para onde ir.'
        : !p.evolution_configurada ? 'A Evolution não está configurada no servidor: a mensagem não vai sair.'
        : 'Ao mover, esta mensagem vai para o grupo da franquia. Pode ajustar o texto só para esta vez.';
      const r = await openModal({
        title: `${atual.franchise_name} → ${rotulo}`,
        confirmLabel: 'Mover',
        fields: [
          { type: 'info', label: aviso, tom: p.envio_ligado && p.tem_grupo ? '' : 'honey' },
          { name: 'texto', label: 'Mensagem para o grupo', type: 'textarea', value: p.texto },
          { name: 'enviar', label: 'Enviar a mensagem no grupo', type: 'checkbox', value: p.envio_ligado && p.tem_grupo }
        ]
      });
      if (!r) return;
      corpo = { ...corpo, enviar: r.enviar, texto: r.texto.trim() !== p.texto.trim() ? r.texto : null };
    }
  }
  const depois = await apiCall(`/onboarding/${id}/stage`, { method: 'POST', body: corpo });
  const msg = avisoDoEnvio(depois.mensagem);
  if (msg) toast(msg);
  await renderOnboarding();
}

async function editarMensagensDaEsteira() {
  const d = await apiCall('/esteira/mensagens');
  if (!d.tabelas_prontas) throw new Error('Falta aplicar a migration 20261203000003_esteira_mensagens.sql no Supabase.');
  const r = await openModal({
    title: 'Mensagens da esteira',
    confirmLabel: 'Salvar',
    fields: [
      { type: 'info', label: 'Quando o card avança (movido por você ou pelo agente), a franquia recebe no grupo a mensagem da nova etapa. {franquia} e {contato} são trocados pelo nome. Voltar o card não manda nada.' },
      ...(d.evolution_configurada ? [] : [{ type: 'info', tom: 'honey', label: 'A Evolution não está configurada no servidor: mesmo ligado, nada sai.' }]),
      { name: 'envio_ligado', label: 'Envio automático ligado', type: 'checkbox', value: d.envio_ligado },
      ...d.mensagens.flatMap((m) => [
        { name: `texto_${m.stage}`, label: `Ao entrar em "${m.label}"`, type: 'textarea', value: m.texto },
        { name: `ativo_${m.stage}`, label: `Mandar a mensagem de "${m.label}"`, type: 'checkbox', value: m.ativo }
      ])
    ]
  });
  if (!r) return false;
  for (const m of d.mensagens) {
    const texto = r[`texto_${m.stage}`];
    const ativo = r[`ativo_${m.stage}`];
    if (texto !== m.texto || ativo !== m.ativo) await apiCall(`/esteira/mensagens/${m.stage}`, { method: 'PUT', body: { texto, ativo } });
  }
  if (r.envio_ligado !== d.envio_ligado) await apiCall('/esteira/envio', { method: 'PUT', body: { ligado: r.envio_ligado } });
  toast(r.envio_ligado ? 'Mensagens salvas. Envio automático ligado.' : 'Mensagens salvas. Envio automático desligado.');
  return true;
}
$('#onb-mensagens').addEventListener('click', () => editarMensagensDaEsteira().then((ok) => ok && renderOnboarding()).catch((err) => toast(err.message)));

/* ------------------------------ conexão WhatsApp ----------------------------- */

const whats = { timer: null, status: null, grupos: [], selecao: new Map(), busca: '', soNovos: true, tentativas: 0 };

const formatarNumero = (n) => {
  const d = String(n ?? '');
  if (d.length === 13) return `+${d.slice(0, 2)} ${d.slice(2, 4)} ${d.slice(4, 9)}-${d.slice(9)}`;
  if (d.length === 12) return `+${d.slice(0, 2)} ${d.slice(2, 4)} ${d.slice(4, 8)}-${d.slice(8)}`;
  return d ? `+${d}` : '';
};

function diasDesde(iso) {
  if (!iso) return '';
  const dias = Math.floor((Date.now() - new Date(iso).getTime()) / 8.64e7);
  if (dias < 1) return 'criado hoje';
  if (dias < 60) return `criado há ${dias}d`;
  return `criado em ${new Date(iso).toLocaleDateString('pt-BR', { month: 'short', year: 'numeric' })}`;
}

async function atualizarBotaoWhats() {
  try {
    const st = await apiCall('/whatsapp/status');
    const botao = $('#open-whats');
    const ligado = st.fase === 'conectado';
    botao.classList.toggle('is-on', ligado);
    botao.lastChild.textContent = ligado ? 'WhatsApp conectado' : 'Importar do WhatsApp';
  } catch { /* a esteira funciona sem o WhatsApp */ }
}

function pararPolling() {
  clearTimeout(whats.timer);
  whats.timer = null;
}

async function ciclo() {
  pararPolling();
  if (!$('#modal-whats').open) return;
  try {
    const st = await apiCall('/whatsapp/status');
    const mudou = st.fase !== whats.status?.fase || st.qr_svg !== whats.status?.qr_svg || st.grupos !== whats.status?.grupos;
    whats.status = st;
    if (st.fase === 'conectado' && (mudou || !whats.grupos.length) && st.grupos > 0) {
      whats.grupos = await apiCall('/whatsapp/grupos');
    }
    if (mudou || st.fase !== 'conectado') desenharWhats();
    // Enquanto espera o celular, ou enquanto os grupos ainda carregam, consulta de novo.
    const esperando = ['conectando', 'aguardando_qr'].includes(st.fase) || (st.fase === 'conectado' && st.grupos === 0 && whats.tentativas++ < 15);
    if (esperando) whats.timer = setTimeout(ciclo, 2000);
  } catch (err) {
    $('#whats-corpo').innerHTML = `<div class="whats__erro">${esc(err.message)}</div>`;
  }
}

function desenharWhats() {
  const st = whats.status;
  const corpo = $('#whats-corpo');
  if (!st) { corpo.innerHTML = '<p>Carregando…</p>'; return; }

  if (st.fase === 'indisponivel') {
    corpo.innerHTML = `
      <p>A conexão com o WhatsApp ainda não está instalada neste computador. Na pasta do CRM, rode:</p>
      <pre class="sb-msg__note">npm install</pre>
      <p>Depois reinicie o CRM e abra esta janela de novo.</p>`;
    return;
  }

  const evo = st.provedor === 'evolution';

  if (evo && (st.fase === 'desligado' || st.fase === 'erro')) {
    corpo.innerHTML = `
      ${st.erro ? `<div class="whats__erro">${esc(st.erro)}</div>` : ''}
      <p>O CRM lê o WhatsApp do Guilherme pela <b>Evolution</b>, na instância <b>${esc(st.instancia)}</b>, a mesma que o agente usa.
        Ele lê só os <b>nomes dos grupos</b>, a data de criação e quantas pessoas participam. Nenhuma mensagem é lida.</p>
      <p>Não precisa de QR code: o número já está conectado na Evolution.</p>
      <div><button class="sb-btn sb-btn--primary" type="button" data-whats="conectar">${st.erro ? 'Tentar de novo' : 'Ler grupos do WhatsApp'}</button></div>`;
    return;
  }

  if (evo && st.fase === 'conectando') {
    corpo.innerHTML = '<p>Lendo os grupos na Evolution… Com muitos grupos isso leva alguns segundos.</p>';
    return;
  }

  if (st.fase === 'desligado' || st.fase === 'erro') {
    corpo.innerHTML = `
      ${st.erro ? `<div class="whats__erro">${esc(st.erro)}</div>` : ''}
      <p>O CRM se conecta ao WhatsApp do Guilherme como um <b>aparelho conectado</b>, igual ao WhatsApp Web.
        Ele lê só os <b>nomes dos grupos</b>, a data de criação e quantas pessoas participam. Nenhuma mensagem é lida.</p>
      <p>Com a conexão ativa, cada grupo novo em que o Guilherme entrar vira uma franquia na coluna Nova franquia.
        ${st.filtro ? `Só entram grupos cujo nome combina com <b>${esc(st.filtro)}</b>.` : ''}</p>
      <div class="whats__aviso">A API oficial do WhatsApp não permite ler grupos. Esta conexão funciona como o WhatsApp Web,
        mas não é oficial, então existe risco de o WhatsApp restringir o número. Muitas operações aceitam esse risco num número dedicado ao atendimento.</div>
      <div><button class="sb-btn sb-btn--primary" type="button" data-whats="conectar">Gerar QR code</button></div>`;
    return;
  }

  if (st.fase === 'conectando') {
    corpo.innerHTML = '<p>Preparando o QR code…</p>';
    return;
  }

  if (st.fase === 'aguardando_qr') {
    corpo.innerHTML = `
      <div class="whats__pair">
        <div class="whats__qr" role="img" aria-label="QR code para conectar o WhatsApp">${st.qr_svg ?? ''}</div>
        <div style="display:grid;gap:var(--space-3)">
          <ol class="whats__passos">
            <li>Abra o <b>WhatsApp</b> no celular do Guilherme.</li>
            <li>No Android, toque nos <b>três pontos</b>. No iPhone, vá em <b>Configurações</b>.</li>
            <li>Toque em <b>Aparelhos conectados</b> e depois em <b>Conectar um aparelho</b>.</li>
            <li>Aponte a câmera para este código.</li>
          </ol>
          <p>O código se renova sozinho a cada poucos segundos. Deixe esta janela aberta até conectar.</p>
          ${st.simulado ? '<div><button class="sb-btn sb-btn--sm" type="button" data-whats="simular">Simular leitura do celular</button></div>' : ''}
        </div>
      </div>`;
    return;
  }

  // Conectado: escolher os grupos que são franquias.
  const termo = whats.busca.toLowerCase();
  const visiveis = whats.grupos.filter((g) =>
    (!whats.soNovos || !g.na_esteira) &&
    (!termo || `${g.nome} ${g.franquia}`.toLowerCase().includes(termo)));
  const marcaveis = visiveis.filter((g) => !g.na_esteira);
  const todosMarcados = marcaveis.length > 0 && marcaveis.every((g) => whats.selecao.has(g.id));
  const opcoesEtapa = (sel) => onb.stages.map((e) =>
    `<option value="${e.key}"${e.key === sel ? ' selected' : ''}>${esc(e.label)}</option>`).join('');

  corpo.innerHTML = `
    <div class="whats__conectado">
      ${evo
        ? `<span>Evolution · instância <b>${esc(st.instancia)}</b>${st.numero ? ` · <b>${esc(formatarNumero(st.numero))}</b>` : ''} · ${st.grupos} grupos
            ${st.ultima_leitura ? `<small>lidos às ${esc(new Date(st.ultima_leitura).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' }))}${st.intervalo_min > 0 ? `, grupos novos conferidos a cada ${st.intervalo_min} min` : ''}</small>` : ''}</span>
           <button class="sb-btn sb-btn--sm" type="button" data-whats="reler">Ler de novo</button>`
        : `<span>Conectado ao número <b>${esc(formatarNumero(st.numero))}</b> · ${st.grupos} grupos encontrados</span>
           <button class="sb-btn sb-btn--sm sb-btn--danger" type="button" data-whats="desconectar">Desconectar</button>`}
    </div>
    <p>Marque os grupos que são franquias e escolha em que etapa cada uma está hoje. O nome da franquia sai do nome do grupo.</p>
    <div class="sb-toolbar">
      <input type="search" class="sb-field sb-field--grow" id="whats-busca" placeholder="Buscar grupo…" value="${esc(whats.busca)}" aria-label="Buscar grupo" />
      <label class="whats__check"><input type="checkbox" id="whats-sonovos" ${whats.soNovos ? 'checked' : ''} />Só os que não estão na esteira</label>
      ${marcaveis.length ? `<button class="sb-btn sb-btn--sm" type="button" data-whats="marcar-todos">
        ${todosMarcados ? 'Desmarcar' : 'Marcar'} ${marcaveis.length === 1 ? 'o grupo da lista' : `os ${marcaveis.length} da lista`}</button>` : ''}
    </div>
    <div class="whats__lista" role="list">
      ${visiveis.length ? visiveis.map((g) => {
        const marcado = whats.selecao.has(g.id);
        return `
        <div class="whats__row ${marcado ? 'is-on' : ''} ${g.na_esteira ? 'is-off' : ''}" role="listitem">
          <input type="checkbox" data-grupo="${esc(g.id)}" ${marcado ? 'checked' : ''} ${g.na_esteira ? 'disabled' : ''}
            aria-label="Importar ${esc(g.nome)}" />
          <div class="whats__nome">${esc(g.nome)}
            <small>${g.na_esteira ? 'já está na esteira' : `vira “${esc(g.franquia)}”`} · ${esc(diasDesde(g.criado_em))} · ${g.participantes} pessoas${g.eu_admin ? ' · você é admin' : ''}</small>
          </div>
          <select class="sb-field" data-etapa="${esc(g.id)}" ${g.na_esteira ? 'disabled' : ''} aria-label="Etapa de ${esc(g.nome)}">
            ${opcoesEtapa(whats.selecao.get(g.id) ?? 'nova')}
          </select>
        </div>`;
      }).join('') : '<p>Nenhum grupo com esse filtro.</p>'}
    </div>
    <div class="whats__foot">
      <span><b>${whats.selecao.size}</b> ${whats.selecao.size === 1 ? 'grupo selecionado' : 'grupos selecionados'}</span>
      <button class="sb-btn sb-btn--primary" type="button" data-whats="importar" ${whats.selecao.size ? '' : 'disabled'}>Importar para a esteira</button>
    </div>`;
}

async function abrirWhats() {
  whats.status = null;
  whats.grupos = [];
  whats.selecao.clear();
  whats.tentativas = 0;
  desenharWhats();
  $('#modal-whats').showModal();
  await carregarEtapas();
  ciclo();
}

$('#open-whats').addEventListener('click', abrirWhats);

// Confere no formulário de onboarding se alguma franquia já criou o acesso do CTN.
$('#conferir-formulario').addEventListener('click', async (e) => {
  const botao = e.currentTarget;
  const texto = botao.lastChild.textContent;
  botao.disabled = true;
  botao.lastChild.textContent = 'Conferindo…';
  try {
    const r = await apiCall('/onboarding/formulario/conferir', { method: 'POST' });
    if (r.marcadas.length) toast(`CTN feito pela franquia: ${r.marcadas.join(', ')}.`);
    else if (r.conferidas) toast(`Formulário conferido: nenhuma franquia nova com o CTN feito (${r.conferidas} ${r.conferidas === 1 ? 'conferida' : 'conferidas'}).`);
    else toast('Nenhuma franquia em andamento com o CTN pendente.');
    if (r.sem_unidade.length) console.info('Sem unidade no formulário:', r.sem_unidade.join(', '));
    await renderOnboarding();
  } catch (err) {
    toast(`Não consegui conferir o formulário: ${err.message}`);
  } finally {
    botao.disabled = false;
    botao.lastChild.textContent = texto;
  }
});
$('#whats-fechar').addEventListener('click', () => $('#modal-whats').close());
$('#modal-whats').addEventListener('close', () => { pararPolling(); atualizarBotaoWhats(); });

$('#whats-corpo').addEventListener('click', async (e) => {
  const acao = e.target.closest('[data-whats]')?.dataset.whats;
  if (!acao) return;
  try {
    if (acao === 'conectar') {
      whats.status = { ...whats.status, fase: 'conectando', erro: null };
      desenharWhats();
      whats.status = await apiCall('/whatsapp/conectar', { method: 'POST' });
      desenharWhats();
      ciclo();
    } else if (acao === 'marcar-todos') {
      // Vale para o que a busca está mostrando, ex.: buscar "CDT" e marcar todas as unidades.
      const termo = whats.busca.toLowerCase();
      const marcaveis = whats.grupos.filter((g) => !g.na_esteira && (!termo || `${g.nome} ${g.franquia}`.toLowerCase().includes(termo)));
      const todos = marcaveis.every((g) => whats.selecao.has(g.id));
      for (const g of marcaveis) todos ? whats.selecao.delete(g.id) : whats.selecao.set(g.id, whats.selecao.get(g.id) ?? 'nova');
      desenharWhats();
    } else if (acao === 'reler') {
      // Na Evolution, "conectar" de novo só relê a instância; nada é desconectado.
      whats.status = { ...whats.status, fase: 'conectando' };
      desenharWhats();
      whats.status = await apiCall('/whatsapp/conectar', { method: 'POST' });
      whats.grupos = whats.status.fase === 'conectado' ? await apiCall('/whatsapp/grupos') : [];
      desenharWhats();
    } else if (acao === 'simular') {
      await apiCall('/whatsapp/simular-leitura', { method: 'POST' });
      ciclo();
    } else if (acao === 'desconectar') {
      whats.status = await apiCall('/whatsapp/desconectar', { method: 'POST' });
      whats.grupos = [];
      whats.selecao.clear();
      desenharWhats();
      toast('WhatsApp desconectado. O CRM saiu da lista de aparelhos do celular.');
    } else if (acao === 'importar') {
      const grupos = [...whats.selecao].map(([id, stage]) => ({ id, stage }));
      const r = await apiCall('/whatsapp/importar', { method: 'POST', body: { grupos } });
      const partes = [`${r.criadas.length} ${r.criadas.length === 1 ? 'franquia importada' : 'franquias importadas'}`];
      if (r.ja_existiam.length) partes.push(`${r.ja_existiam.length} já estavam na esteira`);
      if (r.erros.length) partes.push(`${r.erros.length} com erro`);
      toast(`${partes.join(', ')}.`);
      whats.selecao.clear();
      whats.grupos = await apiCall('/whatsapp/grupos');
      desenharWhats();
      await renderOnboarding();
    }
  } catch (err) { toast(err.message); }
});

$('#whats-corpo').addEventListener('change', (e) => {
  const caixa = e.target.closest('input[data-grupo]');
  const etapa = e.target.closest('select[data-etapa]');
  if (caixa) {
    if (caixa.checked) whats.selecao.set(caixa.dataset.grupo, $(`select[data-etapa="${CSS.escape(caixa.dataset.grupo)}"]`)?.value ?? 'nova');
    else whats.selecao.delete(caixa.dataset.grupo);
    desenharWhats();
  } else if (etapa) {
    // Escolher a etapa já marca o grupo para importar.
    whats.selecao.set(etapa.dataset.etapa, etapa.value);
    desenharWhats();
  } else if (e.target.id === 'whats-sonovos') {
    whats.soNovos = e.target.checked;
    desenharWhats();
  }
});

$('#whats-corpo').addEventListener('input', debounce((e) => {
  if (e.target.id !== 'whats-busca') return;
  whats.busca = e.target.value.trim();
  desenharWhats();
  const campo = $('#whats-busca');
  campo.focus();
  campo.setSelectionRange(campo.value.length, campo.value.length);
}, 200));

/* -------------------------------- franquias -------------------------------- */
// Carteira: uma linha por franquia com acessos, agentes, campanha e atendimento.
// Clicar abre a ficha ao lado (ou acima, no celular).

const fq = { dados: null, filtro: 'todas', busca: '', sel: null };

const ACESSO_TEXTO = { feito: 'feito', provavel: 'provável', pendente: 'pendente', nao_se_aplica: 'não se aplica' };
const FONTE_TEXTO = { cs: 'marcado no CRM', esteira: 'tarefa da esteira', formulario: 'formulário de onboarding', n8n: 'deduzido: agente de cobrança ligado' };
const FASE = {
  operacao: { texto: 'Em operação', tom: 'accent' },
  implantacao: { texto: 'Em implantação', tom: 'honey' },
  pausado: { texto: 'Pausada', tom: 'plain' }
};
const dma = (iso) => (iso ? `${iso.slice(8, 10)}/${iso.slice(5, 7)}/${iso.slice(2, 4)}` : '');
const quandoLido = (iso) => (iso ? new Date(iso).toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }) : 'nunca');
const contar = (f, status) => f.acessos.filter((a) => a.status === status).length;
const campanhasAgora = (f) => f.campanhas?.atuais ?? [];
const campanhaAtual = (f) => campanhasAgora(f)[0];
const pendentesAbertas = (f) => f.atendimento?.pendentes.length ?? 0;
const classeAcesso = (a) => (a.status === 'nao_se_aplica' ? '' : a.bloqueado ? 'bloqueado' : a.status);

const FQ_FILTROS = [
  ['todas', 'Todas', () => true],
  ['implantacao', 'Em implantação', (f) => f.fase === 'implantacao'],
  ['pendentes', 'Com acesso pendente', (f) => contar(f, 'pendente') > 0],
  ['atendimento', 'Com mensagem esperando', (f) => pendentesAbertas(f) > 0],
  ['campanha', 'Com campanha agora', (f) => Boolean(campanhaAtual(f))],
  ['sem_campanha', 'Sem próxima campanha', (f) => f.fase === 'operacao' && !(f.campanhas?.futuras ?? []).length]
];

async function renderFranquias() {
  fq.dados = await apiCall('/franquias');
  const d = fq.dados;
  const lista = d.franquias;
  const esperando = lista.reduce((n, f) => n + pendentesAbertas(f), 0);
  const maisAntiga = Math.max(0, ...lista.map((f) => f.atendimento?.maior_espera_horas ?? 0));
  $('#fq-kpis').innerHTML = [
    statCard({ label: 'Franquias na carteira', value: num(lista.length) }),
    statCard({ label: 'Em operação', value: num(lista.filter((f) => f.fase === 'operacao').length), tom: 'accent' }),
    statCard({ label: 'Com acesso pendente', value: num(lista.filter((f) => contar(f, 'pendente') > 0).length), tom: 'attention' }),
    statCard({ label: 'Com campanha agora', value: num(lista.filter((f) => campanhaAtual(f)).length) }),
    statCard({
      label: 'Mensagens esperando resposta', value: num(esperando),
      tom: maisAntiga >= 24 ? 'danger' : esperando ? 'attention' : '',
      delta: esperando ? { texto: `mais antiga: ${num(maisAntiga)}h`, tom: maisAntiga >= 24 ? 'is-down' : '' } : null
    })
  ].join('');
  const fontes = [];
  fontes.push(`Formulário lido em ${quandoLido(d.fontes.formulario.lido_em)}`);
  fontes.push(d.fontes.n8n.configurado ? `n8n lido em ${quandoLido(d.fontes.n8n.lido_em)}` : 'n8n não configurado no servidor (N8N_BASE_URL e N8N_API_KEY)');
  fontes.push(`atendimento dos últimos ${d.dias_atendimento} dias`);
  $('#fq-fontes').textContent = `${fontes.join(' · ')}.`;

  const avisos = [];
  if (!d.tabelas_prontas) avisos.push('Falta aplicar a migration 20261203000001_ficha_franquia.sql no Supabase: sem ela não dá para marcar acessos.');
  const fora = d.fora_da_esteira;
  $('#fq-notice').hidden = !avisos.length && !fora.length;
  $('#fq-notice').innerHTML = avisos.map((a) => `<div class="sb-notice" role="status">${esc(a)}</div>`).join('') +
    (fora.length ? `<details class="sb-notice"><summary>${fora.length} unidade(s) do n8n ou do formulário ainda não estão na esteira do CRM</summary><p>${esc(fora.join(', '))}.</p><p>Cadastre em Onboarding (Nova franquia ou Importar do WhatsApp) para elas aparecerem aqui.</p></details>` : '');

  $('#fq-filtros').innerHTML = FQ_FILTROS.map(([id, texto, fn]) =>
    `<button type="button" class="fq-filtro" data-fq-filtro="${id}" aria-pressed="${fq.filtro === id}">${esc(texto)}<span class="n">${lista.filter(fn).length}</span></button>`).join('');
  desenharCarteira();
  const daUrl = Number((location.hash.match(/^#franquia-(\d+)$/) ?? [])[1]);
  const alvo = lista.find((f) => f.id === (fq.sel ?? daUrl)) ?? lista.find((f) => pendentesAbertas(f)) ?? lista[0];
  if (alvo) abrirFicha(alvo.id, { rolar: false });
  else $('#fq-ficha').innerHTML = '<p class="fq-vazio">Nenhuma franquia na esteira ainda.</p>';
}

function desenharCarteira() {
  const d = fq.dados;
  const fn = FQ_FILTROS.find((f) => f[0] === fq.filtro)[2];
  const termo = fq.busca.toLowerCase();
  const vis = d.franquias.filter((f) => fn(f) && (!termo || f.nome.toLowerCase().includes(termo) || (f.sigla ?? '').toLowerCase().includes(termo)));
  const cab = `<thead>
    <tr><th></th><th class="g" colspan="${d.acessos.length}">Acessos</th><th class="g sep" colspan="${d.agentes.length}">Agentes no n8n</th><th class="g sep">Campanha</th><th class="g sep hidem">Grupo · ${d.dias_atendimento} dias</th></tr>
    <tr><th>Franquia</th>${d.acessos.map((a) => `<th class="k" title="${esc(a.label)}">${esc(a.curto)}</th>`).join('')}
      ${d.agentes.map((a, i) => `<th class="k${i ? '' : ' sep'}" title="${esc(a.label)}">${esc(a.label.slice(0, 3))}</th>`).join('')}
      <th class="sep">agora</th><th class="sep hidem">msgs · IA · esperando</th></tr></thead>`;
  const linhas = vis.map((f) => {
    const atual = campanhaAtual(f);
    const at = f.atendimento;
    const pend = pendentesAbertas(f);
    return `<tr data-fq="${f.id}" aria-selected="${fq.sel === f.id}">
      <td class="u">${esc(f.nome)}${f.sigla ? `<span class="fq-sigla">${esc(f.sigla)}</span>` : ''}</td>
      ${f.acessos.map((a, i) => `<td class="k"><i class="fq-c fq-c--${classeAcesso(a)}" title="${esc(d.acessos[i].label)}: ${esc(ACESSO_TEXTO[a.status])}"></i></td>`).join('')}
      ${d.agentes.map((a, i) => `<td class="k${i ? '' : ' sep'}"><i class="fq-c ${f.agentes?.[a.key] ? 'fq-c--feito' : ''}" title="${esc(a.label)}: ${f.agentes ? (f.agentes[a.key] ? 'ligado' : 'desligado') : 'sem fluxo no n8n'}"></i></td>`).join('')}
      <td class="sep">${atual ? `<span class="fq-camp" title="${esc(campanhasAgora(f).map((c) => c.nome).join(', '))}${f.campanhas.fonte_atual === 'n8n' ? ' (pelo n8n)' : ''}">${esc(atual.nome)}${campanhasAgora(f).length > 1 ? ` +${campanhasAgora(f).length - 1}` : ''}</span>` : '<span class="fq-camp fq-camp--off">nenhuma</span>'}</td>
      <td class="sep hidem"><span class="fq-num">${at?.total ? `${at.total} · ${Math.round(at.ia / at.total * 100)}%` : f.tem_grupo ? 'sem mensagens' : 'sem grupo'}</span>${pend ? ` <span class="fq-num ${at.maior_espera_horas >= 24 ? 'fq-num--alerta' : ''}">· ${pend} (${num(at.maior_espera_horas)}h)</span>` : ''}</td>
    </tr>`;
  }).join('') || `<tr><td colspan="${d.acessos.length + d.agentes.length + 3}" class="fq-vazio">Nenhuma franquia com esse filtro.</td></tr>`;
  $('#fq-tabela').innerHTML = `${cab}<tbody>${linhas}</tbody>`;
}

const DIA_SEMANA = ['dom', 'seg', 'ter', 'qua', 'qui', 'sex', 'sáb'];

function abrirFicha(id, { rolar = true } = {}) {
  const d = fq.dados;
  const f = d.franquias.find((x) => x.id === id);
  if (!f) return;
  fq.sel = id;
  try { history.replaceState(null, '', `#franquia-${id}`); } catch { /* sem history */ }
  $$('#fq-tabela tbody tr').forEach((tr) => tr.setAttribute('aria-selected', String(Number(tr.dataset.fq) === id)));
  const fase = FASE[f.fase] ?? FASE.pausado;
  const feitos = contar(f, 'feito');
  const provaveis = contar(f, 'provavel');

  const acessos = f.acessos.map((a, i) => {
    const def = d.acessos[i];
    const lado = a.status === 'feito' ? dma(a.data) || 'feito'
      : a.parcial ? `só 1 número${a.data ? ` · ${dma(a.data)}` : ''}`
      : a.bloqueado ? 'travado' : ACESSO_TEXTO[a.status];
    const fonte = a.fonte ? `${FONTE_TEXTO[a.fonte]}${a.fonte === 'cs' && a.por ? ` por ${a.por}` : ''}${a.nota ? ` · ${a.nota}` : ''}` : 'nenhuma fonte confirmou ainda';
    return `<button type="button" class="linha" data-fq-acesso="${def.key}" title="Clique para marcar à mão">
      <i class="fq-c fq-c--${classeAcesso(a)}"></i>
      <span>${esc(def.label)}<span class="fonte">${esc(fonte)}</span></span>
      <span class="d">${esc(lado)}</span></button>`;
  }).join('');

  const agentes = f.agentes
    ? d.agentes.map((a) => `<span class="fq-agente ${f.agentes[a.key] ? '' : 'fq-agente--off'}">${esc(a.label)}</span>`).join('')
    : '<p class="fq-vazio">Nenhum fluxo desta unidade no n8n de produção.</p>';

  const campanhas = blocoCampanhas(f);

  const at = f.atendimento;
  let atendimento;
  if (!f.tem_grupo) atendimento = '<p class="fq-vazio">Esta franquia não tem grupo de WhatsApp ligado no CRM.</p>';
  else if (!at || (!at.total && !at.pendentes.length)) atendimento = `<p class="fq-vazio">Nenhuma mensagem do grupo registrada nos últimos ${d.dias_atendimento} dias. Os números aparecem aqui quando o agente estiver ligado.</p>`;
  else {
    const dias = [...Array(d.dias_atendimento)].map((_, i) => {
      const dt = new Date(Date.now() - (d.dias_atendimento - 1 - i) * 8.64e7);
      return { chave: dt.toISOString().slice(0, 10), rotulo: DIA_SEMANA[dt.getUTCDay()] };
    });
    const max = Math.max(1, ...dias.map((x) => { const v = at.dias[x.chave]; return v ? v.ia + v.time + v.abertas : 0; }));
    atendimento = `
      <div class="fq-at">
        <div><b>${num(at.total)}</b><span>mensagens</span></div>
        <div><b>${at.total ? Math.round(at.ia / at.total * 100) : 0}%</b><span>respondidas pela IA</span></div>
        <div><b>${at.tempo_mediano_min === null ? '–' : `${num(at.tempo_mediano_min)} min`}</b><span>tempo mediano de resposta</span></div>
      </div>
      <div class="fq-barras">${dias.map((x) => {
        const v = at.dias[x.chave] ?? { ia: 0, time: 0, abertas: 0 };
        return `<div class="fq-barra" title="${x.rotulo}: ${v.ia} IA, ${v.time} time, ${v.abertas} sem resposta">
          <i style="height:${v.ia / max * 100}%;background:var(--accent)"></i>
          <i style="height:${v.time / max * 100}%;background:var(--honey)"></i>
          <i style="height:${v.abertas / max * 100}%;background:var(--danger)"></i></div>`;
      }).join('')}</div>
      <div class="fq-dias">${dias.map((x) => `<span>${x.rotulo}</span>`).join('')}</div>
      <p class="fq-sub"><i class="fq-c" style="background:var(--accent);border-color:var(--accent)"></i> IA &nbsp; <i class="fq-c" style="background:var(--honey);border-color:var(--honey)"></i> Guilherme / time &nbsp; <i class="fq-c" style="background:var(--danger);border-color:var(--danger)"></i> sem resposta · ${num(at.escaladas)} escaladas</p>
      <div class="fq-pend">${at.pendentes.length ? at.pendentes.slice(0, 5).map((p) => `<div><span>${esc(p.texto)}</span><b style="color:${p.horas >= 24 ? 'var(--danger)' : 'var(--honey-text)'}">${num(p.horas)}h sem resposta</b></div>`).join('')
        : '<div><span>Nenhuma mensagem esperando resposta</span><b style="color:var(--accent-text)">em dia</b></div>'}</div>`;
  }

  $('#fq-ficha').innerHTML = `
    <div class="fq-cab"><h3>${esc(f.nome)}</h3>${f.sigla ? `<span class="fq-sigla">${esc(f.sigla)}</span>` : ''}<span class="sb-badge sb-badge--${fase.tom}">${esc(fase.texto)}</span></div>
    <p class="fq-sub">${feitos} de ${f.acessos.length} acessos confirmados${provaveis ? `, ${provaveis} prováveis` : ''} · ${f.no_formulario ? 'preencheu o formulário' : 'não aparece no formulário'}${f.whatsapp_link ? ` · <a href="${esc(f.whatsapp_link)}" target="_blank" rel="noopener">abrir grupo</a>` : ''}</p>
    <div class="fq-sec"><h4>Acessos</h4><div class="fq-acessos">${acessos}</div></div>
    <div class="fq-sec"><h4>Agentes</h4><div class="fq-agentes">${agentes}</div></div>
    <div class="fq-sec" id="fq-campanhas"><h4>Campanhas</h4>${campanhas}</div>
    <div class="fq-sec"><h4>Atendimento no grupo</h4>${atendimento}</div>`;
  if (rolar && window.innerWidth < 1180) $('#fq-ficha').scrollIntoView({ behavior: 'smooth', block: 'start' });
}

async function marcarAcessoDaFicha(item) {
  const f = fq.dados.franquias.find((x) => x.id === fq.sel);
  const def = fq.dados.acessos.find((a) => a.key === item);
  const atual = f.acessos.find((a) => a.key === item);
  const r = await openModal({
    title: `${def.label} · ${f.nome}`,
    fields: [
      { name: 'status', label: 'Situação', type: 'select', value: atual.fonte === 'cs' ? atual.status : '', options: [
        { value: '', label: 'Automático (formulário, esteira e n8n)' },
        { value: 'feito', label: 'Feito' },
        { value: 'pendente', label: 'Pendente' },
        { value: 'nao_se_aplica', label: 'Não se aplica' }
      ] },
      { name: 'data', label: 'Quando foi feito', type: 'date', value: atual.status === 'feito' ? atual.data ?? '' : '' },
      { name: 'nota', label: 'Observação', value: atual.fonte === 'cs' ? atual.nota ?? '' : '' }
    ]
  });
  if (!r) return;
  await apiCall(`/franquias/${f.id}/acessos/${item}`, { method: 'PUT', body: r });
  toast(r.status ? 'Acesso marcado.' : 'Acesso volta a seguir as fontes automáticas.');
  await renderFranquias();
}

$('#fq-atualizar').addEventListener('click', async (e) => {
  const btn = e.currentTarget;
  btn.disabled = true;
  try {
    const r = await apiCall('/franquias/atualizar', { method: 'POST' });
    toast(r.n8n?.erro ? `n8n: ${r.n8n.erro}. O formulário está sendo relido (leva alguns minutos).` : 'n8n relido. O formulário está sendo relido (leva alguns minutos).');
    await renderFranquias();
  } catch (err) { toast(err.message); } finally { btn.disabled = false; }
});
$('#fq-busca').addEventListener('input', debounce((e) => { fq.busca = e.target.value.trim(); desenharCarteira(); }, 150));
$('#fq-filtros').addEventListener('click', (e) => {
  const b = e.target.closest('[data-fq-filtro]');
  if (!b) return;
  fq.filtro = b.dataset.fqFiltro;
  $$('#fq-filtros [data-fq-filtro]').forEach((x) => x.setAttribute('aria-pressed', String(x === b)));
  desenharCarteira();
});
$('#fq-tabela').addEventListener('click', (e) => {
  const tr = e.target.closest('tr[data-fq]');
  if (tr) abrirFicha(Number(tr.dataset.fq));
});
$('#fq-ficha').addEventListener('click', async (e) => {
  try {
    const acesso = e.target.closest('[data-fq-acesso]');
    if (acesso) return await marcarAcessoDaFicha(acesso.dataset.fqAcesso);
  } catch (err) { toast(err.message); }
});

/* -------------------------------- campanhas --------------------------------- */
// As campanhas são padrão (catálogo no servidor). Por franquia o CS marca o que
// está rodando, planeja as próximas e anota diferenças de texto ou imagem.
// A ficha da franquia edita; a aba Campanhas mostra o conjunto.

const cp = { filtro: 'todas', busca: '' };
const dataCurta = (iso) => (iso ? `${iso.slice(8, 10)}/${iso.slice(5, 7)}` : '');

function blocoCampanhas(f) {
  const d = fq.dados;
  if (!d.campanhas_prontas) return '<p class="fq-vazio">Falta aplicar a migration 20261203000002_campanhas.sql no Supabase para editar as campanhas.</p>';
  const c = f.campanhas;
  const ligadas = new Set(c.atuais.map((x) => x.key).filter(Boolean));
  const doN8n = c.fonte_atual === 'n8n';
  const foraDoCatalogo = c.atuais.filter((x) => !x.key).map((x) => x.nome);
  const chips = d.catalogo.map((k) => `<button type="button" class="cp-chip${doN8n ? ' cp-chip--n8n' : ''}" data-cp-atual="${k.key}" aria-pressed="${ligadas.has(k.key)}" title="${esc(k.descricao)}">${esc(k.nome)}</button>`).join('');
  const futuras = c.futuras.map((x) => `<li>
      <span>${esc(x.nome)}</span>
      <input type="date" class="sb-field" value="${esc(x.previsto_para ?? '')}" data-cp-futura-data="${x.id}" aria-label="Data prevista de ${esc(x.nome)}" />
      <button type="button" class="sb-btn sb-btn--ghost sb-btn--sm" data-cp-comecar="${x.id}" title="Passa para Rodando agora">Começou</button>
      <button type="button" class="sb-btn sb-btn--ghost sb-btn--sm" data-cp-remover="${x.id}">Remover</button></li>`).join('');
  const quem = c.observacoes_em ? `Atualizado por ${c.observacoes_por} em ${quandoLido(`${String(c.observacoes_em).replace(' ', 'T')}Z`)}` : '';
  const estado = doN8n ? '<small>pelo n8n (fluxo ligado). Clique para confirmar ou mudar.</small>'
    : c.fonte_atual === 'crm' ? '<small>marcado no CRM</small>' : '<small>nada rodando</small>';
  return `
    <div class="fq-camp-bloco"><h5>Rodando agora ${estado}</h5>
      <div class="cp-chips">${chips}</div>
      ${foraDoCatalogo.length ? `<p class="fq-sub">Também ligado no n8n, fora do catálogo: ${esc(foraDoCatalogo.join(', '))}.</p>` : ''}</div>
    <div class="fq-camp-bloco"><h5>Próximas campanhas</h5>
      ${futuras ? `<ul class="cp-futuras">${futuras}</ul>` : '<p class="fq-vazio">Nenhuma planejada.</p>'}
      <div class="cp-nova">
        <select class="sb-field" id="cp-nova-campanha" aria-label="Próxima campanha"><option value="">Escolha a campanha…</option>${d.catalogo.map((k) => `<option value="${k.key}">${esc(k.nome)}</option>`).join('')}</select>
        <input type="date" class="sb-field" id="cp-nova-data" aria-label="Data prevista" />
        <button type="button" class="sb-btn sb-btn--sm" data-cp-adicionar="1">Adicionar</button>
      </div></div>
    <div class="fq-camp-bloco cp-obs"><h5>Observações <small>texto ou imagem diferente do padrão nesta franquia</small></h5>
      <textarea class="sb-field" id="cp-obs" placeholder="Ex.: a imagem usa o logo da unidade; o texto não cita o sorteio.">${esc(c.observacoes)}</textarea>
      <div class="rodape"><span>${esc(quem)}</span><button type="button" class="sb-btn sb-btn--sm" data-cp-obs="1">Salvar observações</button></div></div>`;
}

// Edição na ficha da franquia.
async function acaoCampanha(alvo) {
  const f = fq.dados.franquias.find((x) => x.id === fq.sel);
  const base = `/franquias/${f.id}/campanhas`;
  const atuais = f.campanhas.atuais.map((x) => x.key).filter(Boolean);
  if (alvo.dataset.cpAtual) {
    const k = alvo.dataset.cpAtual;
    // Vindo do n8n, o clique confirma o que está ligado e já aplica a mudança.
    const novas = atuais.includes(k) ? atuais.filter((x) => x !== k) : [...atuais, k];
    await apiCall(`${base}/atuais`, { method: 'PUT', body: { campanhas: novas } });
    toast(novas.length ? `Rodando agora: ${novas.length} campanha(s).` : 'Nenhuma campanha rodando.');
  } else if (alvo.dataset.cpAdicionar) {
    const campanha = $('#cp-nova-campanha').value;
    if (!campanha) { toast('Escolha a campanha.'); return; }
    await apiCall(`${base}/futuras`, { method: 'POST', body: { campanha, previsto_para: $('#cp-nova-data').value || null } });
    toast('Próxima campanha adicionada.');
  } else if (alvo.dataset.cpComecar) {
    await apiCall(`${base}/futuras/${alvo.dataset.cpComecar}/comecar`, { method: 'POST', body: { manter: atuais } });
    toast('Campanha passou para Rodando agora.');
  } else if (alvo.dataset.cpRemover) {
    await apiCall(`${base}/futuras/${alvo.dataset.cpRemover}`, { method: 'DELETE' });
    toast('Próxima campanha removida.');
  } else if (alvo.dataset.cpObs) {
    await apiCall(`${base}/observacoes`, { method: 'PUT', body: { texto: $('#cp-obs').value } });
    toast('Observações salvas.');
  } else return;
  await renderFranquias();
}

document.addEventListener('click', (e) => {
  const alvo = e.target.closest('#fq-campanhas [data-cp-atual], #fq-campanhas [data-cp-adicionar], #fq-campanhas [data-cp-comecar], #fq-campanhas [data-cp-remover], #fq-campanhas [data-cp-obs]');
  if (alvo) acaoCampanha(alvo).catch((err) => toast(err.message));
});
document.addEventListener('change', (e) => {
  const data = e.target.closest('#fq-campanhas [data-cp-futura-data]');
  if (!data) return;
  apiCall(`/franquias/${fq.sel}/campanhas/futuras/${data.dataset.cpFuturaData}`, { method: 'PATCH', body: { previsto_para: data.value || null } })
    .then(() => { toast('Data prevista salva.'); return renderFranquias(); })
    .catch((err) => toast(err.message));
});

// Aba Campanhas: o que roda e o que vem, no conjunto das franquias.
const CP_FILTROS = [
  ['todas', 'Todas', () => true],
  ['sem_atual', 'Nada rodando', (f) => !f.campanhas.atuais.length],
  ['sem_proxima', 'Sem próxima', (f) => !f.campanhas.futuras.length],
  ['com_obs', 'Com observação', (f) => Boolean(f.campanhas.observacoes)]
];

async function renderCampanhas() {
  const d = fq.dados = await apiCall('/franquias');
  const lista = d.franquias;
  $('#cp-notice').hidden = d.campanhas_prontas;
  $('#cp-notice').innerHTML = d.campanhas_prontas ? '' : '<div class="sb-notice" role="status">Falta aplicar a migration 20261203000002_campanhas.sql no Supabase. Até lá, "rodando agora" vem só do n8n e não dá para planejar.</div>';
  const emOperacao = lista.filter((f) => f.fase === 'operacao');
  $('#cp-kpis').innerHTML = [
    statCard({ label: 'Com campanha rodando', value: `${num(lista.filter((f) => f.campanhas.atuais.length).length)} de ${num(lista.length)}`, tom: 'accent' }),
    statCard({ label: 'Em operação sem campanha', value: num(emOperacao.filter((f) => !f.campanhas.atuais.length).length), tom: 'attention' }),
    statCard({ label: 'Com próxima planejada', value: num(lista.filter((f) => f.campanhas.futuras.length).length) }),
    statCard({ label: 'Com observação', value: num(lista.filter((f) => f.campanhas.observacoes).length) })
  ].join('');

  const nomes = (l) => l.map((f) => f.nome).join(', ');
  $('#cp-catalogo').innerHTML = d.catalogo.map((k) => {
    const rodando = lista.filter((f) => f.campanhas.atuais.some((x) => x.key === k.key));
    const proxima = lista.filter((f) => f.campanhas.futuras.some((x) => x.key === k.key));
    return `<article class="cp-card"><h4>${esc(k.nome)}</h4><p>${esc(k.descricao)}</p>
      <div class="uso">Rodando em <b>${rodando.length}</b>${rodando.length ? `: ${esc(nomes(rodando))}` : ''}</div>
      <div class="uso">Próxima em <b>${proxima.length}</b>${proxima.length ? `: ${esc(nomes(proxima))}` : ''}</div></article>`;
  }).join('');

  $('#cp-filtros').innerHTML = CP_FILTROS.map(([id, texto, fn]) =>
    `<button type="button" class="fq-filtro" data-cp-filtro="${id}" aria-pressed="${cp.filtro === id}">${esc(texto)}<span class="n">${lista.filter(fn).length}</span></button>`).join('');
  desenharTabelaCampanhas();
}

function desenharTabelaCampanhas() {
  const d = fq.dados;
  const fn = CP_FILTROS.find((x) => x[0] === cp.filtro)[2];
  const termo = cp.busca.toLowerCase();
  const vis = d.franquias.filter((f) => fn(f) && (!termo || f.nome.toLowerCase().includes(termo) || (f.sigla ?? '').toLowerCase().includes(termo)));
  const linhas = vis.map((f) => {
    const c = f.campanhas;
    const agora = c.atuais.length
      ? `${esc(c.atuais.map((x) => x.nome).join(', '))}${c.fonte_atual === 'n8n' ? '<span class="cp-n8n-tag">pelo n8n</span>' : ''}`
      : '<span class="meta">nada</span>';
    const prox = c.futuras.length
      ? esc(c.futuras.map((x) => `${x.nome}${x.previsto_para ? ` (${dataCurta(x.previsto_para)})` : ''}`).join(', '))
      : '<span class="meta">nenhuma</span>';
    return `<tr data-cp-franquia="${f.id}"><td><b>${esc(f.nome)}</b>${f.sigla ? `<span class="fq-sigla">${esc(f.sigla)}</span>` : ''}</td><td>${agora}</td><td>${prox}</td><td class="obs">${esc(c.observacoes)}</td></tr>`;
  }).join('');
  $('#cp-tabela').innerHTML = `<thead><tr><th>Franquia</th><th>Rodando agora</th><th>Próximas</th><th>Observações</th></tr></thead><tbody>${
    linhas || '<tr><td colspan="4" class="meta">Nenhuma franquia com esse filtro.</td></tr>'}</tbody>`;
}

$('#cp-filtros').addEventListener('click', (e) => {
  const b = e.target.closest('[data-cp-filtro]');
  if (!b) return;
  cp.filtro = b.dataset.cpFiltro;
  $$('#cp-filtros [data-cp-filtro]').forEach((x) => x.setAttribute('aria-pressed', String(x === b)));
  desenharTabelaCampanhas();
});
$('#cp-busca').addEventListener('input', debounce((e) => { cp.busca = e.target.value.trim(); desenharTabelaCampanhas(); }, 150));
// Clicar numa franquia abre a ficha dela, já na parte de campanhas.
$('#cp-tabela').addEventListener('click', (e) => {
  const tr = e.target.closest('tr[data-cp-franquia]');
  if (!tr) return;
  fq.sel = Number(tr.dataset.cpFranquia);
  switchView('franquias');
  setTimeout(() => $('#fq-campanhas')?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 500);
});

/* ---------------------------------- setup --------------------------------- */

const SECOES = {
  triagem: { titulo: 'Triagem', tag: 'Fila do agente' },
  onboarding: { titulo: 'Onboarding', tag: 'Esteira de implantação' },
  franquias: { titulo: 'Franquias', tag: 'Carteira e ficha' },
  campanhas: { titulo: 'Campanhas', tag: 'Relacionamento' },
  contatos: { titulo: 'Contatos', tag: 'Base de clientes' },
  painel: { titulo: 'Painel', tag: 'Visão macro' }
};

function switchView(view) {
  state.view = view;
  $('#header-section').textContent = `— ${SECOES[view].titulo}`;
  $('#header-tag').innerHTML = `${ICON.grid}${esc(SECOES[view].tag)}`;
  document.title = `${SECOES[view].titulo} · CRM 7Bee`;
  $$('.sb-nav__link').forEach((t) => {
    if (t.dataset.view === view) t.setAttribute('aria-current', 'page');
    else t.removeAttribute('aria-current');
  });
  $$('.view').forEach((v) => { v.hidden = v.id !== `view-${view}`; });
  refresh();
}

// Tema escuro é o padrão; o claro entra por data-theme no <html>.
function aplicarTema(tema) {
  document.documentElement.dataset.theme = tema;
  $('#theme-label').textContent = tema === 'dark' ? 'Tema claro' : 'Tema escuro';
  try { localStorage.setItem('crm7bee-tema', tema); } catch { /* navegador sem storage */ }
}

try {
  aplicarTema(localStorage.getItem('crm7bee-tema') ?? 'dark');
} catch {
  aplicarTema('dark');
}

$('#theme-toggle').addEventListener('click', () => {
  aplicarTema(document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark');
});

async function refresh() {
  try {
    if (state.view === 'contatos') await renderContacts();
    else if (state.view === 'onboarding') { await renderOnboarding(); atualizarBotaoWhats(); }
    else if (state.view === 'franquias') await renderFranquias();
    else if (state.view === 'campanhas') await renderCampanhas();
    else await Promise.all([renderMessages(), renderKpis()]);
  } catch (err) {
    toast(err.message);
  }
}

$$('.sb-nav__link').forEach((tab) => tab.addEventListener('click', () => switchView(tab.dataset.view)));
$('#refresh').addEventListener('click', () => { refresh(); toast('Dados atualizados.'); });

$('#status-chips').addEventListener('click', (e) => {
  const chip = e.target.closest('.sb-tab');
  if (!chip) return;
  $$('#status-chips .sb-tab').forEach((c) => c.setAttribute('aria-selected', String(c === chip)));
  state.fila = chip.dataset.view;
  renderMessages();
});

$('#msg-search').addEventListener('input', debounce((e) => {
  state.msgFilters.q = e.target.value.trim();
  renderMessages();
}));
for (const [sel, key] of [['#msg-priority', 'priority'], ['#msg-channel', 'channel'], ['#msg-sort', 'sort']]) {
  $(sel).addEventListener('change', (e) => { state.msgFilters[key] = e.target.value; renderMessages(); });
}

$('#msg-list').addEventListener('click', async (e) => {
  const btn = e.target.closest('button[data-act]');
  if (!btn) return;
  try {
    if (btn.dataset.act === 'feedback') await enviarFeedback(btn.dataset.id, btn.dataset.feedback);
    else await handleMessageAction(btn.dataset.act, btn.dataset.id);
  } catch (err) { toast(err.message); }
});

$('#new-message').addEventListener('click', async () => {
  const form = await openModal({
    title: 'Registrar mensagem recebida',
    confirmLabel: 'Registrar',
    fields: [
      { name: 'sender_name', label: 'Quem enviou', required: true },
      { name: 'sender_handle', label: 'E-mail ou telefone (para ligar ao contato)' },
      { name: 'channel', label: 'Canal', type: 'select', value: 'whatsapp', options: [
        { value: 'whatsapp', label: 'WhatsApp' }, { value: 'email', label: 'E-mail' },
        { value: 'instagram', label: 'Instagram' }, { value: 'site', label: 'Site' },
        { value: 'telefone', label: 'Telefone' }, { value: 'chat', label: 'Chat' },
        { value: 'outro', label: 'Outro' } ] },
      { name: 'subject', label: 'Assunto (opcional)' },
      { name: 'body', label: 'Mensagem', type: 'textarea', required: true }
    ]
  });
  if (!form) return;
  try {
    const created = await apiCall('/messages', { method: 'POST', body: form });
    toast(`Registrada com prioridade ${created.priority} (score ${created.score}).`);
    await Promise.all([renderMessages(), renderKpis()]);
  } catch (err) { toast(err.message); }
});

$('#contact-search').addEventListener('input', debounce((e) => {
  state.contactFilters.q = e.target.value.trim();
  renderContacts();
}));
$('#contact-stage').addEventListener('change', (e) => {
  state.contactFilters.stage = e.target.value;
  renderContacts();
});

$('#new-contact').addEventListener('click', async () => {
  const form = await openModal({ title: 'Novo contato', fields: contactFields() });
  if (!form) return;
  try {
    await apiCall('/contacts', { method: 'POST', body: form });
    toast('Contato criado.');
    renderContacts();
  } catch (err) { toast(err.message); }
});

$('#contact-table').addEventListener('click', async (e) => {
  const btn = e.target.closest('button[data-contact]');
  if (!btn) return;
  try {
    const contact = await apiCall(`/contacts/${btn.dataset.contact}`);
    const form = await openModal({ title: `Editar ${contact.name}`, fields: contactFields(contact) });
    if (!form) return;
    await apiCall(`/contacts/${contact.id}`, { method: 'PATCH', body: form });
    toast('Contato atualizado.');
    renderContacts();
  } catch (err) { toast(err.message); }
});

// Ícones dos botões fixos da barra e dos cabeçalhos.
for (const [sel, icone] of [
  ['#refresh', ICON.undo],
  ['#new-message', ICON.plus],
  ['#new-contact', ICON.plus],
  ['#new-onboarding', ICON.plus],
  ['#open-whats', ICON.chat],
  ['#onb-mensagens', ICON.chat],
  ['#conferir-formulario', ICON.check],
  ['#user-chip', ICON.user],
  ['#period-btn', ICON.calendar]
]) {
  const botao = $(sel);
  if (botao) botao.insertAdjacentHTML('afterbegin', icone);
}
$('#period-btn').insertAdjacentHTML('beforeend', ICON.chevron);
$('#header-tag').insertAdjacentHTML('afterbegin', ICON.grid);

// Relógio ao vivo, como no dashboard: 14:05:43 • quarta-feira, 23 de setembro de 2026.
function tique() {
  const agora = new Date();
  const hora = agora.toLocaleTimeString('pt-BR', { hour12: false });
  const dia = agora.toLocaleDateString('pt-BR', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
  $('#clock').textContent = `${hora} • ${dia}`;
}
tique();
setInterval(tique, 1000);

// Logo da abelha. O GIF animado tem movimento próprio, então o voo em CSS
// desliga. A arte parada (webp ou png) continua voando pelo CSS.
apiCall('/marca').then(({ abelha, animada }) => {
  if (!abelha) return;
  const img = new Image();
  img.alt = '';
  img.decoding = 'async';
  img.onload = () => {
    const bee = $('#bee');
    bee.textContent = '';
    bee.classList.add('has-img');
    bee.classList.toggle('is-gif', Boolean(animada));
    bee.append(img);
  };
  img.src = abelha;
}).catch(() => { /* sem arquivo, fica o emoji animado */ });

// Seletor de período.
function desenharMenuDoPeriodo() {
  const agora = new Date();
  const opcoes = Object.entries(PERIODOS).map(([chave, p]) => {
    const faixa = p.faixa(agora);
    const dica = faixa ? (ddmm(faixa[0]) === ddmm(faixa[1]) ? ddmm(faixa[0]) : `${ddmm(faixa[0])}–${ddmm(faixa[1])}`) : 'sem filtro';
    return `<button type="button" class="sb-period__opt" role="menuitemradio" data-periodo="${chave}"
      aria-checked="${periodo.chave === chave}">${esc(p.rotulo)}<small>${esc(dica)}</small></button>`;
  }).join('');
  const dataLocal = (d) => (d ? `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}` : '');
  const hoje = dataLocal(agora);
  $('#period-menu').innerHTML = `${opcoes}
    <div class="sb-period__custom">
      <div class="sb-period__row">
        <label>De<input type="date" id="period-de" max="${hoje}" value="${dataLocal(periodo.inicio)}" /></label>
        <label>Até<input type="date" id="period-ate" max="${hoje}" value="${dataLocal(periodo.fim)}" /></label>
      </div>
      <button type="button" class="sb-btn sb-btn--sm sb-btn--primary" id="period-aplicar">Aplicar datas</button>
    </div>`;
}

function atualizarBotaoDoPeriodo() {
  const { rotulo, faixa } = rotuloDoPeriodo();
  $('#period-label').textContent = faixa ? `${rotulo} ·` : rotulo;
  $('#period-range').textContent = faixa;
  $('#period-btn').classList.toggle('is-active', periodo.chave !== 'tudo');
}

function guardarPeriodo() {
  try {
    localStorage.setItem('crm7bee-periodo', JSON.stringify({
      chave: periodo.chave,
      inicio: periodo.inicio?.toISOString() ?? null,
      fim: periodo.fim?.toISOString() ?? null
    }));
  } catch { /* navegador sem storage */ }
}

function escolherPeriodo(chave, inicio = null, fim = null) {
  periodo.chave = chave;
  periodo.inicio = inicio;
  periodo.fim = fim;
  guardarPeriodo();
  atualizarBotaoDoPeriodo();
  fecharMenuDoPeriodo();
  refresh();
}

function abrirMenuDoPeriodo() {
  desenharMenuDoPeriodo();
  $('#period-menu').hidden = false;
  $('#period-btn').setAttribute('aria-expanded', 'true');
  ($('#period-menu [aria-checked="true"]') ?? $('#period-menu .sb-period__opt'))?.focus();
}

function fecharMenuDoPeriodo({ devolverFoco = false } = {}) {
  if ($('#period-menu').hidden) return;
  $('#period-menu').hidden = true;
  $('#period-btn').setAttribute('aria-expanded', 'false');
  if (devolverFoco) $('#period-btn').focus();
}

$('#period-btn').addEventListener('click', () => {
  if ($('#period-menu').hidden) abrirMenuDoPeriodo();
  else fecharMenuDoPeriodo();
});

$('#period-menu').addEventListener('click', (e) => {
  const opcao = e.target.closest('[data-periodo]');
  if (opcao) return escolherPeriodo(opcao.dataset.periodo);
  if (e.target.closest('#period-aplicar')) {
    const de = $('#period-de').value;
    const ate = $('#period-ate').value;
    if (!de || !ate) return toast('Escolha as duas datas para aplicar.');
    const [ad, am, add] = de.split('-').map(Number);
    const [bd, bm, bdd] = ate.split('-').map(Number);
    const inicio = new Date(ad, am - 1, add, 0, 0, 0);
    const fim = new Date(bd, bm - 1, bdd, 23, 59, 59);
    if (inicio > fim) return toast('A data inicial precisa vir antes da final.');
    escolherPeriodo('custom', inicio, fim);
  }
});

$('#period-menu').addEventListener('keydown', (e) => {
  const opcoes = $$('#period-menu .sb-period__opt');
  const i = opcoes.indexOf(document.activeElement);
  if (e.key === 'ArrowDown' && i >= 0) { e.preventDefault(); opcoes[(i + 1) % opcoes.length].focus(); }
  if (e.key === 'ArrowUp' && i >= 0) { e.preventDefault(); opcoes[(i - 1 + opcoes.length) % opcoes.length].focus(); }
});

document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') fecharMenuDoPeriodo({ devolverFoco: true });
});
document.addEventListener('click', (e) => {
  if (!e.target.closest('#period')) fecharMenuDoPeriodo();
});

// "Ver todo o período" nos avisos de itens escondidos.
document.addEventListener('click', (e) => {
  if (e.target.closest('[data-periodo-tudo]')) escolherPeriodo('tudo');
});

try {
  const salvo = JSON.parse(localStorage.getItem('crm7bee-periodo') ?? 'null');
  if (salvo && (PERIODOS[salvo.chave] || salvo.chave === 'custom')) {
    periodo.chave = salvo.chave;
    periodo.inicio = salvo.inicio ? new Date(salvo.inicio) : null;
    periodo.fim = salvo.fim ? new Date(salvo.fim) : null;
  }
} catch { /* navegador sem storage */ }
atualizarBotaoDoPeriodo();

/* ---------------------------------- sessão --------------------------------- */

function mostrarUsuario(u) {
  CS_PADRAO = u?.nome ?? '';
  const chip = $('#user-chip');
  chip.querySelector('.sb-user__nome')?.remove();
  chip.insertAdjacentHTML('beforeend', `<span class="sb-user__nome">${esc(u?.nome ?? '…')}</span>`);
  $('#user-email').textContent = u?.email ?? '';
}

function alternarMenuDoUsuario(abrir) {
  const menu = $('#user-menu');
  const chip = $('#user-chip');
  const aberto = abrir ?? menu.hidden;
  menu.hidden = !aberto;
  chip.setAttribute('aria-expanded', String(aberto));
}

$('#user-chip').addEventListener('click', () => alternarMenuDoUsuario());
document.addEventListener('click', (e) => { if (!e.target.closest('#userbox')) alternarMenuDoUsuario(false); });
$('#user-menu').addEventListener('click', async (e) => {
  const acao = e.target.closest('[data-user]')?.dataset.user;
  if (!acao) return;
  alternarMenuDoUsuario(false);
  try {
    if (acao === 'sair') await sair();
    if (acao === 'senha') {
      const nova = prompt('Nova senha (mínimo 8 caracteres):');
      if (nova === null) return;
      await trocarSenha(nova);
      toast('Senha trocada.');
    }
    if (acao === 'nome') {
      const nome = prompt('Como você quer aparecer nos cards?', CS_PADRAO);
      if (nome === null) return;
      const r = await apiCall('/eu', { method: 'PATCH', body: { nome } });
      mostrarUsuario({ ...usuarioAtual(), nome: r.nome });
      toast('Nome atualizado.');
    }
  } catch (err) {
    toast(err.message);
  }
});
document.addEventListener('crm:entrou', (e) => { mostrarUsuario(e.detail); refresh(); });

const usuario = await iniciarSessao();
mostrarUsuario(usuario);
refresh();
setInterval(() => { if (!$('#modal').open) refresh(); }, 60000);
