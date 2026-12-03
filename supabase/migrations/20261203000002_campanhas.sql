-- Campanhas editáveis (03/12/2026).
-- Uma campanha vale para várias unidades e tem tipo, situação e datas.
-- Os tipos formam um catálogo que o CS edita no CRM (baixar o app, sorteio da casa...).
-- Substitui crm.franquia_campanhas (uma linha por unidade), criada no mesmo dia:
-- o que houver nela é copiado para cá e a tabela antiga é apagada.

create table if not exists crm.campanha_tipos (
  id            bigserial primary key,
  nome          text not null unique,
  descricao     text not null default '',
  ativo         boolean not null default true,
  criado_em     timestamptz not null default now(),
  atualizado_em timestamptz not null default now()
);

-- situacao: planejada, no_ar, pausada, encerrada
-- n8n_chave: liga a campanha aos fluxos "CAMPANHA <CHAVE> - SIGLA" do n8n, para não aparecer duas vezes.
create table if not exists crm.campanhas (
  id            bigserial primary key,
  tipo_id       bigint references crm.campanha_tipos(id) on delete set null,
  nome          text not null,
  situacao      text not null default 'planejada',
  inicio        date,
  fim           date,
  descricao     text not null default '',
  n8n_chave     text unique,
  criado_por    text not null default '',
  criado_em     timestamptz not null default now(),
  atualizado_em timestamptz not null default now()
);

create table if not exists crm.campanha_unidades (
  campanha_id   bigint not null references crm.campanhas(id) on delete cascade,
  onboarding_id bigint not null references crm.onboardings(id) on delete cascade,
  primary key (campanha_id, onboarding_id)
);
create index if not exists idx_campanha_unidades_onb on crm.campanha_unidades (onboarding_id);

insert into crm.campanha_tipos (nome, descricao) values
  ('Download do app', 'Levar os clientes a baixar o aplicativo.'),
  ('Sorteio da casa (Casa de Todos)', 'Divulgação do sorteio da casa.'),
  ('Black November', 'Oferta de novembro.'),
  ('Desenrola', 'Renegociação de débitos.'),
  ('Data comemorativa', 'Campanhas de datas como Dia da Beleza, Natal, Dia das Mães.')
on conflict (nome) do nothing;

-- Copia as campanhas planejadas na tabela antiga (se ela existir) e apaga a tabela.
do $$
declare r record; nova bigint;
begin
  if to_regclass('crm.franquia_campanhas') is not null then
    for r in select nome, inicio, fim, notas, min(criado_por) as criado_por, array_agg(onboarding_id) as unidades
             from crm.franquia_campanhas group by nome, inicio, fim, notas loop
      insert into crm.campanhas (nome, situacao, inicio, fim, descricao, criado_por)
      values (r.nome,
              case when r.inicio > current_date then 'planejada'
                   when r.fim < current_date then 'encerrada' else 'no_ar' end,
              r.inicio, r.fim, r.notas, r.criado_por)
      returning id into nova;
      insert into crm.campanha_unidades (campanha_id, onboarding_id)
      select nova, unnest(r.unidades) on conflict do nothing;
    end loop;
    drop table crm.franquia_campanhas;
  end if;
end $$;

alter table crm.campanha_tipos    enable row level security;
alter table crm.campanhas         enable row level security;
alter table crm.campanha_unidades enable row level security;
revoke all on crm.campanha_tipos, crm.campanhas, crm.campanha_unidades from anon, authenticated;
revoke all on sequence crm.campanha_tipos_id_seq, crm.campanhas_id_seq from anon, authenticated;
