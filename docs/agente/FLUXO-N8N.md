# Fluxo do agente no n8n — grupos CDT

Desenho do fluxo que atende as franquias nos grupos CDT pelo WhatsApp do
Guilherme. As regras de atendimento estão em [`../AGENTE.md`](../AGENTE.md) e o
conhecimento em [`base-de-conhecimento.md`](base-de-conhecimento.md). Aqui fica
**como** montar no n8n.

## Visão geral

```
Evolution (Guilherme-7Bee) ──webhook MESSAGES_UPSERT──▶ n8n
  1. Recebe e responde 200 na hora
  2. Só grupo? ── não ──▶ fim
  3. Mensagem do número do Guilherme? ── sim ──▶ CRM: mensagem-do-guilherme ▶ fim
  4. Mensagem de alguém da equipe (Victor, André)? ── sim ──▶ marca "equipe falou" ▶ fim
  5. CRM: contexto do grupo ── não é franquia CDT ──▶ fim
                           └─ agente pausado ─────▶ CRM: escala ▶ fim
  6. Áudio, imagem sem texto, figurinha? ── áudio/arquivo ──▶ CRM: escala ▶ fim
  7. Espera 90 s (junta mensagens seguidas e dá tempo da equipe responder)
  8. Alguém da equipe respondeu nesse meio-tempo? ── sim ──▶ CRM: ignorou ▶ fim
  9. IA classifica e escreve a resposta (saída em JSON)
 10. Decide:
       percebeu que é robô ──▶ CRM: pausa (alerta ao Guilherme) ▶ fim, sem responder
       não é pergunta ───────▶ CRM: ignorou ▶ fim
       tema bloqueado, confiança baixa ou precisa de humano ──▶ CRM: escala com rascunho ▶ fim
       pode responder ───────▶ 11
 11. Evolution: envia a resposta citando a mensagem
 12. CRM: registra o envio (id da mensagem) e a decisão "respondeu"
 Em qualquer erro ──▶ CRM: escala "falha do agente"
```

## Antes de montar

1. **Webhook da instância.** A instância `Guilherme-7Bee` está sem webhook hoje,
   então dá para apontar para o n8n sem derrubar nada. Configure só o evento
   `MESSAGES_UPSERT`, com `webhookByEvents` desligado e `webhookBase64`
   desligado (o fluxo não baixa mídia).
2. **CRM no ar e acessível pelo n8n,** com `CRM_TOKEN` definido. O n8n manda o
   token no cabeçalho `x-crm-token`.
3. **Credenciais no n8n:** a chave da Evolution (cabeçalho `apikey`), o token do
   CRM e a chave do modelo de IA que vocês já usam. Guarde tudo como credencial
   do n8n, nunca dentro do fluxo.
4. **Lista da equipe:** os números do Victor (2) e do André (2), numa variável
   do n8n (`EQUIPE_7BEE`). O número do Guilherme é o da própria instância.
5. **Aviso ao Guilherme:** defina `CRM_ESCALATION_WEBHOOK` no CRM apontando para
   um segundo fluxo do n8n (ver [Alertas](#alertas)).
6. **Dados que a base cita entre chaves:** o CPF do operador da 7Bee no CTN
   fica na variável `CPF_OPERADOR_CTN`. Ao montar o prompt do passo 9, troque
   `{CPF do operador da 7Bee}` por ela. Esse dado não vai para o Git.

## Os passos em detalhe

### 1. Webhook
Nó **Webhook** (POST). Responda na hora (`Respond: Immediately`), senão a
Evolution reenvia o evento. Os dados úteis ficam em `body.data`:

| Campo | Onde está |
| --- | --- |
| id da mensagem | `data.key.id` |
| grupo | `data.key.remoteJid` (termina em `@g.us`) |
| mandada pelo número do Guilherme | `data.key.fromMe` |
| número de quem mandou | `data.key.participantAlt` ou `data.key.participant` |
| nome de quem mandou | `data.pushName` |
| tipo | `data.messageType` (`conversation`, `extendedTextMessage`, `imageMessage`, `audioMessage`…) |
| texto | `data.message.conversation`, `data.message.extendedTextMessage.text` ou a legenda da mídia |
| mensagem citada | `data.contextInfo.stanzaId` |
| horário | `data.messageTimestamp` (segundos) |

### 2. Só grupos
**IF** `remoteJid` termina em `@g.us`. Conversas privadas ficam fora por
enquanto.

### 3. Mensagem do número do Guilherme
Se `fromMe` for verdadeiro, pode ser o Guilherme ou o próprio agente, porque o
agente responde por esse número. Chame o CRM:

```
POST /api/agent/mensagem-do-guilherme
{ "group_id": "<remoteJid>", "message_key": "<key.id>" }
```

- O CRM responde `do_agente: true` quando foi o agente: não faça nada.
- Quando foi o Guilherme, a pausa do grupo acaba sozinha (`retomado: true`).
- Grave também "equipe falou agora" para o grupo (passo 4).

Depois disso, o fluxo termina.

### 4. Mensagem de alguém da equipe
Se o número estiver em `EQUIPE_7BEE`, grave no **Workflow Static Data** o
horário da última fala da equipe naquele grupo:
`equipe[group_id] = messageTimestamp`. Depois disso, o fluxo termina.

### 5. Contexto do grupo no CRM

```
GET /api/agent/contexto?group_id=<remoteJid>
```

A resposta traz:

- `franquia`, que vem `null` quando o grupo não está na esteira. Nesse caso, fim.
- `pausado`. Se for `true`, registre a mensagem como escalada (passo 10, motivo
  "agente pausado neste grupo") e termine.
- `etapa_label` e `tarefas_pendentes`, que vão para a IA. Com isso ela responde
  "o que falta?" com precisão.

### 6. Tipo de mensagem
- Texto, ou imagem ou documento com legenda: segue.
- Áudio, ou imagem e documento sem texto: escala ("áudio, o agente não ouve") e
  termina.
- Figurinha, reação ou protocolo: termina sem registrar.

### 7. Espera
Nó **Wait** de 90 segundos. Isso serve para duas coisas:

- juntar mensagens seguidas da mesma pessoa;
- dar tempo para a equipe responder primeiro.

Depois da espera, busque as últimas mensagens do grupo:

```
POST {EVOLUTION}/chat/findMessages/Guilherme-7Bee
{ "where": { "key": { "remoteJid": "<grupo>" } }, "page": 1, "offset": 20 }
```

Junte num texto só as mensagens da mesma pessoa desde a primeira que disparou o
fluxo. Se chegar uma mensagem nova dessa pessoa durante a espera, deixe só a
execução mais recente seguir: compare o `key.id` da última mensagem dela com o
da mensagem que disparou esta execução.

### 8. A equipe respondeu?
Encerre, registrando no CRM como `ignorou` com o motivo "a equipe já respondeu",
em dois casos:

- `equipe[group_id]` é mais recente que a pergunta;
- nas mensagens buscadas, depois da pergunta, há uma do Guilherme que não foi
  enviada pelo agente, ou uma do Victor ou do André.

Mensagens do Guilherme enviadas pelo agente são as que o CRM responde com
`do_agente: true`.

### 9. IA: classificar e responder
Nó do modelo de IA com **saída estruturada** (JSON), em três partes:

- **System prompt:**
  - as regras de [`AGENTE.md`](../AGENTE.md);
  - os itens ✅ e ⚠️ da base de conhecimento, depois da revisão do Guilherme;
  - o contexto da franquia (etapa e pendências).
- **Entrada:** o texto juntado, quem mandou e as últimas 10 mensagens do grupo,
  para dar contexto.
- **Saída esperada:**

```json
{
  "e_pergunta": true,
  "percebeu_robo": false,
  "tema_bloqueado": null,
  "tema": "Cadastro do cartão na Meta",
  "confianca": 0.86,
  "precisa_humano": false,
  "resposta": "texto para mandar no grupo, como o Guilherme escreveria",
  "motivo": "por que decidiu assim, em uma frase"
}
```

- `tema_bloqueado` é `null` ou um destes valores: `valores_7bee`, `contrato`,
  `cancelamento`, `reclamacao`, `problema_tecnico`.
- `percebeu_robo` é `true` quando a pessoa pergunta se é robô, IA, bot ou
  resposta automática. Vale também quando comenta que "parece robô", que a
  resposta "veio rápido demais" ou algo parecido. **Na dúvida, `true`.**
- O agente escreve como o Guilherme: tom curto e direto, igual ao das
  respostas da base. Não assina.

### 10. Decisão

| Situação | O que o fluxo faz |
| --- | --- |
| `percebeu_robo` | `POST /api/agent/pausa` com `group_id`, `group_name`, `texto`, `remetente`, `message_external_id`. **Não responde no grupo.** O CRM cria o alerta de prioridade alta, pausa o grupo e avisa o webhook. |
| não é pergunta | `POST /api/messages` com `agent.decision = "ignorou"` |
| `tema_bloqueado`, `precisa_humano` ou `confianca` < 0,75 | `POST /api/messages` com `agent.decision = "escalou"`, `reason` e `suggested_reply` (o rascunho, para o Guilherme aproveitar). Não responde no grupo. |
| pode responder | passo 11 |

Registro de mensagem no CRM (vale para todas as linhas):

```json
{
  "body": "<texto da franquia>",
  "channel": "whatsapp",
  "sender_name": "<pushName>",
  "sender_handle": "<número>",
  "thread_id": "<group_id>",
  "external_id": "<key.id>",
  "received_at": "<AAAA-MM-DD HH:MM:SS em UTC>",
  "agent": { "decision": "…", "agent": "agente-cdt", "intent": "<tema>", "confidence": 0.86,
             "reason": "<motivo>", "reply": "<só quando respondeu>", "suggested_reply": "<rascunho>" }
}
```

### 11. Responder no grupo

```
POST {EVOLUTION}/message/sendText/Guilherme-7Bee
{ "number": "<group_id>", "text": "<resposta>",
  "quoted": { "key": { "id": "<key.id da pergunta>" }, "message": { "conversation": "<texto da pergunta>" } } }
```

Use um atraso de digitação curto (`delay`), para não parecer instantâneo.

### 12. Registrar
1. `POST /api/agent/envio` com `{ "message_key": "<key.id devolvido pelo sendText>", "group_id": "…" }`.
   **Sem esse passo, a próxima mensagem do agente seria tomada como sendo do
   Guilherme e retomaria o grupo pausado.**
2. `POST /api/messages` com `agent.decision = "respondeu"` e `reply` = o texto
   enviado.

### Erros
Ligue o **Error Workflow** do n8n num fluxo que registra no CRM uma mensagem
escalada com o motivo "falha do agente" e o erro. Assim nenhuma pergunta some.

## Alertas

O CRM chama `CRM_ESCALATION_WEBHOOK` em duas situações:

| `tipo` | Quando |
| --- | --- |
| `escalonamento` | qualquer mensagem escalada |
| `agente_pausado` | a franquia percebeu que é robô: o agente parou naquele grupo |

Monte um segundo fluxo pequeno no n8n que recebe esse webhook e manda o aviso ao
Guilherme. Sugestão:

- enviar pela instância `Victor - 7Bee` para o número pessoal do Guilherme;
- `agente_pausado` sempre notifica;
- `escalonamento` pode ir num resumo a cada hora, para não virar ruído.

Mandar pela própria instância do Guilherme não serve: seria ele mandando
mensagem para si mesmo, sem notificação.

No CRM, o grupo pausado aparece em vermelho no topo da Triagem, com os botões
**Abrir grupo** e **Reativar agente**. O card da franquia ganha o selo
**Agente pausado**. A pausa acaba sozinha quando o Guilherme escreve no grupo.

## Como ligar sem risco

1. **Modo sugestão.** Uma variável `MODO = sugestao` faz o passo 10 sempre
   escalar com o rascunho e nunca enviar nada. O Guilherme avalia cada rascunho
   no CRM (acertou, resposta ruim…). Rode assim por 2 a 3 semanas.
2. **Envio automático.** Com o índice de acerto bom no Painel, troque para
   `MODO = automatico`. Se preferir, comece só pelos temas que mais acertaram.
3. **Ajuste contínuo.** Cada "resposta ruim" marcada no CRM vira correção na
   base de conhecimento.

## Varredura de pendências (12h, 14h, 16h e 18h)

Regra da 7Bee: **nenhuma mensagem de franquia pode passar de 24 horas sem
resposta.** O fluxo "Pendências nos grupos CDT — 12h 14h 16h 18h (7Bee)" roda
nesses horários (fuso de Brasília), todos os dias, e faz o seguinte:

1. Pega no CRM a lista de franquias com grupo (em andamento e concluídas, menos
   as canceladas).
2. Lê as últimas 40 mensagens de cada grupo na Evolution, só para leitura.
3. Marca como pendência o que a franquia mandou depois da última fala da 7Bee
   (Guilherme ou agente pelo número dele, Victor ou André). Não entram como
   pendência:
   - recados como "ok", "obrigado" e "planilha inclusa";
   - figurinhas e reações;
   - mensagens com menos de 30 minutos.
4. Registra cada pendência no CRM, em **Precisam de você**. A prioridade é alta a
   partir de 12 horas sem resposta. Rodar de novo não duplica a mensagem.
5. Manda ao Guilherme um resumo no WhatsApp, pela instância `Victor - 7Bee`. O
   resumo sai só quando há pendência.

O maior intervalo entre duas varreduras é das 18h às 12h do dia seguinte, ou
seja, 18 horas. Por isso, toda mensagem aparece pelo menos uma vez antes de
completar 24 horas.

Os ajustes ficam no nó **Configuração** do fluxo:
- número do Guilherme;
- espera mínima (30 minutos);
- limite de urgência (12 horas);
- identificadores do Victor e do André.

As credenciais são as mesmas do agente: "CRM 7Bee (token)" e
"Evolution (apikey)".

Os arquivos JSON dos três fluxos **não ficam no Git**, porque têm o CPF do
operador e identificadores da equipe e este repositório é público.

## Onde está no n8n

Em 28/09/2026 foram criados dois fluxos desligados no n8n de produção da 7Bee.
Eles nunca rodaram e foram apagados em 02/12/2026, para serem importados num n8n
exclusivo de testes. Em 03/12/2026 os três fluxos (agente, alertas e varredura de
pendências) foram importados, desligados, no n8n de testes (n8n.treino.7bee.ai).
Os fluxos são:

| Fluxo | O que faz |
| --- | --- |
| **Agente CS — grupos CDT (7Bee)** | todo o desenho acima, em 22 nós |
| **Alertas do CRM → WhatsApp do Guilherme (7Bee)** | recebe o `CRM_ESCALATION_WEBHOOK` e avisa o Guilherme pela instância `Victor - 7Bee` |

As URLs dos webhooks têm um trecho aleatório, que serve como senha. Elas ficam
no n8n, não aqui.

### Configuração

A configuração fica no primeiro nó de código de cada fluxo:

- **Agente, nó "Ler mensagem":**
  - `CRM_URL`;
  - `MODO` (`sugestao` ou `automatico`);
  - `ESPERA_SEG`;
  - `CONFIANCA_MIN`;
  - `MODELO` (`gpt-4.1-mini`, o mesmo dos outros fluxos);
  - os identificadores da equipe;
  - o CPF do operador do CTN.
- **Alertas, nó "Montar aviso":**
  - o número pessoal do Guilherme;
  - se todo escalonamento deve gerar aviso ou só os de prioridade alta e as
    pausas.

A base de conhecimento vai dentro do nó **Base de conhecimento**. Quando a base
mudar, troque o texto desse nó pela versão nova (itens ✅ e ⚠️).

### Credenciais

As credenciais ficam em branco para escolher no n8n:

- **CRM 7Bee (token):** Header Auth, nome `x-crm-token`, valor = `CRM_TOKEN`.
  (Desde 30/09 o CRM usa o login do Supabase e não tem mais a senha do nginx.)
- **Evolution (apikey):** Header Auth, nome `apikey`.
- **OpenAI:** uma credencial **da 7Bee**. As credenciais de OpenAI que já
  existem no n8n são das franquias e não servem aqui.

## Pendências para ligar

1. ~~CRM hospedado~~: no ar em https://crm.7bee.ai, com login pelo Supabase. Confirmar que o `CRM_TOKEN` está definido no servidor.
2. ~~`CRM_URL`~~ já preenchido. Falta escolher as três credenciais nos nós.
3. Número pessoal do Guilherme no fluxo de alertas.
4. Ativar os dois fluxos. Depois, configurar na Evolution o webhook da
   instância `Guilherme-7Bee`: evento `MESSAGES_UPSERT`, URL de produção do nó
   **Webhook Evolution**.
5. Rodar em `MODO = sugestao` por 2 a 3 semanas antes de trocar para
   `automatico`.

## Etapa concluída: o agente avança a esteira (03/12/2026)

A IA também avalia se a mensagem da franquia diz que uma tarefa pendente da
implantação foi concluída. A saída ganhou `etapa_concluida` (a chave da
tarefa), `evidencia_etapa` e `confianca_etapa`. O nó **Decidir** só aceita uma
tarefa que está pendente no contexto e com `confianca_etapa` de pelo menos
`CONFIANCA_ETAPA` (0,8); aí **Concluiu etapa?** chama **CRM: etapa concluída**
(`POST /api/agent/etapa`, credencial "CRM 7Bee (token)"). O CRM marca a tarefa,
avança o card e manda no grupo a mensagem da próxima etapa (se o envio estiver
ligado em "Mensagens da esteira"). Para desligar só essa parte no fluxo:
`AVANCAR_ESTEIRA: false` na configuração do nó **Ler mensagem**.

Em 04/12/2026 o fluxo "Agente CS — grupos CDT (7Bee)" do n8n de testes foi
substituído por esta versão (24 nós), ainda desligado e sem credenciais.
