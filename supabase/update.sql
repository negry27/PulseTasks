-- Rode UMA vez se você já executou o schema.sql antes desta versão.
-- 1) Admin não pode ser responsável por tarefas  2) Admin nunca recebe XP
drop policy if exists a_ins on task_assignees;
create policy a_ins on task_assignees for insert to authenticated with check (can_manage_task(task_id) and exists(select 1 from profiles where id=user_id and active and role='user'));

create or replace function after_task_update() returns trigger language plpgsql security definer set search_path=public as $$
declare a record; pts int;
begin
  if new.status='concluida' and old.status<>'concluida' then
    insert into notifications(user_id,title,body)
    select id,'Tarefa concluída: validar',new.title from profiles
    where role='admin' and active and id is distinct from auth.uid();
  end if;
  if new.validated and not old.validated then
    pts := case new.priority when 'baixa' then 10 when 'media' then 20 when 'alta' then 40 else 60 end;
    if new.due_date is null or new.completed_at::date <= new.due_date then pts := pts+10; end if;
    for a in select ta.user_id from task_assignees ta join profiles p on p.id=ta.user_id where ta.task_id=new.id and p.role='user' loop
      update profiles set xp=xp+pts where id=a.user_id;
      insert into xp_log(user_id,task_id,xp,reason) values(a.user_id,new.id,pts,'Tarefa validada');
      insert into notifications(user_id,title,body) values(a.user_id,'Tarefa validada','+'||pts||' XP: '||new.title);
    end loop;
  end if;
  return null;
end $$;

-- v2: usuário comum precisa ler de volta a tarefa que acabou de criar
drop policy if exists t_sel on tasks;
create policy t_sel on tasks for select to authenticated using ((created_by=auth.uid() and is_active()) or can_see_task(id));

-- Endurecimento: funções de gatilho não ficam chamáveis pela API; funções futuras nascem fechadas
revoke execute on function public.after_task_update(), public.audit(), public.guard_task(), public.notify_assign(), public.notify_comment(), public.guard_assignee(), public.guard_comment() from public, anon, authenticated;
alter function public.guard_assignee() set search_path = public;
alter function public.guard_comment() set search_path = public;
alter default privileges in schema public revoke execute on functions from public, anon, authenticated;

-- ===================== v3: horário 06-20, XP variável, desempenho, velocidade =====================
create table if not exists public.app_settings(
  id boolean primary key default true check (id),
  open_time time not null default '06:00',
  close_time time not null default '20:00',
  tz text not null default 'America/Sao_Paulo',
  last_recall date,
  check (open_time < close_time));
insert into public.app_settings(id) values (true) on conflict do nothing;
alter table public.app_settings enable row level security;
revoke all on public.app_settings from anon;
grant select, update on public.app_settings to authenticated;
drop policy if exists s_sel on public.app_settings;
drop policy if exists s_upd on public.app_settings;
create policy s_sel on public.app_settings for select to authenticated using (true);
create policy s_upd on public.app_settings for update to authenticated using ((select public.is_admin())) with check ((select public.is_admin()));

alter table public.tasks add column if not exists estimated_minutes int check (estimated_minutes between 5 and 1440);
alter table public.tasks add column if not exists started_at timestamptz;
alter table public.tasks add column if not exists rating int check (rating between 1 and 5);
alter table public.task_assignees add column if not exists assigned_at timestamptz not null default now();
alter table public.xp_log add column if not exists rating int, add column if not exists minutes int, add column if not exists on_time boolean,
  add column if not exists priority text, add column if not exists title text, add column if not exists time_factor numeric,
  add column if not exists quality_factor numeric, add column if not exists luck numeric;

create index if not exists idx_comments_task on public.comments(task_id);
create index if not exists idx_comments_user on public.comments(user_id);
create index if not exists idx_notif_user on public.notifications(user_id, read);
create index if not exists idx_assignees_user on public.task_assignees(user_id);
create index if not exists idx_tasks_created_by on public.tasks(created_by);
create index if not exists idx_tasks_validated_by on public.tasks(validated_by);
create index if not exists idx_tasks_status on public.tasks(status, validated);
create index if not exists idx_xp_task on public.xp_log(task_id);
create index if not exists idx_xp_user_date on public.xp_log(user_id, created_at);
create index if not exists idx_audit_created on public.audit_log(created_at desc);

create or replace function public.work_open() returns boolean language sql stable security definer set search_path=public as
$$ select ((now() at time zone s.tz)::time >= s.open_time and (now() at time zone s.tz)::time < s.close_time) from public.app_settings s limit 1 $$;
create or replace function public.can_manage_task(t uuid) returns boolean language sql stable security definer set search_path=public as
$$ select public.is_admin() or (public.is_active() and public.work_open() and exists(select 1 from public.tasks where id=t and created_by=(select auth.uid()))) $$;
create or replace function public.can_see_task(t uuid) returns boolean language sql stable security definer set search_path=public as
$$ select public.is_admin() or (public.is_active() and public.work_open() and (exists(select 1 from public.tasks where id=t and created_by=(select auth.uid())) or exists(select 1 from public.task_assignees where task_id=t and user_id=(select auth.uid())))) $$;
create or replace function public.my_task_ids() returns setof uuid language sql stable security definer set search_path=public as $$
  select id from public.tasks where created_by=(select auth.uid())
  union select task_id from public.task_assignees where user_id=(select auth.uid()) $$;

drop policy if exists p_sel on public.profiles;
create policy p_sel on public.profiles for select to authenticated using (id=(select auth.uid()) or (select public.is_active()));
drop policy if exists t_sel on public.tasks;
create policy t_sel on public.tasks for select to authenticated using ((select public.is_admin()) or ((select (public.is_active() and public.work_open())) and (created_by=(select auth.uid()) or id in (select public.my_task_ids()))));
drop policy if exists t_ins on public.tasks;
create policy t_ins on public.tasks for insert to authenticated with check ((select public.is_active()) and created_by=(select auth.uid()) and not validated and ((select public.is_admin()) or (select public.work_open())));
drop policy if exists a_sel on public.task_assignees;
create policy a_sel on public.task_assignees for select to authenticated using ((select public.is_admin()) or ((select (public.is_active() and public.work_open())) and (user_id=(select auth.uid()) or task_id in (select public.my_task_ids()))));
drop policy if exists a_upd on public.task_assignees;
create policy a_upd on public.task_assignees for update to authenticated using (user_id=(select auth.uid()) or (select public.is_admin())) with check (user_id=(select auth.uid()) or (select public.is_admin()));
drop policy if exists c_sel on public.comments;
create policy c_sel on public.comments for select to authenticated using ((select public.is_admin()) or ((select (public.is_active() and public.work_open())) and task_id in (select public.my_task_ids())));
drop policy if exists c_ins on public.comments;
create policy c_ins on public.comments for insert to authenticated with check (user_id=(select auth.uid()) and public.can_see_task(task_id));
drop policy if exists c_upd on public.comments;
create policy c_upd on public.comments for update to authenticated using (user_id=(select auth.uid()) or public.can_manage_task(task_id)) with check (user_id=(select auth.uid()) or public.can_manage_task(task_id));
drop policy if exists n_sel on public.notifications;
create policy n_sel on public.notifications for select to authenticated using (user_id=(select auth.uid()) and ((select public.is_admin()) or (select public.work_open())));
drop policy if exists n_upd on public.notifications;
create policy n_upd on public.notifications for update to authenticated using (user_id=(select auth.uid()) and ((select public.is_admin()) or (select public.work_open()))) with check (user_id=(select auth.uid()));
drop policy if exists x_sel on public.xp_log;
create policy x_sel on public.xp_log for select to authenticated using (user_id=(select auth.uid()) or (select public.is_admin()));

create or replace function public.guard_task() returns trigger language plpgsql security definer set search_path=public as $$
declare recall boolean := coalesce(current_setting('app.recall', true),'')='1';
begin
  if old.validated and not recall then raise exception 'Tarefa validada não pode ser alterada'; end if;
  if new.created_by is distinct from old.created_by then raise exception 'Criador não pode mudar'; end if;
  if not recall then new.started_at := old.started_at; end if;
  if not recall and not is_admin() and (new.validated or new.validated_by is not null or new.validated_at is not null or new.rating is distinct from old.rating) then
    raise exception 'Apenas o administrador valida e dá nota às tarefas'; end if;
  if not recall and not (is_admin() or old.created_by=auth.uid()) and
     (new.title is distinct from old.title or new.description is distinct from old.description or new.priority is distinct from old.priority
      or new.due_date is distinct from old.due_date or new.estimated_minutes is distinct from old.estimated_minutes) then
    raise exception 'Sem permissão para editar os dados da tarefa'; end if;
  if new.validated then
    if new.status<>'concluida' then raise exception 'Só tarefas concluídas podem ser validadas'; end if;
    if new.rating is null then raise exception 'Dê uma nota de 1 a 5 para validar'; end if;
    new.validated_by:=auth.uid(); new.validated_at:=now();
  elsif new.rating is not null then raise exception 'A nota só vale junto com a validação'; end if;
  if new.status='andamento' and old.status is distinct from 'andamento' and new.started_at is null then new.started_at:=now(); end if;
  if new.status='concluida' and old.status<>'concluida' then
    new.completed_at:=now();
    if new.started_at is null then new.started_at := coalesce((select min(assigned_at) from task_assignees where task_id=new.id), now()); end if;
  elsif new.status<>'concluida' then new.completed_at:=null; end if;
  return new;
end $$;

create or replace function public.work_minutes(p_start timestamptz, p_end timestamptz) returns numeric language sql stable set search_path=public as
$$ select greatest(0, round(extract(epoch from (p_end - greatest(p_start, (((p_end at time zone s.tz)::date + s.open_time) at time zone s.tz))))/60.0, 1)) from public.app_settings s limit 1 $$;

create or replace function public.after_task_update() returns trigger language plpgsql security definer set search_path=public as $$
declare a record; base int; ratio numeric; tf numeric; qf numeric; lk numeric; mins numeric; pts int; ontime boolean; ldate date; tzn text;
begin
  if new.status='concluida' and old.status<>'concluida' then
    insert into notifications(user_id,title,body)
    select id,'Tarefa concluída: validar',new.title from profiles where role='admin' and active and id is distinct from auth.uid();
  end if;
  if new.validated and not old.validated then
    select s.tz into tzn from app_settings s limit 1;
    base := case new.priority when 'baixa' then 10 when 'media' then 20 when 'alta' then 40 else 60 end;
    mins := work_minutes(new.started_at, new.completed_at);
    ldate := (new.completed_at at time zone tzn)::date;
    if new.estimated_minutes is not null then
      ratio := mins / new.estimated_minutes;
      tf := case when ratio<=0.8 then 1.3 when ratio<=1.0 then 1.15 when ratio<=1.25 then 1.0 when ratio<=1.5 then 0.8 else 0.6 end;
      ontime := ratio<=1.0;
    elsif new.due_date is not null then
      ontime := ldate<=new.due_date;
      tf := case when ontime then 1.15 else greatest(0.5, 1.0 - 0.1*(ldate-new.due_date)) end;
    else tf := 1.0; ontime := true; end if;
    qf := case new.rating when 1 then 0.4 when 2 then 0.7 when 3 then 1.0 when 4 then 1.2 else 1.5 end;
    for a in select ta.user_id from task_assignees ta join profiles p on p.id=ta.user_id where ta.task_id=new.id and p.role='user' loop
      lk := round((0.9 + random()*0.2)::numeric, 2);
      pts := greatest(1, round(base*tf*qf*lk)::int);
      update profiles set xp=xp+pts where id=a.user_id;
      insert into xp_log(user_id,task_id,xp,reason,rating,minutes,on_time,priority,title,time_factor,quality_factor,luck)
        values(a.user_id,new.id,pts,'Tarefa validada',new.rating,round(mins)::int,ontime,new.priority,new.title,tf,qf,lk);
      insert into notifications(user_id,title,body) values(a.user_id,'Tarefa validada','+'||pts||' XP (nota '||new.rating||'/5): '||new.title);
    end loop;
  end if;
  return null;
end $$;

create or replace function public.recall_tasks() returns int language plpgsql security definer set search_path=public as $$
declare n int;
begin
  perform set_config('app.recall','1',true);
  with t as (select id from tasks where not validated and status<>'concluida' and exists(select 1 from task_assignees where task_id=tasks.id)),
       d as (delete from task_assignees where task_id in (select id from t) returning task_id)
  update tasks set status='pendente', started_at=null where id in (select id from t);
  get diagnostics n = row_count;
  insert into audit_log(actor,table_name,op,new_data) values(null,'tasks','RECALL',jsonb_build_object('recolhidas',n));
  return n;
end $$;
create or replace function public.recall_if_due() returns int language plpgsql security definer set search_path=public as $$
declare s record; loc timestamp; n int := 0;
begin
  select * into s from app_settings limit 1;
  loc := now() at time zone s.tz;
  if (loc::time >= s.close_time and (s.last_recall is null or s.last_recall < loc::date))
     or (loc::time < s.open_time and (s.last_recall is null or s.last_recall < loc::date - 1)) then
    n := recall_tasks();
    update app_settings set last_recall = case when loc::time >= s.close_time then loc::date else loc::date - 1 end where id;
  end if;
  return n;
end $$;
create or replace function public.recall_now() returns int language plpgsql security definer set search_path=public as $$
begin
  if not public.is_admin() then raise exception 'Apenas o administrador'; end if;
  return public.recall_tasks();
end $$;
create or replace function public.tick() returns int language sql security definer set search_path=public as $$ select public.recall_if_due() $$;

create or replace function public.team_month(p_month date)
returns table(uid uuid, nome text, tarefas int, xp_mes int, nota_media numeric, minutos_medios numeric, no_prazo int)
language sql stable security definer set search_path=public as $$
  select p.id, p.name, count(x.id)::int, coalesce(sum(x.xp),0)::int, round(avg(x.rating),1), round(avg(x.minutes),0), (count(*) filter (where x.on_time))::int
  from profiles p
  left join xp_log x on x.user_id=p.id
    and (x.created_at at time zone (select tz from app_settings limit 1))::date >= date_trunc('month',p_month)::date
    and (x.created_at at time zone (select tz from app_settings limit 1))::date < (date_trunc('month',p_month)+interval '1 month')::date
  where p.role='user' and p.active and public.is_active()
  group by p.id, p.name order by 4 desc, 2 $$;

-- permissões das funções: nada exposto a visitantes; internas só para o banco
alter default privileges revoke execute on functions from public;
revoke execute on function public.work_open(), public.recall_now(), public.tick(), public.team_month(date), public.my_task_ids(),
  public.recall_tasks(), public.recall_if_due(), public.work_minutes(timestamptz,timestamptz) from public, anon;
revoke execute on function public.recall_tasks(), public.recall_if_due(), public.work_minutes(timestamptz,timestamptz) from authenticated;
grant execute on function public.work_open(), public.can_manage_task(uuid), public.can_see_task(uuid), public.my_task_ids(),
  public.recall_now(), public.tick(), public.team_month(date) to authenticated;

-- agendador: confere a cada 10 min se já passou da hora de fechar e recolhe as tarefas (pg_cron)
create extension if not exists pg_cron;
select cron.unschedule(jobid) from cron.job where jobname='pulsetasks-recall';
select cron.schedule('pulsetasks-recall', '*/10 * * * *', 'select public.recall_if_due()');

-- ===================== v4: funcionário individual; só o admin cria/atribui =====================
create or replace function public.can_manage_task(t uuid) returns boolean language sql stable security definer set search_path=public as $$ select public.is_admin() $$;
drop policy if exists t_ins on public.tasks;
create policy t_ins on public.tasks for insert to authenticated with check ((select public.is_admin()) and created_by=(select auth.uid()) and not validated);
drop policy if exists p_sel on public.profiles;
create policy p_sel on public.profiles for select to authenticated using ((select public.is_admin()) or id=(select auth.uid()) or role='admin');
drop policy if exists a_sel on public.task_assignees;
create policy a_sel on public.task_assignees for select to authenticated using ((select public.is_admin()) or ((select (public.is_active() and public.work_open())) and user_id=(select auth.uid())));
drop policy if exists c_sel on public.comments;
create policy c_sel on public.comments for select to authenticated using ((select public.is_admin()) or ((select (public.is_active() and public.work_open())) and task_id in (select public.my_task_ids()) and (user_id=(select auth.uid()) or exists(select 1 from public.profiles p where p.id=user_id and p.role='admin'))));

create or replace function public.team_month(p_month date)
returns table(uid uuid, nome text, tarefas int, xp_mes int, nota_media numeric, minutos_medios numeric, no_prazo int)
language sql stable security definer set search_path=public as $$
  select p.id, p.name, count(x.id)::int, coalesce(sum(x.xp),0)::int, round(avg(x.rating),1), round(avg(x.minutes),0), (count(*) filter (where x.on_time))::int
  from profiles p
  left join xp_log x on x.user_id=p.id
    and (x.created_at at time zone (select tz from app_settings limit 1))::date >= date_trunc('month',p_month)::date
    and (x.created_at at time zone (select tz from app_settings limit 1))::date < (date_trunc('month',p_month)+interval '1 month')::date
  where p.role='user' and p.active and public.is_active() and (public.is_admin() or p.id=(select auth.uid()))
  group by p.id, p.name order by 4 desc, 2 $$;

create or replace function public.guard_status() returns trigger language plpgsql security definer set search_path=public as $$
begin
  if coalesce(current_setting('app.recall', true),'')='1' or is_admin() or new.status is not distinct from old.status then return new; end if;
  if (old.status='pendente' and new.status='andamento') or (old.status='andamento' and new.status in ('bloqueada','concluida'))
     or (old.status='bloqueada' and new.status in ('andamento','concluida')) or (old.status='concluida' and new.status='andamento') then return new; end if;
  raise exception 'Mudança de status não permitida';
end $$;
drop trigger if exists b_status on public.tasks;
create trigger b_status before update on public.tasks for each row execute function public.guard_status();
revoke execute on function public.guard_status() from public, anon, authenticated;

-- ===================== v5: tarefa em equipe só conclui quando todos terminam =====================
create or replace function public.auto_conclude() returns trigger language plpgsql security definer set search_path=public as $$
begin
  if new.progress=100 and old.progress<100 and not exists(select 1 from task_assignees where task_id=new.task_id and progress<100) then
    update tasks set status='concluida' where id=new.task_id and status in ('andamento','bloqueada');
  end if;
  return null;
end $$;
drop trigger if exists z_conclude on public.task_assignees;
create trigger z_conclude after update of progress on public.task_assignees for each row execute function public.auto_conclude();
revoke execute on function public.auto_conclude() from public, anon, authenticated;

-- ===================== v6: devolver, rotinas, alertas, fotos, backup, sequência =====================
alter table public.app_settings add column if not exists stall_minutes int not null default 120 check (stall_minutes between 15 and 1440);
alter table public.app_settings add column if not exists idle_start_minutes int not null default 60 check (idle_start_minutes between 10 and 600);

create table if not exists public.routines(
  id uuid primary key default gen_random_uuid(),
  title text not null check (char_length(title) between 1 and 140),
  description text check (char_length(description) <= 2000),
  priority text not null default 'media' check (priority in ('baixa','media','alta','urgente')),
  estimated_minutes int check (estimated_minutes between 5 and 1440),
  weekdays int[] not null default '{1,2,3,4,5,6}' check (weekdays <@ array[0,1,2,3,4,5,6]),
  assignees uuid[] not null default '{}',
  active boolean not null default true,
  created_by uuid not null default auth.uid() references public.profiles(id),
  created_at timestamptz not null default now());

alter table public.tasks add column if not exists returned_count int not null default 0;
alter table public.tasks add column if not exists last_activity timestamptz not null default now();
alter table public.tasks add column if not exists alerted_on date;
alter table public.tasks add column if not exists routine_id uuid references public.routines(id) on delete set null;
alter table public.tasks add column if not exists routine_date date;
create unique index if not exists uq_routine_day on public.tasks(routine_id, routine_date) where routine_id is not null;
create index if not exists idx_tasks_routine on public.tasks(routine_id);
alter table public.xp_log add column if not exists streak int;
alter table public.xp_log add column if not exists streak_factor numeric;

create table if not exists public.task_files(
  id uuid primary key default gen_random_uuid(),
  task_id uuid not null references public.tasks(id) on delete cascade,
  user_id uuid not null default auth.uid() references public.profiles(id) on delete cascade,
  path text not null,
  created_at timestamptz not null default now());
create index if not exists idx_files_task on public.task_files(task_id);
create index if not exists idx_files_user on public.task_files(user_id);

create table if not exists public.backups(
  id bigint generated always as identity primary key,
  taken_at timestamptz not null default now(),
  size_kb int,
  data jsonb not null);

alter table public.routines enable row level security;
alter table public.task_files enable row level security;
alter table public.backups enable row level security;
revoke all on public.routines, public.task_files, public.backups from anon;
grant select, insert, update, delete on public.routines, public.task_files to authenticated;
grant select on public.backups to authenticated;
drop policy if exists r_all on public.routines;
create policy r_all on public.routines for all to authenticated using ((select public.is_admin())) with check ((select public.is_admin()));
drop policy if exists f_sel on public.task_files;
create policy f_sel on public.task_files for select to authenticated using ((select public.is_admin()) or (user_id=(select auth.uid()) and (select public.work_open())));
drop policy if exists f_ins on public.task_files;
create policy f_ins on public.task_files for insert to authenticated with check (user_id=(select auth.uid()) and (select public.work_open()) and task_id in (select public.my_task_ids()));
drop policy if exists f_del on public.task_files;
create policy f_del on public.task_files for delete to authenticated using ((select public.is_admin()));
drop policy if exists b_sel on public.backups;
create policy b_sel on public.backups for select to authenticated using ((select public.is_admin()));
drop trigger if exists zz_audit on public.routines;
create trigger zz_audit after insert or update or delete on public.routines for each row execute function public.audit();

create or replace function public.guard_files() returns trigger language plpgsql security definer set search_path=public as $$
begin
  if (select count(*) from task_files where task_id=new.task_id and user_id=new.user_id) >= 6 then raise exception 'Máximo de 6 fotos por tarefa'; end if;
  if split_part(new.path,'/',1) <> new.task_id::text then raise exception 'Caminho da foto inválido'; end if;
  return new;
end $$;
drop trigger if exists a_files on public.task_files;
create trigger a_files before insert on public.task_files for each row execute function public.guard_files();

create or replace function public.user_streak(p_user uuid, p_upto date) returns int language plpgsql stable security definer set search_path=public as $$
declare d date := p_upto; n int := 0; tzn text; hit boolean;
begin
  select tz into tzn from app_settings limit 1;
  while n < 60 loop
    if extract(dow from d)=0 then d := d-1; continue; end if;   -- domingo não quebra a sequência
    select exists(select 1 from xp_log where user_id=p_user and on_time and (created_at at time zone tzn)::date = d) into hit;
    exit when not hit;
    n := n+1; d := d-1;
  end loop;
  return n;
end $$;
create or replace function public.my_streak() returns int language sql stable security definer set search_path=public as $$
  select case when exists(select 1 from xp_log x, app_settings s where x.user_id=(select auth.uid()) and x.on_time and (x.created_at at time zone s.tz)::date=(now() at time zone s.tz)::date)
    then public.user_streak((select auth.uid()), (now() at time zone (select tz from app_settings limit 1))::date)
    else public.user_streak((select auth.uid()), (now() at time zone (select tz from app_settings limit 1))::date - 1) end $$;

create or replace function public.guard_task() returns trigger language plpgsql security definer set search_path=public as $$
declare recall boolean := coalesce(current_setting('app.recall', true),'')='1';
begin
  if old.validated and not recall then raise exception 'Tarefa validada não pode ser alterada'; end if;
  if new.created_by is distinct from old.created_by then raise exception 'Criador não pode mudar'; end if;
  if not recall then new.started_at := old.started_at; new.last_activity := now(); end if;
  if not recall and not is_admin() then
    if new.validated or new.validated_by is not null or new.validated_at is not null or new.rating is distinct from old.rating then
      raise exception 'Apenas o administrador valida e dá nota às tarefas'; end if;
    if new.title is distinct from old.title or new.description is distinct from old.description or new.priority is distinct from old.priority
       or new.due_date is distinct from old.due_date or new.estimated_minutes is distinct from old.estimated_minutes
       or new.returned_count is distinct from old.returned_count or new.routine_id is distinct from old.routine_id
       or new.routine_date is distinct from old.routine_date or new.alerted_on is distinct from old.alerted_on then
      raise exception 'Sem permissão para editar os dados da tarefa'; end if;
  end if;
  if new.validated then
    if new.status<>'concluida' then raise exception 'Só tarefas concluídas podem ser validadas'; end if;
    if new.rating is null then raise exception 'Dê uma nota de 1 a 5 para validar'; end if;
    new.validated_by:=auth.uid(); new.validated_at:=now();
  elsif new.rating is not null then raise exception 'A nota só vale junto com a validação'; end if;
  if new.status='andamento' and old.status is distinct from 'andamento' and new.started_at is null then new.started_at:=now(); end if;
  if new.status='concluida' and old.status<>'concluida' then
    new.completed_at:=now();
    if new.started_at is null then new.started_at := coalesce((select min(assigned_at) from task_assignees where task_id=new.id), now()); end if;
  elsif new.status<>'concluida' then new.completed_at:=null; end if;
  return new;
end $$;

create or replace function public.notify_comment() returns trigger language plpgsql security definer set search_path=public as $$
begin
  update tasks set last_activity=now() where id=new.task_id and not validated and status<>'concluida';
  if coalesce(current_setting('app.silent', true),'')='1' then return null; end if;
  insert into notifications(user_id,title,body)
  select u, case when new.is_blocker then 'Novo impedimento' else 'Novo comentário' end, (select title from tasks where id=new.task_id)
  from (select created_by u from tasks where id=new.task_id union select user_id from task_assignees where task_id=new.task_id) s
  where u<>new.user_id;
  return null;
end $$;

create or replace function public.auto_conclude() returns trigger language plpgsql security definer set search_path=public as $$
begin
  if new.progress is distinct from old.progress then
    update tasks set last_activity=now() where id=new.task_id and not validated and status in ('pendente','andamento','bloqueada');
  end if;
  if new.progress=100 and old.progress<100 and not exists(select 1 from task_assignees where task_id=new.task_id and progress<100) then
    update tasks set status='concluida' where id=new.task_id and status in ('andamento','bloqueada');
  end if;
  return null;
end $$;

create or replace function public.after_task_update() returns trigger language plpgsql security definer set search_path=public as $$
declare a record; base int; ratio numeric; tf numeric; qf numeric; lk numeric; sf numeric; sp int; mins numeric; pts int; ontime boolean; ldate date; vdate date; tzn text;
begin
  if new.status='concluida' and old.status<>'concluida' then
    insert into notifications(user_id,title,body)
    select id,'Tarefa concluída: validar',new.title from profiles where role='admin' and active and id is distinct from auth.uid();
  end if;
  if new.validated and not old.validated then
    select s.tz into tzn from app_settings s limit 1;
    base := case new.priority when 'baixa' then 10 when 'media' then 20 when 'alta' then 40 else 60 end;
    mins := work_minutes(new.started_at, new.completed_at);
    ldate := (new.completed_at at time zone tzn)::date;
    vdate := (now() at time zone tzn)::date;
    if new.estimated_minutes is not null then
      ratio := mins / new.estimated_minutes;
      tf := case when ratio<=0.8 then 1.3 when ratio<=1.0 then 1.15 when ratio<=1.25 then 1.0 when ratio<=1.5 then 0.8 else 0.6 end;
      ontime := ratio<=1.0;
    elsif new.due_date is not null then
      ontime := ldate<=new.due_date;
      tf := case when ontime then 1.15 else greatest(0.5, 1.0 - 0.1*(ldate-new.due_date)) end;
    else tf := 1.0; ontime := true; end if;
    qf := case new.rating when 1 then 0.4 when 2 then 0.7 when 3 then 1.0 when 4 then 1.2 else 1.5 end;
    for a in select ta.user_id from task_assignees ta join profiles p on p.id=ta.user_id where ta.task_id=new.id and p.role='user' loop
      lk := round((0.9 + random()*0.2)::numeric, 2);
      sp := user_streak(a.user_id, vdate - 1);
      sf := 1 + least(0.25, 0.05*sp);
      pts := greatest(1, round(base*tf*qf*lk*sf)::int);
      update profiles set xp=xp+pts where id=a.user_id;
      insert into xp_log(user_id,task_id,xp,reason,rating,minutes,on_time,priority,title,time_factor,quality_factor,luck,streak,streak_factor)
        values(a.user_id,new.id,pts,'Tarefa validada',new.rating,round(mins)::int,ontime,new.priority,new.title,tf,qf,lk,sp,sf);
      insert into notifications(user_id,title,body) values(a.user_id,'Tarefa validada','+'||pts||' XP (nota '||new.rating||'/5): '||new.title||case when sp>0 then ' · sequência de '||sp||' dia(s)' else '' end);
    end loop;
  end if;
  return null;
end $$;

create or replace function public.return_task(p_task uuid, p_reason text) returns void language plpgsql security definer set search_path=public as $$
declare t record;
begin
  if not public.is_admin() then raise exception 'Apenas o administrador'; end if;
  if coalesce(trim(p_reason),'')='' then raise exception 'Explique o motivo da devolução'; end if;
  select * into t from tasks where id=p_task;
  if not found or t.validated or t.status<>'concluida' then raise exception 'Só dá para devolver tarefa concluída e ainda não validada'; end if;
  update task_assignees set progress=0 where task_id=p_task;
  update tasks set status='andamento', returned_count=returned_count+1 where id=p_task;
  perform set_config('app.silent','1',true);
  insert into comments(task_id,user_id,body) values(p_task,auth.uid(),'↩ Devolvida para refazer: '||left(trim(p_reason),900));
  perform set_config('app.silent','',true);
  insert into notifications(user_id,title,body) select user_id,'Tarefa devolvida',t.title||': '||left(trim(p_reason),200) from task_assignees where task_id=p_task;
end $$;

create or replace function public.spawn_routines() returns int language plpgsql security definer set search_path=public as $$
declare s record; d date; r record; tid uuid; n int := 0; u uuid;
begin
  select * into s from app_settings limit 1;
  d := (now() at time zone s.tz)::date;
  delete from tasks where routine_id is not null and routine_date < d and not validated and status<>'concluida';   -- rotina de dias anteriores que não foi feita expira
  for r in select * from routines where active and extract(dow from d)::int = any(weekdays) loop
    tid := null;
    insert into tasks(title,description,priority,estimated_minutes,created_by,routine_id,routine_date)
      values(r.title,r.description,r.priority,r.estimated_minutes,r.created_by,r.id,d)
      on conflict (routine_id, routine_date) where routine_id is not null do nothing
      returning id into tid;
    if tid is not null then
      foreach u in array r.assignees loop
        insert into task_assignees(task_id,user_id) select tid,u where exists(select 1 from profiles where id=u and active and role='user');
      end loop;
      n := n+1;
    end if;
  end loop;
  return n;
end $$;

create or replace function public.stall_alerts() returns int language plpgsql security definer set search_path=public as $$
declare s record; d date; r record; n int := 0; names text; openat timestamptz;
begin
  if not public.work_open() then return 0; end if;
  select * into s from app_settings limit 1;
  d := (now() at time zone s.tz)::date;
  openat := ((d + s.open_time) at time zone s.tz);
  perform set_config('app.recall','1',true);   -- atualização do sistema: não conta como atividade
  for r in select t.id, t.title, t.status, t.last_activity, (select min(assigned_at) from task_assignees where task_id=t.id) as since
           from tasks t where not t.validated and t.status in ('pendente','andamento')
             and exists(select 1 from task_assignees where task_id=t.id) and (t.alerted_on is null or t.alerted_on < d) loop
    if (r.status='andamento' and r.last_activity < now() - make_interval(mins => s.stall_minutes))
       or (r.status='pendente' and now() >= greatest(r.since, openat) + make_interval(mins => s.idle_start_minutes)) then
      select string_agg(p.name, ', ' order by p.name) into names from task_assignees a join profiles p on p.id=a.user_id where a.task_id=r.id;
      insert into notifications(user_id,title,body)
        select id, case when r.status='andamento' then 'Tarefa parada' else 'Tarefa não iniciada' end, r.title||' — '||coalesce(names,'') from profiles where role='admin' and active;
      update tasks set alerted_on=d where id=r.id;
      n := n+1;
    end if;
  end loop;
  perform set_config('app.recall','',true);
  return n;
end $$;

create or replace function public.take_backup() returns bigint language plpgsql security definer set search_path=public as $$
declare j jsonb; bid bigint;
begin
  j := jsonb_build_object('gerado_em', now(),
    'profiles', (select coalesce(jsonb_agg(to_jsonb(x)),'[]'::jsonb) from profiles x),
    'tasks', (select coalesce(jsonb_agg(to_jsonb(x)),'[]'::jsonb) from tasks x),
    'task_assignees', (select coalesce(jsonb_agg(to_jsonb(x)),'[]'::jsonb) from task_assignees x),
    'comments', (select coalesce(jsonb_agg(to_jsonb(x)),'[]'::jsonb) from comments x),
    'xp_log', (select coalesce(jsonb_agg(to_jsonb(x)),'[]'::jsonb) from xp_log x),
    'routines', (select coalesce(jsonb_agg(to_jsonb(x)),'[]'::jsonb) from routines x),
    'task_files', (select coalesce(jsonb_agg(to_jsonb(x)),'[]'::jsonb) from task_files x),
    'app_settings', (select to_jsonb(x) from app_settings x limit 1));
  insert into backups(size_kb, data) values (length(j::text)/1024, j) returning id into bid;
  delete from backups where taken_at < now() - interval '14 days';
  return bid;
end $$;
create or replace function public.backup_now() returns bigint language plpgsql security definer set search_path=public as $$
begin
  if not public.is_admin() then raise exception 'Apenas o administrador'; end if;
  return public.take_backup();
end $$;

create or replace function public.tick() returns int language sql security definer set search_path=public as $$ select public.recall_if_due() + public.spawn_routines() $$;

revoke execute on function public.guard_files(), public.user_streak(uuid,date), public.my_streak(), public.return_task(uuid,text), public.spawn_routines(), public.stall_alerts(), public.take_backup(), public.backup_now() from public, anon, authenticated;
grant execute on function public.my_streak(), public.return_task(uuid,text), public.backup_now() to authenticated;

insert into storage.buckets(id, name, public, file_size_limit, allowed_mime_types)
  values ('evidencias','evidencias', false, 2097152, array['image/jpeg','image/png','image/webp'])
  on conflict (id) do update set file_size_limit=excluded.file_size_limit, allowed_mime_types=excluded.allowed_mime_types, public=false;
drop policy if exists ev_ins on storage.objects;
create policy ev_ins on storage.objects for insert to authenticated with check (bucket_id='evidencias' and (select public.work_open()) and (storage.foldername(name))[1] in (select x::text from public.my_task_ids() x));
drop policy if exists ev_sel on storage.objects;
create policy ev_sel on storage.objects for select to authenticated using (bucket_id='evidencias' and ((select public.is_admin()) or owner_id=(select auth.uid())::text));
drop policy if exists ev_del on storage.objects;
create policy ev_del on storage.objects for delete to authenticated using (bucket_id='evidencias' and (select public.is_admin()));

select cron.unschedule(jobid) from cron.job where jobname in ('pulsetasks-routines','pulsetasks-alerts','pulsetasks-backup');
select cron.schedule('pulsetasks-routines', '*/10 * * * *', 'select public.spawn_routines()');
select cron.schedule('pulsetasks-alerts', '*/10 * * * *', 'select public.stall_alerts()');
select cron.schedule('pulsetasks-backup', '0 6 * * *', 'select public.take_backup()');

-- ===================== v7: pontos e prêmios =====================
create table if not exists public.rewards(
  id uuid primary key default gen_random_uuid(),
  title text not null check (char_length(title) between 1 and 100),
  description text check (char_length(description) <= 500),
  cost int not null check (cost between 1 and 1000000),
  stock int check (stock >= 0),
  monthly_limit int check (monthly_limit between 1 and 31),
  active boolean not null default true,
  created_by uuid default auth.uid() references public.profiles(id),
  created_at timestamptz not null default now());
create table if not exists public.redemptions(
  id uuid primary key default gen_random_uuid(),
  reward_id uuid references public.rewards(id) on delete set null,
  reward_title text not null,
  user_id uuid not null references public.profiles(id) on delete cascade,
  cost int not null,
  status text not null default 'pendente' check (status in ('pendente','entregue','recusado','cancelado')),
  created_at timestamptz not null default now(),
  decided_at timestamptz,
  decided_by uuid references public.profiles(id),
  note text);
create index if not exists idx_red_user on public.redemptions(user_id, status);
create index if not exists idx_red_status on public.redemptions(status);
create index if not exists idx_red_reward on public.redemptions(reward_id);
create index if not exists idx_red_decided_by on public.redemptions(decided_by);
create index if not exists idx_rewards_created_by on public.rewards(created_by);

alter table public.rewards enable row level security;
alter table public.redemptions enable row level security;
revoke all on public.rewards, public.redemptions from anon;
revoke all on public.redemptions from authenticated;
grant select on public.redemptions to authenticated;
grant select, insert, update, delete on public.rewards to authenticated;
drop policy if exists rw_sel on public.rewards;
create policy rw_sel on public.rewards for select to authenticated using (active or (select public.is_admin()));
drop policy if exists rw_ins on public.rewards;
create policy rw_ins on public.rewards for insert to authenticated with check ((select public.is_admin()));
drop policy if exists rw_upd on public.rewards;
create policy rw_upd on public.rewards for update to authenticated using ((select public.is_admin())) with check ((select public.is_admin()));
drop policy if exists rw_del on public.rewards;
create policy rw_del on public.rewards for delete to authenticated using ((select public.is_admin()));
drop policy if exists rd_sel on public.redemptions;
create policy rd_sel on public.redemptions for select to authenticated using (user_id=(select auth.uid()) or (select public.is_admin()));
drop trigger if exists zz_audit on public.rewards;
create trigger zz_audit after insert or update or delete on public.rewards for each row execute function public.audit();
drop trigger if exists zz_audit on public.redemptions;
create trigger zz_audit after insert or update on public.redemptions for each row execute function public.audit();

create or replace function public.points_balance(p_user uuid) returns int language sql stable security definer set search_path=public as $$
  select coalesce((select xp from profiles where id=p_user),0)
       - coalesce((select sum(cost) from redemptions where user_id=p_user and status in ('pendente','entregue')),0)::int $$;
create or replace function public.my_points() returns int language sql stable security definer set search_path=public as $$
  select public.points_balance((select auth.uid())) $$;

create or replace function public.redeem_reward(p_reward uuid) returns uuid language plpgsql security definer set search_path=public as $$
declare uid uuid := auth.uid(); r record; bal int; used int; rid uuid; tzn text; nm text;
begin
  if uid is null or not exists(select 1 from profiles where id=uid and active and role='user') then raise exception 'Apenas funcionários ativos podem resgatar prêmios'; end if;
  perform 1 from profiles where id=uid for update;   -- trava: não dá para gastar o mesmo ponto duas vezes
  select * into r from rewards where id=p_reward for update;
  if not found or not r.active then raise exception 'Prêmio indisponível'; end if;
  if r.stock is not null and r.stock < 1 then raise exception 'Prêmio esgotado'; end if;
  bal := points_balance(uid);
  if bal < r.cost then raise exception 'Pontos insuficientes (você tem %, precisa de %)', bal, r.cost; end if;
  if r.monthly_limit is not null then
    select tz into tzn from app_settings limit 1;
    select count(*) into used from redemptions where user_id=uid and reward_id=r.id and status in ('pendente','entregue')
      and (created_at at time zone tzn) >= date_trunc('month', now() at time zone tzn);
    if used >= r.monthly_limit then raise exception 'Limite mensal deste prêmio atingido'; end if;
  end if;
  insert into redemptions(reward_id, reward_title, user_id, cost) values (r.id, r.title, uid, r.cost) returning id into rid;
  if r.stock is not null then update rewards set stock = stock - 1 where id = r.id; end if;
  select name into nm from profiles where id=uid;
  insert into notifications(user_id,title,body) select id, 'Pedido de prêmio', nm||' quer: '||r.title||' ('||r.cost||' pontos)' from profiles where role='admin' and active;
  return rid;
end $$;

create or replace function public.cancel_redemption(p_id uuid) returns void language plpgsql security definer set search_path=public as $$
declare x record;
begin
  select * into x from redemptions where id=p_id for update;
  if not found or x.user_id <> auth.uid() then raise exception 'Pedido não encontrado'; end if;
  if x.status <> 'pendente' then raise exception 'Só dá para cancelar pedido que ainda está aguardando'; end if;
  update redemptions set status='cancelado', decided_at=now() where id=p_id;
  if x.reward_id is not null then update rewards set stock = stock + 1 where id = x.reward_id and stock is not null; end if;
end $$;

create or replace function public.decide_redemption(p_id uuid, p_status text, p_note text) returns void language plpgsql security definer set search_path=public as $$
declare x record;
begin
  if not public.is_admin() then raise exception 'Apenas o administrador'; end if;
  if p_status not in ('entregue','recusado') then raise exception 'Decisão inválida'; end if;
  select * into x from redemptions where id=p_id for update;
  if not found or x.status <> 'pendente' then raise exception 'Este pedido já foi decidido ou não existe'; end if;
  update redemptions set status=p_status, decided_at=now(), decided_by=auth.uid(), note=nullif(left(trim(coalesce(p_note,'')),300),'') where id=p_id;
  if p_status='recusado' and x.reward_id is not null then update rewards set stock = stock + 1 where id = x.reward_id and stock is not null; end if;
  insert into notifications(user_id,title,body) values (x.user_id,
    case when p_status='entregue' then 'Prêmio entregue' else 'Pedido recusado' end,
    x.reward_title||case when nullif(trim(coalesce(p_note,'')),'') is not null then ' — '||left(trim(p_note),200) else '' end);
end $$;

create or replace function public.take_backup() returns bigint language plpgsql security definer set search_path=public as $$
declare j jsonb; bid bigint;
begin
  j := jsonb_build_object('gerado_em', now(),
    'profiles', (select coalesce(jsonb_agg(to_jsonb(x)),'[]'::jsonb) from profiles x),
    'tasks', (select coalesce(jsonb_agg(to_jsonb(x)),'[]'::jsonb) from tasks x),
    'task_assignees', (select coalesce(jsonb_agg(to_jsonb(x)),'[]'::jsonb) from task_assignees x),
    'comments', (select coalesce(jsonb_agg(to_jsonb(x)),'[]'::jsonb) from comments x),
    'xp_log', (select coalesce(jsonb_agg(to_jsonb(x)),'[]'::jsonb) from xp_log x),
    'routines', (select coalesce(jsonb_agg(to_jsonb(x)),'[]'::jsonb) from routines x),
    'task_files', (select coalesce(jsonb_agg(to_jsonb(x)),'[]'::jsonb) from task_files x),
    'rewards', (select coalesce(jsonb_agg(to_jsonb(x)),'[]'::jsonb) from rewards x),
    'redemptions', (select coalesce(jsonb_agg(to_jsonb(x)),'[]'::jsonb) from redemptions x),
    'app_settings', (select to_jsonb(x) from app_settings x limit 1));
  insert into backups(size_kb, data) values (length(j::text)/1024, j) returning id into bid;
  delete from backups where taken_at < now() - interval '14 days';
  return bid;
end $$;

revoke execute on function public.points_balance(uuid), public.my_points(), public.redeem_reward(uuid), public.cancel_redemption(uuid), public.decide_redemption(uuid,text,text) from public, anon, authenticated;
grant execute on function public.my_points(), public.redeem_reward(uuid), public.cancel_redemption(uuid), public.decide_redemption(uuid,text,text) to authenticated;

-- ===================== v8: pontos separados do XP; cada tarefa vale os pontos definidos pelo admin =====================
alter table public.tasks add column if not exists points int not null default 0 check (points between 0 and 100000);
alter table public.routines add column if not exists points int not null default 0 check (points between 0 and 100000);
alter table public.xp_log add column if not exists points int not null default 0;

create or replace function public.guard_points() returns trigger language plpgsql security definer set search_path=public as $$
begin
  if new.points is distinct from old.points and coalesce(current_setting('app.recall', true),'')<>'1' and not is_admin() then
    raise exception 'Apenas o administrador define os pontos da tarefa';
  end if;
  return new;
end $$;
drop trigger if exists a_points on public.tasks;
create trigger a_points before update on public.tasks for each row execute function public.guard_points();

create or replace function public.copy_routine_points() returns trigger language plpgsql security definer set search_path=public as $$
begin
  if new.routine_id is not null and new.points = 0 then new.points := coalesce((select points from routines where id=new.routine_id),0); end if;
  return new;
end $$;
drop trigger if exists a_routine_points on public.tasks;
create trigger a_routine_points before insert on public.tasks for each row execute function public.copy_routine_points();

create or replace function public.points_balance(p_user uuid) returns int language sql stable security definer set search_path=public as $$
  select coalesce((select sum(points) from xp_log where user_id=p_user),0)::int
       - coalesce((select sum(cost) from redemptions where user_id=p_user and status in ('pendente','entregue')),0)::int $$;

create or replace function public.after_task_update() returns trigger language plpgsql security definer set search_path=public as $$
declare a record; base int; ratio numeric; tf numeric; qf numeric; lk numeric; sf numeric; sp int; mins numeric; pts int; ontime boolean; ldate date; vdate date; tzn text;
begin
  if new.status='concluida' and old.status<>'concluida' then
    insert into notifications(user_id,title,body)
    select id,'Tarefa concluída: validar',new.title from profiles where role='admin' and active and id is distinct from auth.uid();
  end if;
  if new.validated and not old.validated then
    select s.tz into tzn from app_settings s limit 1;
    base := case new.priority when 'baixa' then 10 when 'media' then 20 when 'alta' then 40 else 60 end;
    mins := work_minutes(new.started_at, new.completed_at);
    ldate := (new.completed_at at time zone tzn)::date;
    vdate := (now() at time zone tzn)::date;
    if new.estimated_minutes is not null then
      ratio := mins / new.estimated_minutes;
      tf := case when ratio<=0.8 then 1.3 when ratio<=1.0 then 1.15 when ratio<=1.25 then 1.0 when ratio<=1.5 then 0.8 else 0.6 end;
      ontime := ratio<=1.0;
    elsif new.due_date is not null then
      ontime := ldate<=new.due_date;
      tf := case when ontime then 1.15 else greatest(0.5, 1.0 - 0.1*(ldate-new.due_date)) end;
    else tf := 1.0; ontime := true; end if;
    qf := case new.rating when 1 then 0.4 when 2 then 0.7 when 3 then 1.0 when 4 then 1.2 else 1.5 end;
    for a in select ta.user_id from task_assignees ta join profiles p on p.id=ta.user_id where ta.task_id=new.id and p.role='user' loop
      lk := round((0.9 + random()*0.2)::numeric, 2);
      sp := user_streak(a.user_id, vdate - 1);
      sf := 1 + least(0.25, 0.05*sp);
      pts := greatest(1, round(base*tf*qf*lk*sf)::int);
      update profiles set xp=xp+pts where id=a.user_id;
      insert into xp_log(user_id,task_id,xp,points,reason,rating,minutes,on_time,priority,title,time_factor,quality_factor,luck,streak,streak_factor)
        values(a.user_id,new.id,pts,new.points,'Tarefa validada',new.rating,round(mins)::int,ontime,new.priority,new.title,tf,qf,lk,sp,sf);
      insert into notifications(user_id,title,body) values(a.user_id,'Tarefa validada',
        '+'||pts||' XP'||case when new.points>0 then ' e +'||new.points||' pontos' else '' end||' (nota '||new.rating||'/5): '||new.title||case when sp>0 then ' · sequência de '||sp||' dia(s)' else '' end);
    end loop;
  end if;
  return null;
end $$;

revoke execute on function public.guard_points(), public.copy_routine_points() from public, anon, authenticated;
