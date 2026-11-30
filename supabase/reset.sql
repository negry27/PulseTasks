-- Zera os dados de uso e mantém usuários, prêmios cadastrados, rotinas e configurações.
-- Rode antes de colocar em produção (ou para recomeçar um período).
delete from redemptions;     -- pedidos de prêmio (senão o saldo de pontos fica negativo)
delete from tasks;           -- apaga atribuições, comentários e fotos (registros) em cascata
delete from notifications;
delete from xp_log;
update profiles set xp = 0;
-- As fotos em si ficam no Storage (bucket "evidencias"): apague pelo painel Storage se quiser.
-- Para apagar também os usuários de teste (mantém só o admin), descomente:
-- delete from auth.users where email <> 'admin@pulsetasks.app';
