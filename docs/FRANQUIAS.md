# Carteira de franquias e ficha da franquia

A aba **Franquias** mostra em que ponto cada franquia está: acessos, agentes
ligados, campanhas e atendimento no grupo. Cada franquia da esteira (menos as
canceladas) é uma linha da carteira. Clicar numa linha abre a ficha.

## De onde vem cada coisa

| Bloco | Fonte | Atualiza |
|---|---|---|
| Acessos | marcação do CS na ficha, tarefas da esteira, formulário de onboarding, dedução pelo n8n | formulário a cada 6 h; o resto na hora |
| Agentes | fluxos do n8n de produção (`CDT Cobrança/Relacionamento/Vendas - Unidade`, `DISPAROS MOTOR V2 - SIGLA`, `RESGATE IA 3H - SIGLA`) | a cada 60 min |
| Campanhas | marcadas na ficha (rodando agora, próximas, observações); sem marcação, fluxos `CAMPANHA X - SIGLA` ligados no n8n | na hora / a cada 60 min |
| Atendimento | mensagens do grupo que o agente registra no CRM (`thread_id` = id do grupo) | na hora |

O botão **Atualizar fontes** relê o n8n na hora e o formulário em segundo plano
(leva alguns minutos, porque são uma chamada por unidade).

Do formulário, o CRM guarda só a data em que cada item de acesso foi
confirmado. Dados bancários e de sócios não são lidos para fora da chamada nem
gravados. Do n8n, só o nome do fluxo, se está ligado e as datas.

## Situação de um acesso

Vale a primeira fonte que responder, nesta ordem:

1. **Marcado no CRM**: o CS clica no acesso na ficha e escolhe feito, pendente
   ou não se aplica. Escolher "Automático" apaga a marcação.
2. **Tarefa da esteira**: OpenAI, BM e CTN feitos no onboarding.
3. **Formulário de onboarding**: o item confirmado pela franquia.
4. **Provável**: a unidade já tem o agente de cobrança ligado no n8n. Uma
   unidade não opera sem contrato, BM, números, OpenAI etc., então o que
   nenhuma fonte confirmou aparece listrado como provável, e não como pendente.
5. Senão, **pendente**.

## Atendimento

Conta as mensagens do grupo dos últimos 7 dias: quantas a IA respondeu, quantas
o time respondeu, o tempo mediano até a resposta e as mensagens ainda sem
resposta, da mais antiga para a mais nova. Mais de 24 h sem resposta fica em
vermelho. Só aparece depois que o agente estiver ligado e registrando as
mensagens no CRM.

## Campanhas

As campanhas são padrão: cada uma tem o mesmo nome e a mesma descrição em todas
as franquias. O catálogo fica em `CATALOGO`, no começo de `server/campanhas.js`;
para incluir uma campanha nova, acrescente uma linha lá. Hoje: Download do app,
Sorteio da casa (Casa de Todos), Black November, Desenrola e Dia da Beleza.

Na ficha da franquia, a parte **Campanhas** tem três blocos:

- **Rodando agora**: clique nas campanhas do catálogo que estão no ar nessa
  franquia. Enquanto nada for marcado, vale o n8n: fluxo `CAMPANHA X - SIGLA`
  ligado conta como rodando ("pelo n8n"). Depois do primeiro clique, vale o
  que foi marcado no CRM.
- **Próximas campanhas**: escolha a campanha e a data prevista. "Começou" passa
  a campanha para Rodando agora.
- **Observações**: texto livre para quando o texto ou a imagem da franquia
  forem diferentes do padrão.

A aba **Campanhas** mostra o conjunto: cada campanha do catálogo com as
franquias onde está rodando e onde é a próxima, e uma tabela por franquia
(rodando agora, próximas, observações). Clicar numa franquia abre a ficha dela.
O CRM não liga nem desliga fluxos no n8n.

## Configuração

| Variável | Para quê | Padrão |
|---|---|---|
| `N8N_BASE_URL`, `N8N_API_KEY` | ler os fluxos do n8n de produção | vazio (sem agentes e campanhas do n8n) |
| `CRM_N8N_INTERVALO_MIN` | minutos entre leituras do n8n | `60` (`0` desliga) |
| `CRM_FORMULARIO_ACESSOS_HORAS` | horas entre leituras dos acessos no formulário | `6` (`0` desliga) |

Aplique no Supabase `supabase/migrations/20261203000001_ficha_franquia.sql`
(marcação de acessos) e `20261203000002_campanhas.sql` (campanhas por
franquia). Rodar de novo não estraga nada.

Siglas novas de unidade entram no mapa `SIGLAS` de `server/n8n.js`. Unidades
que existem no n8n ou no formulário mas não estão na esteira aparecem num aviso
no topo da aba.
