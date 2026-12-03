-- Mensagens automáticas da esteira (03/12/2026).
-- Quando o card de uma franquia avança para uma etapa (movido pelo CS ou pelo
-- agente), o CRM manda no grupo dela a mensagem padrão dessa etapa.
-- O envio começa desligado (crm.settings 'esteira_envio'), para revisar os textos antes.

-- Texto padrão de cada etapa. {franquia} e {contato} são trocados na hora do envio.
create table if not exists crm.esteira_mensagens (
  stage          text primary key,
  texto          text not null default '',
  ativo          boolean not null default true,
  atualizado_por text not null default '',
  atualizado_em  timestamptz not null default now()
);

insert into crm.esteira_mensagens (stage, texto) values
  ('openai', E'Olá, {franquia}! Próxima etapa da implantação: o cadastro na OpenAI. É por essa conta que o agente de IA da unidade funciona.\n\nAssim que o cadastro estiver feito, me avisem aqui no grupo que eu sigo com vocês.'),
  ('bm_facebook', E'Cadastro na OpenAI concluído!\n\nAgora vamos criar a Business Manager (BM) no Facebook, que é onde fica o WhatsApp da unidade. Quando a BM estiver criada, avisem aqui no grupo.'),
  ('teste_agente', E'BM criada!\n\nPróxima etapa: o teste do agente de vendas. Vamos combinar um horário para testarmos juntos?'),
  ('concluido', E'Implantação concluída, {franquia}! O agente já está rodando na unidade.\n\nQualquer dúvida, é só chamar aqui no grupo.')
on conflict (stage) do nothing;

-- Histórico de cada mensagem de etapa: enviada, não enviada (e por quê) ou com falha.
create table if not exists crm.esteira_envios (
  id             bigserial primary key,
  onboarding_id  bigint not null references crm.onboardings(id) on delete cascade,
  stage          text not null,
  texto          text not null,
  status         text not null,          -- enviado, falhou, desligado, sem_grupo, sem_texto
  erro           text not null default '',
  origem         text not null default 'crm', -- crm (movido pelo CS) ou agente
  enviado_por    text not null default '',
  message_key    text,
  criado_em      timestamptz not null default now()
);
create index if not exists idx_esteira_envios_onb on crm.esteira_envios (onboarding_id, criado_em desc);

alter table crm.esteira_mensagens enable row level security;
alter table crm.esteira_envios    enable row level security;
revoke all on crm.esteira_mensagens, crm.esteira_envios from anon, authenticated;
revoke all on sequence crm.esteira_envios_id_seq from anon, authenticated;
