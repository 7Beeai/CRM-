-- A coluna CTN saiu da esteira (13/10/2026). O CTN continua como tarefa do card
-- (crm.onboarding_tasks, task_key 'ctn'), exigida para concluir.
-- Cards que estavam na coluna CTN vão para Teste do agente de vendas.
-- O servidor também faz isso sozinho na subida (onboarding.ajustarEtapasAntigas),
-- então rodar este arquivo é opcional e pode ser repetido sem efeito.
update crm.onboardings
   set stage = 'teste_agente', stage_changed_at = now(), updated_at = now()
 where stage = 'ctn';
