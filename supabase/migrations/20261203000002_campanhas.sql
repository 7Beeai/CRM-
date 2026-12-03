-- Campanhas por franquia (03/12/2026).
-- As campanhas são padrão: o catálogo (nome e descrição) fica no código, em
-- server/campanhas.js. Aqui se guarda só o que muda de franquia para franquia:
--   o que está rodando agora, as próximas campanhas e as observações
--   (texto ou imagem diferente do padrão).
-- Substitui crm.franquia_campanhas, criada vazia pela migration anterior.

drop table if exists crm.franquia_campanhas;
-- Rascunho anterior desta mesma migration (catálogo editável), caso tenha sido aplicado.
drop table if exists crm.campanha_unidades;
drop table if exists crm.campanhas;
drop table if exists crm.campanha_tipos;

-- momento: atual (rodando agora) ou futura (próxima campanha).
-- campanha: chave do catálogo (ex.: black_november).
create table if not exists crm.campanhas_da_franquia (
  id             bigserial primary key,
  onboarding_id  bigint not null references crm.onboardings(id) on delete cascade,
  campanha       text not null,
  momento        text not null check (momento in ('atual', 'futura')),
  previsto_para  date,
  criado_por     text not null default '',
  criado_em      timestamptz not null default now(),
  atualizado_em  timestamptz not null default now()
);
create index if not exists idx_campanhas_da_franquia on crm.campanhas_da_franquia (onboarding_id);
-- A mesma campanha não roda duas vezes ao mesmo tempo na franquia.
create unique index if not exists uq_campanha_atual on crm.campanhas_da_franquia (onboarding_id, campanha) where momento = 'atual';

create table if not exists crm.campanhas_observacoes (
  onboarding_id  bigint primary key references crm.onboardings(id) on delete cascade,
  texto          text not null default '',
  atualizado_por text not null default '',
  atualizado_em  timestamptz not null default now()
);

alter table crm.campanhas_da_franquia enable row level security;
alter table crm.campanhas_observacoes enable row level security;
revoke all on crm.campanhas_da_franquia, crm.campanhas_observacoes from anon, authenticated;
revoke all on sequence crm.campanhas_da_franquia_id_seq from anon, authenticated;
