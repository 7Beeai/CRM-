-- Ficha da franquia (03/12/2026): acessos marcados à mão e campanhas planejadas.
-- O resto da ficha vem de fontes que o CRM só lê: tarefas da esteira, formulário
-- de onboarding, fluxos do n8n e mensagens dos grupos.

-- Acesso marcado pelo CS. Vale mais que o formulário e que a dedução pelo n8n.
-- item: contrato, bm, cartao_meta, ctn, openai, numeros, lista_devedores, plataforma
-- status: feito, pendente, nao_se_aplica
create table if not exists crm.franquia_acessos (
  onboarding_id  bigint not null references crm.onboardings(id) on delete cascade,
  item           text not null,
  status         text not null,
  data           date,
  nota           text not null default '',
  atualizado_por text not null default '',
  atualizado_em  timestamptz not null default now(),
  primary key (onboarding_id, item)
);

-- Campanha dos agentes de relacionamento para uma unidade (atual, futura ou passada).
-- Uma campanha para várias unidades vira uma linha por unidade.
create table if not exists crm.franquia_campanhas (
  id             bigserial primary key,
  onboarding_id  bigint not null references crm.onboardings(id) on delete cascade,
  nome           text not null,
  inicio         date,
  fim            date,
  notas          text not null default '',
  criado_por     text not null default '',
  criado_em      timestamptz not null default now(),
  atualizado_em  timestamptz not null default now()
);
create index if not exists idx_franquia_campanhas on crm.franquia_campanhas (onboarding_id);

alter table crm.franquia_acessos   enable row level security;
alter table crm.franquia_campanhas enable row level security;
revoke all on crm.franquia_acessos, crm.franquia_campanhas from anon, authenticated;
revoke all on sequence crm.franquia_campanhas_id_seq from anon, authenticated;
