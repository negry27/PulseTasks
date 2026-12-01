# PulseTasks (PWA + GitHub Pages + Supabase)

Sem build, sem npm: o GitHub Pages serve os arquivos direto, igual ao app de orçamentos.

## Instalação (ordem)
1. **Supabase**: crie um projeto novo.
2. **SQL Editor** → cole todo o `supabase/schema.sql` → Run.
3. **Authentication → Sign In / Providers**: desligue **"Allow new users to sign up"** (só o admin cria contas). Em Email, mínimo de senha = 8.
4. **Criar o administrador**: Authentication → Users → *Add user* → e-mail `admin@pulsetasks.app` + sua senha, marcando *Auto Confirm*. Depois, no SQL Editor:
   ```sql
   insert into profiles(id,username,name,role)
   select id,'admin','Administrador','admin' from auth.users where email='admin@pulsetasks.app';
   ```
   (o usuário de login será `admin`; para outro nome, troque nos dois lugares, sempre minúsculo).
5. **Edge Function**: Edge Functions → *Deploy a new function* → nome **exatamente** `admin-users` (o painel sugere nomes aleatórios como `swift-service`; troque) → cole `supabase/functions/admin-users/index.ts`. (Ou CLI: `supabase functions deploy admin-users`.) As chaves secretas já são injetadas pelo Supabase (`SUPABASE_SECRET_KEYS`); não copie para lugar nenhum. **Desmarque "Verify JWT"** ao publicar (ou use `--no-verify-jwt`): com as chaves novas a verificação automática falha, e a própria função já valida o usuário e exige papel admin.
   Se seu usuário do GitHub não for `negry27`, ajuste a origem CORS no topo do arquivo.
6. **config.js**: Project Settings → API → copie o *Project URL* e a chave **Publishable** (`sb_publishable_...`). NUNCA a Secret (`sb_secret_...`).
7. **GitHub**: crie o repositório `negry27/pulsetasks`, envie todos os arquivos na branch `main`. Em Settings → Pages → Source: **GitHub Actions**. O deploy roda a cada push.
8. Abra `https://negry27.github.io/pulsetasks/`. No celular: menu do navegador → *Adicionar à tela inicial*.

## Atualizando uma instalação que já está rodando
1. SQL Editor → rode `supabase/update.sql` (pode rodar mais de uma vez). Em instalação nova, rode `schema.sql` e depois `update.sql`.
2. Substitua os arquivos do repositório pelos novos e faça o commit; o Pages republica sozinho.
3. Antes de usar de verdade: rode `supabase/reset.sql` para zerar tarefas, avisos, XP e auditoria.

## Fluxo de uso
- **Tarefas → + Nova tarefa**: abre uma janelinha só para criar (título, descrição, prioridade, prazo). A tarefa nasce sem responsável.
- **Atribuir** (só admin): lista todas as tarefas ainda não validadas, as sem responsável primeiro. Marque uma ou mais pessoas e salve.
- Admin não recebe tarefas nem XP; só usuários comuns entram no ranking.

## Problemas comuns
- **"Não consegui falar com a função admin-users"** ao criar usuário: a função não foi publicada com o nome exato `admin-users`, ou está com *Verify JWT* ligado. Confira em Edge Functions e republique com Verify JWT desligado.
- **Outra mensagem de erro**: o app agora mostra o texto devolvido pela função; veja também Edge Functions → admin-users → Logs.

## Horário, XP e desempenho
- **Horário:** funcionários só veem tarefas, atribuições, comentários e avisos das 06:00 às 20:00 (Brasília). O admin vê tudo sempre. Dá para mudar em Admin → Horário.
- **20:00:** as tarefas não concluídas e não validadas voltam a "pendente, sem responsável" (agendador a cada 10 min). As concluídas aguardando validação mantêm o responsável. Admin → "Recolher tarefas agora" faz isso na hora.
- **XP = base da prioridade × fator de tempo × fator da nota do admin × sorte (±10%)**
  - Base: baixa 10, média 20, alta 40, urgente 60.
  - Tempo: com estimativa (min) → até 80% do estimado ×1,3; até 100% ×1,15; até 125% ×1,0; até 150% ×0,8; acima ×0,6. Sem estimativa, vale o prazo: no prazo ×1,15; atrasado perde 10% por dia (mínimo ×0,5). Sem os dois, ×1,0. O relógio só conta dentro do horário de trabalho.
  - Nota do admin ao validar (obrigatória): 1 → ×0,4 · 2 → ×0,7 · 3 → ×1,0 · 4 → ×1,2 · 5 → ×1,5.
  - Sorte: sorteio individual entre 0,90 e 1,10.
  - Admin nunca recebe XP nem tarefas.
- **Desempenho:** aba com equipe e pessoas por mês (tarefas, XP, nota média, % no prazo, minutos médios). Admin abre o detalhe de qualquer pessoa; funcionário só o próprio.

## Papéis
- **Admin:** cria tarefas, atribui (1 ou várias pessoas), dá nota, valida, vê desempenho de todos e a atividade.
- **Funcionário:** tela individual. Vê só as tarefas atribuídas a ele (e só das 06:00 às 20:00), **inicia**, ajusta o progresso, comenta/avisa impedimento e **conclui a própria parte**. Não cria tarefa, não vê colegas nem o desempenho deles.
- **Tarefa em equipe:** o status é da tarefa. Ela só vira "concluída" quando todos os responsáveis concluem a parte deles. O painel conta **tarefas**, não funcionários (1 tarefa com 5 pessoas = 1 tarefa; cada um recebe o próprio XP).

## Recursos extras (v6)
- **Devolver para refazer:** o admin devolve uma tarefa concluída com um motivo; ela volta a "em andamento", o progresso zera e a equipe é avisada.
- **Editar tarefa:** título, descrição, prioridade, prazo e tempo estimado (enquanto não validada).
- **Rotinas:** tarefas que se repetem nos dias marcados, já atribuídas. Rotinas de dias anteriores que não foram feitas expiram; as concluídas aguardando validação ficam.
- **Alertas:** o admin recebe aviso de tarefa parada (padrão 120 min sem atividade) e de tarefa não iniciada (padrão 60 min após a abertura). Configurável em Admin.
- **Fotos de comprovação:** até 6 por tarefa e por funcionário, reduzidas no celular (máx. 1280 px, 2 MB). Só o admin e quem enviou veem. Ao excluir a tarefa pelo app, as fotos são apagadas.
- **Cópia de segurança:** uma por dia às 03:00 (guarda 14 dias) + botão "Baixar cópia agora" (JSON). A cópia diária fica no mesmo projeto; baixe uma de vez em quando e guarde fora.
- **Planilha do mês (CSV) e Imprimir/PDF** na aba Desempenho (admin).
- **Sequência de dias:** cada dia seguido com tarefa no prazo dá +5% de XP (máx. +25%); domingo não quebra. Conquistas na tela do funcionário.
- **Trocar a própria senha** na aba Desempenho.
- **Não incluído:** aviso push no celular às 06:00 (precisa de servidor de push e testes em aparelhos).

## Pontos e prêmios (v7)
- **Pontos são separados do XP.** Cada tarefa vale os pontos que o **admin define** (ao criar, editar ou na rotina). Quando o admin valida, **cada responsável recebe exatamente esses pontos** (nota, tempo e sequência não mexem neles; tarefa sem pontos rende 0). O XP continua só para nível e ranking e **não é usado nos prêmios**.
- **Admin** (aba Prêmios): cria prêmios com preço em pontos, estoque (vazio = ilimitado) e limite por funcionário por mês; pausa, edita e exclui; vê os pedidos e marca **Entregue** ou **Recusar** (a recusa devolve os pontos e o estoque). Vê também o saldo de cada funcionário.
- **Funcionário** (aba Prêmios): vê os pontos disponíveis, os prêmios com barra de progresso, resgata quando tem pontos e acompanha os pedidos (pode cancelar enquanto aguardando). Extrato com ganhos e gastos.
- Ao resgatar, o admin recebe um aviso com o nome, o prêmio e o custo; o funcionário é avisado da entrega ou da recusa.
- Em tarefa com vários responsáveis, cada um recebe os pontos completos da tarefa. **Reservados × usados:** ao pedir um prêmio os pontos saem do saldo e ficam *reservados*; quando o admin marca **Entregue**, viram *usados*; se o admin recusar ou o funcionário cancelar, *voltam*. A tela do funcionário mostra Ganhos, Reservados e Usados, e o extrato registra cada movimento. Os pontos de um pedido aguardando ou entregue ficam fora do saldo; não dá para gastar o mesmo ponto duas vezes. Excluir um prêmio mantém o histórico dos pedidos.

## O que fica salvo
Tudo no Supabase: tarefas, atribuições, progresso, comentários, impedimentos, avisos, XP (com nota/tempo/fatores) e atividade. Nada fica só no celular.
No plano Free, confira em Database → Backups se há backup e lembre que projetos sem uso podem ser pausados.

## Regras implementadas
- Login: usuário em minúsculas automático; senha exata (Supabase Auth, hash gerenciado).
- Admin exclusivo cria/desativa usuários e troca senhas (Edge Function).
- Tarefa sem responsável; atribuição posterior a várias pessoas; progresso individual e coletivo.
- Status, prioridade, prazo, comentários, impedimentos (resolvíveis).
- Validação só pelo admin, após "concluída"; validada fica travada; XP automático (10/20/40/60 por prioridade + 10 se no prazo).
- Notificações, relatórios, auditoria (tabela `audit_log`, só o admin lê).

## Segurança (o que protege de verdade)
- RLS em todas as tabelas; `anon` sem acesso a nada; gatilhos impedem não-admin de validar, mudar criador, XP ou papéis.
- Usuário comum só vê tarefas que criou ou em que é responsável. Admin vê tudo.
- Todo texto do banco é escapado no front (XSS) + CSP no `index.html`.
- Chave admin só dentro da Edge Function. Sem dados reais até concluir o checklist.

## Checklist de testes (antes de usar dados reais)
Crie 3 contas: admin, `ana`, `bruno`.
- [ ] Login `ANA` e `ana` funcionam; senha com maiúscula errada falha.
- [ ] Sem login, abrir `https://SEU-PROJETO.supabase.co/rest/v1/tasks` com a chave anon retorna `[]`/401.
- [ ] Ana não vê tarefa de Bruno; admin vê todas.
- [ ] Ana não consegue validar tarefa (erro) nem mudar `role`/`xp` (via console: `sb.from('profiles').update(...)`).
- [ ] Ana não cria usuário (função retorna "Acesso negado").
- [ ] Ana não lê `audit_log` nem notificações de Bruno.
- [ ] Ana não edita título/prazo de tarefa criada por outra pessoa.
- [ ] Tarefa validada não aceita mais alterações; XP creditado uma única vez.
- [ ] Usuário desativado não consegue logar.
- [ ] Cadastro público (signup) está desligado.
- [ ] Nenhum arquivo do repositório contém `service_role`.

## Limitações conhecidas
- Edição de título/descrição/prazo de tarefa existente ainda não tem tela (o banco já protege).
- Sem tempo real: os dados atualizam ao navegar/recarregar.
- Biblioteca do Supabase vem do CDN jsDelivr; offline o app não abre dados (apenas a casca é cacheada).
- Dados do sistema antigo não foram migrados.
