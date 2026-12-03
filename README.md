# CRM 7Bee

CRM interno enxuto para a operação. O agente de atendimento faz a primeira
triagem: responde sozinho o que consegue resolver e escala para o CS (Guilherme)
só o que precisa de gente. O CRM é o painel de controle disso, e também pontua
cada mensagem por conta própria, para que a fila humana venha na ordem certa.

O banco é o Postgres do projeto Supabase da 7Bee (schema `crm`) e o login é o
Supabase Auth. Precisa de Node.js 22.5 ou superior e de `npm install` (driver
`pg`). A conexão com o WhatsApp por QR code é opcional.

## Como rodar

```bash
npm install
# aplique supabase/migrations/*.sql no projeto (SQL Editor ou Management API)
DATABASE_URL=postgresql://… SUPABASE_URL=https://<ref>.supabase.co SUPABASE_ANON_KEY=… npm start
# http://localhost:3000 — entre com um usuário da equipe (ver "Quem entra")
```

O schema fica em [`supabase/migrations/`](supabase/migrations/): um arquivo por
mudança, aplicado à mão no projeto. Não há migração automática no boot; o
servidor só confere se `crm.messages` existe e para se não existir.

Variáveis de ambiente:

| Variável | Para quê | Padrão |
| --- | --- | --- |
| `PORT` | porta do servidor | `3000` |
| `DATABASE_URL` | Postgres do Supabase (pooler em modo session, porta 5432) | obrigatória |
| `SUPABASE_URL`, `SUPABASE_ANON_KEY` | login pelo Supabase Auth; a anon key vai para o navegador | obrigatórias |
| `CRM_DB_POOL` | conexões simultâneas com o banco | `4` |
| `CRM_TOKEN` | exige token nas chamadas do agente | vazio (sem token) |
| `CRM_AGENT_TIMEOUT_MIN` | minutos até avisar que o agente não decidiu | `10` |
| `CRM_ESCALATION_WEBHOOK` | URL avisada a cada escalonamento | vazio (não avisa) |
| `CRM_ONBOARDING_ALERTA_DIAS` | dias parado até sinalizar a franquia | `7` |
| `CRM_ONBOARDING_PRAZO_DIAS` | meta de dias para concluir o onboarding | `5` |
| `CRM_ONBOARDING_PRAZO_UTEIS` | `1` conta a meta em dias úteis | dias corridos |
| `EVOLUTION_URL`, `EVOLUTION_INSTANCE`, `EVOLUTION_API_KEY` | lê o WhatsApp do CS pela Evolution API, ver [`docs/WHATSAPP.md`](docs/WHATSAPP.md) | vazio (usa QR code) |
| `CRM_EVOLUTION_TIMEOUT_GRUPOS_S` | segundos de espera pela lista de grupos da Evolution (instância com muitos grupos passa de 100 s) | `90` |
| `CRM_FORMULARIO_URL`, `CRM_FORMULARIO_INTERVALO_MIN` | confere no formulário de onboarding se a franquia já fez o CTN, ver [`docs/ONBOARDING.md`](docs/ONBOARDING.md) | o do onboard.7bee.ai, a cada 30 min |
| `N8N_BASE_URL`, `N8N_API_KEY`, `CRM_N8N_INTERVALO_MIN`, `CRM_FORMULARIO_ACESSOS_HORAS` | fontes da carteira de franquias, ver [`docs/FRANQUIAS.md`](docs/FRANQUIAS.md) | sem n8n; formulário a cada 6 h |
| `CRM_WHATSAPP_FILTRO` | só grupos com esse nome entram sozinhos na esteira, ex.: `CDT` | vazio (todos) |
| `CRM_WHATSAPP_IGNORAR` | grupos que nunca viram franquia, ex.: `gest[aã]o` | vazio |

## As abas

**Triagem de mensagens** é o coração do CRM, e já abre na fila do que o agente
escalou. Cada card mostra a decisão do agente, a confiança, o motivo e, quando
existe, o rascunho de resposta ou o texto que ele já mandou ao cliente. O CS
responde, descarta ou traz de volta uma mensagem, e avalia se o agente acertou.
As outras abas da fila separam o que está aguardando o agente, o que ele
respondeu sozinho e o que já foi resolvido.

Além da decisão do agente, o CRM pontua cada mensagem de 0 a 100 e explica *por
que* ela subiu ou desceu na fila, então mesmo que o agente fique fora do ar a
ordem continua fazendo sentido.

**Onboarding** é a esteira de implantação das franquias. Cada franquia é um card
que anda pelas colunas, e as colunas são as tarefas: cadastro na OpenAI, criação
de BM no Facebook e teste do agente de vendas. O CTN é uma tarefa sem coluna,
que aparece como selo no card e é exigida para concluir. Dá para arrastar o card ou
marcar as tarefas no detalhe, que as duas coisas se mantêm em acordo. Franquias
paradas há muitos dias ou com tarefa travada ficam sinalizadas.

Quando o card avança, movido pelo CS ou pelo agente (que percebe no grupo que
a franquia concluiu uma etapa), a franquia recebe no grupo a mensagem padrão da
próxima etapa. Os textos e a chave de envio ficam em **Mensagens da esteira**;
o envio começa desligado. Detalhes em [`docs/ONBOARDING.md`](docs/ONBOARDING.md).

A esteira acompanha a meta de agilidade do CS: onboarding completo em até 5
dias. Cada card mostra quanto falta ou se estourou, e as concluídas ganham o
selo **No prazo** ou **Fora do prazo**. O indicador do topo mostra a porcentagem
concluída dentro da meta.

Toda franquia da esteira também vira contato do CRM na hora, então as mensagens
dela chegam identificadas na triagem, com a etapa do onboarding no card e um
atalho que abre o grupo dela no WhatsApp.

Franquias entram na esteira pelo botão **Nova franquia**, pela importação dos
grupos do WhatsApp do CS ou sozinhas, quando um grupo novo aparece no WhatsApp
conectado. A conexão usa a Evolution API, onde o número do Guilherme já está
conectado, ou, sem ela, a leitura de um QR code dentro do próprio CRM. O passo a
passo e os cuidados estão em [`docs/WHATSAPP.md`](docs/WHATSAPP.md).

**Franquias** é a carteira: uma linha por franquia com os acessos (contrato,
BM, cartão Meta, CTN, OpenAI, números, lista de devedores, plataforma), os
agentes ligados no n8n, a campanha do momento e o atendimento no grupo. Clicar
abre a ficha da franquia, onde o CS marca acessos à mão e planeja as próximas
campanhas.

**Campanhas** mostra, para cada campanha padrão (baixar o app, sorteio da casa,
Black...), em quais franquias ela está rodando e em quais é a próxima. Na ficha
da franquia o CS marca o que está rodando, planeja as próximas e anota
diferenças de texto ou imagem. Detalhes em [`docs/FRANQUIAS.md`](docs/FRANQUIAS.md).

**Contatos** guarda quem é quem: empresa, canais, etapa no funil, responsável e
observações. Marcar alguém como cliente ativo faz as mensagens dessa pessoa
subirem na triagem automaticamente.

**Painel** reúne os números do período: quanto o agente resolve sem humano, o que
ele fez com cada mensagem, como o time avaliou essas decisões, o volume por canal
e a distribuição do funil.

## Como a relevância é calculada

O motor fica em `server/relevance.js` e soma sinais do texto, do canal e do
histórico do contato:

| Sinal | Pontos |
| --- | --- |
| Intenção de compra (orçamento, contrato, fechar) | +30 |
| Risco de churn (cancelar, reembolso, reclamação) | +28 |
| Problema técnico (erro, fora do ar, travou) | +24 |
| Urgência declarada (urgente, hoje, prazo) | +20 |
| Financeiro (boleto, nota fiscal, cobrança) | +16 |
| Pergunta direta | +12 |
| Reunião ou agenda | +10 |
| Cliente ativo | +15 |
| Canal (WhatsApp, telefone, site…) | +4 a +12 |
| Esperando há mais de 8h / 24h | +6 / +12 |
| Automático, newsletter ou spam | -25 |
| Só agradecimento ("ok", "obrigado") | -12 |
| Mensagem muito curta | -8 |

A partir da nota vem a prioridade e o prazo de resposta: alta responde em até 2h,
média em 8h, baixa em 24h. Passou do prazo, a mensagem aparece como atrasada.

Para mudar os pesos ou incluir termos do seu negócio, edite a lista `RULES` nesse
arquivo. As mensagens já cadastradas podem ser repontuadas com
`POST /api/messages/:id/rescore`.

## O agente de triagem

Quem constrói o agente encontra o contrato completo em
[`docs/AGENTE.md`](docs/AGENTE.md): as três decisões possíveis, todos os campos,
o caminho de duas chamadas e o aviso de escalonamento. O resumo:

```bash
POST /api/messages          # registra a mensagem, com a decisão junto se já houver
POST /api/messages/:id/agent  # ou decide depois, em chamada separada
GET  /api/agent/queue       # mensagens que ainda esperam decisão
```

O arquivo `scripts/exemplo-agente.mjs` é um agente de mentira que exercita tudo
isso, útil para testar a integração antes de plugar o agente de verdade.

## Integrar com WhatsApp, e-mail ou formulário

Qualquer automação pode despejar mensagens no CRM por uma chamada HTTP. O campo
`external_id` evita duplicar a mesma mensagem se a automação reenviar.

```bash
curl -X POST http://localhost:3000/api/messages \
  -H 'content-type: application/json' \
  -H 'x-crm-token: SEU_TOKEN' \
  -d '{
    "sender_name": "Mariana Lopes",
    "sender_handle": "+5511988887777",
    "channel": "whatsapp",
    "body": "O painel está fora do ar e preciso resolver hoje",
    "external_id": "wpp-8891"
  }'
```

Se `sender_handle` bater com o e-mail ou telefone de um contato, a mensagem já
entra vinculada a ele.

## API

| Método e rota | O que faz |
| --- | --- |
| `GET /api/messages` | lista com filtros `status`, `needs_human`, `aguardando_agente`, `priority`, `channel`, `assigned_to`, `q`, `sort` |
| `POST /api/messages` | registra mensagem e calcula a relevância, aceita a decisão do agente junto |
| `POST /api/messages/:id/agent` | registra a decisão do agente |
| `POST /api/messages/:id/feedback` | avaliação do time sobre a decisão do agente |
| `GET /api/agent/queue` | mensagens sem decisão do agente |
| `GET /api/messages/:id` | detalhe de uma mensagem |
| `PATCH /api/messages/:id` | altera status, prioridade, responsável ou nota interna |
| `POST /api/messages/:id/rescore` | recalcula a pontuação |
| `GET /api/messages/:id/activities` | histórico da mensagem |
| `DELETE /api/messages/:id` | remove a mensagem |
| `GET /api/contacts` | lista com filtros `q` e `stage` |
| `POST /api/contacts` | cria contato |
| `GET/PATCH/DELETE /api/contacts/:id` | detalhe, edição e remoção |
| `GET /api/dashboard` | indicadores agregados, aceita `desde` e `ate` |
| `GET /api/marca` | qual arquivo da abelha usar e se ele é animado |
| `GET/POST /api/onboarding` | esteira de onboarding, ver [`docs/ONBOARDING.md`](docs/ONBOARDING.md) |
| `POST /api/onboarding/whatsapp-group` | abre a franquia a partir de um grupo novo do WhatsApp |
| `/api/whatsapp/…` | conexão pela Evolution ou por QR code e importação de grupos, ver [`docs/WHATSAPP.md`](docs/WHATSAPP.md) |

## Estrutura

```
server/relevance.js   motor de pontuação das mensagens
server/onboarding.js  esteira de implantação das franquias
server/db.js          schema SQLite e log de atividades
server/api.js         regras de negócio
server/index.js       servidor HTTP e rotas
server/seed.js        dados de exemplo
server/periodo.js     filtro de período compartilhado
server/whatsapp.js    conexão com o WhatsApp por QR code e importação de grupos
server/evolution.js   leitura dos grupos pela Evolution API (sem QR code)
server/importar-grupos.js  importação de uma vez dos grupos de franquia (npm run importar:whatsapp)
public/tokens.css     tokens do design (cores, espaço, raios, fontes)
public/components.css componentes do design (classes sb-*)
public/styles.css     camada da aplicação, só com tokens
public/assets/        arquivos da marca, como o GIF da abelha
public/               interface web (HTML, CSS e JS puros)
scripts/              agente de exemplo para testar a integração
docs/AGENTE.md        contrato de integração com o agente
docs/ONBOARDING.md    etapas da esteira e entrada pelo WhatsApp
docs/WHATSAPP.md      como conectar o WhatsApp do CS e importar as franquias
7bee-crm-design-handoff/  pacote de design original, com a referência visual
```

## Design

O visual segue o Dashboard CDT: fundo preto azulado, cards escuros com um
reflexo discreto no topo, rótulos pequenos em fonte mono espaçada e números
grandes. A cor da marca é o lima neon e o amarelo neon marca o que pede atenção
humana. Tema escuro por padrão, claro pelo botão da barra, com a escolha
guardada no navegador.

Toda cor, espaço, raio e brilho sai de `public/tokens.css`, então mudar um token
muda a interface inteira. O brilho neon aparece de propósito em poucos dados por
tela, para que eles saltem: o indicador "Precisam de você" em amarelo, a taxa
resolvida sem humano em lima e o que está fora do prazo em vermelho.

O cinza dos rótulos do dashboard (`#6B6B80`) fica abaixo do contraste mínimo de
leitura, então o CRM usa um tom um pouco mais claro. A diferença é quase
imperceptível e o texto fica legível.

**A abelha do cabeçalho** é a arte em `public/assets/abelha.webp`, que também é
o ícone da aba do navegador. Ela voa com uma animação em CSS. Para usar o GIF
animado original, salve o arquivo como `public/assets/abelha.gif`: ele passa na
frente da arte parada e o voo em CSS desliga, porque o GIF já se movimenta. Mande
o GIF pelo repositório, porque o anexo do chat converte a imagem e perde a
animação. Quem ativa a opção de reduzir movimento no sistema vê a abelha parada.

## Filtro de período

O seletor no canto superior direito filtra o CRM inteiro pela data de entrada:
quando a mensagem chegou, quando a franquia entrou na esteira e quando o contato
foi cadastrado. Tem atalhos para hoje, ontem, últimos 7 e 30 dias, este mês e o
mês anterior, além de datas personalizadas. A escolha fica guardada no navegador.

Filtrar uma fila de trabalho por data pode esconder coisa pendente. Por isso,
quando existe mensagem aguardando resposta ou franquia em implantação fora do
período escolhido, a tela avisa quantas são e oferece voltar para todo o
período com um clique.

O navegador converte o início e o fim do dia local para UTC antes de consultar,
então "hoje" é o hoje de quem está usando. A API aceita os mesmos filtros nos
parâmetros `desde` e `ate`, no formato `AAAA-MM-DD HH:MM:SS` em UTC.

## Quem entra

O login é o Supabase Auth, com e-mail e senha. Só entra quem está em
`crm.usuarios` e ativo; a linha nasce sozinha (trigger) quando o usuário é
criado no Auth, com o nome vindo de `user_metadata.nome`. Esse nome é o ator
registrado em toda ação e o responsável padrão nos cards: o servidor ignora o
`actor` que o navegador manda.

Criar alguém da equipe (precisa da service role key, nunca no navegador):

```bash
SUPABASE_URL=… SUPABASE_SERVICE_ROLE_KEY=… node scripts/equipe.mjs criar "Nome" email@7bee.ai
SUPABASE_URL=… SUPABASE_SERVICE_ROLE_KEY=… node scripts/equipe.mjs listar
```

A pessoa troca a senha temporária pelo menu do usuário, no canto da barra.
Desativar alguém: `update crm.usuarios set ativo = false where email = '…'`.
Deixe o cadastro público desligado no projeto (Auth → Sign up desabilitado).

O agente (n8n) não tem usuário: entra pelo `CRM_TOKEN`, como antes.
