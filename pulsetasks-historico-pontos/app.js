import { createClient } from 'https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.45.4/+esm';
import { SUPABASE_URL, SUPABASE_ANON_KEY } from './config.js';

const pc = document.createElement('link'); pc.rel = 'preconnect'; pc.href = SUPABASE_URL; document.head.appendChild(pc); // conexão adiantada
const sb = createClient(SUPABASE_URL, SUPABASE_ANON_KEY);
const DOMAIN = '@pulsetasks.app';
const ST = { pendente: 'Pendente', andamento: 'Em andamento', bloqueada: 'Bloqueada', concluida: 'Concluída' };
const PR = { baixa: 'Baixa', media: 'Média', alta: 'Alta', urgente: 'Urgente' };
const $ = s => document.querySelector(s);
const app = $('#app');
// Todo texto vindo do banco passa por esc() (proteção contra XSS)
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const opts = (o, sel) => Object.entries(o).map(([k, v]) => `<option value="${k}" ${k === sel ? 'selected' : ''}>${v}</option>`).join('');
const today = () => new Date().toLocaleDateString('sv-SE');
const fmtDate = d => d ? new Date(d + 'T00:00:00').toLocaleDateString('pt-BR') : '—';
const fmtDT = d => new Date(d).toLocaleString('pt-BR');
const hhmm = t => String(t).slice(0, 5);

let me = null, people = [], tab = 'tasks', filter = '', unread = 0, openNow = true, cfg = { open: '06:00', close: '20:00', stall: 120, idle: 60 };
let cache = {}, nav = 0, metaAt = 0, month = today().slice(0, 7);
const who = id => esc(people.find(p => p.id === id)?.name ?? '—');
const staff = () => people.filter(p => p.active && p.role === 'user'); // admin nunca entra em XP/atribuição
const toast = m => { const t = $('#toast'); t.textContent = m; t.className = 'show'; setTimeout(() => t.className = '', 3200); };
const fail = e => { console.warn(e); toast(e?.message || 'Erro'); };
const typing = () => { const a = document.activeElement; return !!a && !!$('main')?.contains(a) && ['INPUT', 'TEXTAREA', 'SELECT'].includes(a.tagName) && a.type !== 'button'; };
const dirty = () => { cache = {}; metaAt = 0; };

// Mostra na hora o que já foi carregado e atualiza em seguida só se mudou (sensação de app rápido)
async function swr(key, load, render) {
  const my = nav;
  if (cache[key]) render(cache[key]);
  const fresh = await load();
  if (fresh === undefined) return;
  const same = cache[key] && JSON.stringify(cache[key]) === JSON.stringify(fresh);
  cache[key] = fresh;
  if (my !== nav || same || typing()) return;
  render(fresh);
}

async function meta(force = false) {
  if (!force && Date.now() - metaAt < 30000) return;
  metaAt = Date.now();
  const [ps, n, o, c, pr] = await Promise.all([
    sb.from('profiles').select('id,username,name,role,xp,active').order('name'),
    sb.from('notifications').select('id', { count: 'exact', head: true }).eq('read', false),
    sb.rpc('work_open'),
    sb.from('app_settings').select('open_time,close_time,stall_minutes,idle_start_minutes').maybeSingle(),
    me.role === 'admin' ? sb.from('redemptions').select('id', { count: 'exact', head: true }).eq('status', 'pendente') : Promise.resolve({ count: 0 })]);
  pending = pr.count ?? 0;
  people = ps.data ?? people; unread = n.count ?? 0; openNow = o.data !== false;
  if (c.data) cfg = { open: hhmm(c.data.open_time), close: hhmm(c.data.close_time), stall: c.data.stall_minutes ?? 120, idle: c.data.idle_start_minutes ?? 60 };
  me = people.find(p => p.id === me.id) ?? me;
}

function shell(html) {
  const items = [['tasks', 'Tarefas'], ['notif', 'Avisos' + (unread ? ` (${unread})` : '')], ['perf', 'Desempenho'], ['prizes', 'Prêmios' + (pending ? ` (${pending})` : '')], ...(me.role === 'admin' ? [['assign', 'Atribuir'], ['admin', 'Admin']] : [])];
  app.innerHTML = `<header><h1>Pulse<span>Tasks</span></h1><div class="me">${esc(me.name)}${me.role === 'admin' ? '' : ` · ${me.xp} XP`} <button class="ghost" data-a="out">Sair</button></div></header><main>${html}</main><nav>${items.map(([k, l]) => `<button data-a="tab" data-v="${k}" class="${k === tab ? 'on' : ''}">${l}</button>`).join('')}</nav>`;
}

function loginView(msg = '') {
  me = null; cache = {}; filter = ''; month = today().slice(0, 7); tab = 'tasks'; // estado limpo a cada login
  app.innerHTML = `<div class="login"><h1>Pulse<span>Tasks</span></h1><form data-f="login"><input name="u" placeholder="Usuário" autocapitalize="none" autocomplete="username" required><input name="p" type="password" placeholder="Senha" autocomplete="current-password" required><button class="gold">Entrar</button><p class="err">${esc(msg)}</p></form></div>`;
}

async function boot() {
  const { data: { session } } = await sb.auth.getSession();
  if (!session) return loginView();
  const { data: p } = await sb.from('profiles').select('id,username,name,role,xp,active').eq('id', session.user.id).maybeSingle();
  if (!p || !p.active) { await sb.auth.signOut(); return loginView('Conta sem acesso.'); }
  me = p; sb.rpc('tick'); go('tasks');   // tick: recolhe tarefas se já passou do horário de fechar
}

async function go(t = tab) {
  nav++; tab = t; editId = null; editPrize = null;
  await meta();
  ({ tasks: viewTasks, assign: viewAssign, notif: viewNotif, perf: viewPerf, prizes: viewPrizes, admin: viewAdmin }[t] || viewTasks)();
}

const avg = t => t.task_assignees.length ? Math.round(t.task_assignees.reduce((s, x) => s + x.progress, 0) / t.task_assignees.length) : 0;
const card = t => {
  const late = t.due_date && t.due_date < today() && t.status !== 'concluida';
  return `<article class="card" data-a="open" data-v="${t.id}"><div class="row"><b>${esc(t.title)}</b><span class="chip p-${t.priority}">${PR[t.priority]}</span></div>
  <div class="mut">${ST[t.status]}${t.validated ? ` · ✔ validada (nota ${t.rating}/5)` : ''}${t.returned_count ? ` · ↩ devolvida ${t.returned_count}×` : ''}${t.routine_id ? ' · 🔁 rotina' : ''} · prazo ${fmtDate(t.due_date)}${t.estimated_minutes ? ` · ⏱ ${t.estimated_minutes} min` : ''}${t.points ? ` · 🏅 ${t.points} pts` : ''}${late ? ' <span class="late">atrasada</span>' : ''}</div>
  <div class="bar"><i style="width:${avg(t)}%"></i></div>
  <div class="mut">${me.role === 'admin' ? `${t.task_assignees.length ? t.task_assignees.map(a => who(a.user_id)).join(', ') : 'Sem responsável'} · ${avg(t)}%` : `Meu progresso: ${avg(t)}%`}</div></article>`;
};

function viewTasks() {
  swr('tasks', async () => {
    const [t, o] = await Promise.all([sb.from('tasks').select('*,task_assignees(user_id,progress)').order('created_at', { ascending: false }), sb.rpc('work_open')]);
    if (t.error) { fail(t.error); return; }
    openNow = o.data !== false; return t.data;
  }, data => {
    const adm = me.role === 'admin', closed = !adm && !openNow;
    const list = data.filter(t => !filter || t.status === filter);
    shell((closed ? `<div class="card warn"><b>Fora do horário.</b><br>As tarefas ficam disponíveis das ${cfg.open} às ${cfg.close}.</div>` : '')
      + (adm && !openNow ? `<p class="mut">Fora do horário: os funcionários não estão vendo tarefas agora (${cfg.open}–${cfg.close}).</p>` : '')
      + `<div class="row"><select data-c="filter" style="width:auto"><option value="">Todas</option>${opts(ST, filter)}</select>${adm ? '<button class="gold" data-a="new">+ Nova tarefa</button>' : ''}</div>`
      + (list.map(card).join('') || '<p class="mut">Nenhuma tarefa.</p>'));
  });
}

function openNew() {
  closeModal();
  const m = document.createElement('div'); m.id = 'modal'; m.className = 'modal';
  m.innerHTML = `<form data-f="new" class="card"><h2>Nova tarefa</h2><input name="title" placeholder="Título" required maxlength="140"><textarea name="description" placeholder="Descrição (opcional)" maxlength="2000"></textarea><div class="row"><select name="priority" style="width:auto">${opts(PR, 'media')}</select><input type="date" name="due_date" style="width:auto"></div><input type="number" name="est" min="5" max="1440" placeholder="Tempo estimado em minutos (opcional)"><input type="number" name="pts" min="0" max="100000" placeholder="Pontos desta tarefa (para trocar por prêmios)"><p class="mut">Nasce sem responsável; atribua depois. Os pontos são os que você definir; o XP (nível) depende do tempo e da sua nota.</p><div class="row"><button type="button" class="ghost" data-a="closeModal">Cancelar</button><button class="gold">Criar</button></div></form>`;
  document.body.appendChild(m);
  m.querySelector('input').focus();
}
function closeModal() { $('#modal')?.remove(); }

function viewAssign() {
  if (me.role !== 'admin') return go('tasks');
  swr('assign', async () => {
    const { data, error } = await sb.from('tasks').select('*,task_assignees(user_id,progress)').eq('validated', false).order('created_at', { ascending: false });
    if (error) { fail(error); return; }
    return data.sort((a, b) => (a.task_assignees.length ? 1 : 0) - (b.task_assignees.length ? 1 : 0));
  }, data => {
    const n = data.filter(t => !t.task_assignees.length).length;
    shell(`<h2>Atribuir tarefas</h2><p class="mut">${n} sem responsável. Marque uma ou mais pessoas e salve.</p>` + (data.map(t => `<form data-f="assign" data-v="${t.id}" class="card"><div class="row"><b>${esc(t.title)}</b><span class="chip p-${t.priority}">${PR[t.priority]}</span></div><div class="mut">${ST[t.status]} · prazo ${fmtDate(t.due_date)}${t.estimated_minutes ? ` · ⏱ ${t.estimated_minutes} min` : ''}${t.points ? ` · 🏅 ${t.points} pts` : ''}</div>${staff().map(p => `<label class="chk"><input type="checkbox" name="as" value="${p.id}" ${t.task_assignees.some(x => x.user_id === p.id) ? 'checked' : ''}>${esc(p.name)}</label>`).join('') || '<p class="mut">Crie usuários na aba Admin.</p>'}<button class="gold">Salvar responsáveis</button></form>`).join('') || '<p class="mut">Nenhuma tarefa para atribuir.</p>'));
  });
}

let editId = null;
const urlCache = {};
setInterval(() => { for (const k in urlCache) delete urlCache[k]; }, 50 * 60 * 1000);   // links das fotos expiram em 1h

function viewDetail(id) {
  nav++;
  swr('d:' + id, async () => {
    const [t, a, c, f] = await Promise.all([
      sb.from('tasks').select('*').eq('id', id).single(),
      sb.from('task_assignees').select('*').eq('task_id', id),
      sb.from('comments').select('*').eq('task_id', id).order('created_at'),
      sb.from('task_files').select('id,path,user_id').eq('task_id', id).order('created_at')]);
    if (t.error) { fail(t.error); return; }
    const files = f.data ?? [], miss = files.map(x => x.path).filter(p => !urlCache[p]);
    if (miss.length) { const { data: su } = await sb.storage.from('evidencias').createSignedUrls(miss, 3600); (su ?? []).forEach(u => { if (u.signedUrl) urlCache[u.path] = u.signedUrl; }); }
    return { k: t.data, as: a.data ?? [], cm: c.data ?? [], files };
  }, ({ k, as, cm, files }) => {
    const adm = me.role === 'admin', mine = as.find(x => x.user_id === me.id), lock = k.validated;
    const coll = as.length ? Math.round(as.reduce((s, x) => s + x.progress, 0) / as.length) : 0;
    const canPhoto = !adm && !lock && ['andamento', 'bloqueada'].includes(k.status) && files.length < 6;
    shell(`<button class="ghost" data-a="tab" data-v="tasks">← Voltar</button>
  <section class="card"><h2>${esc(k.title)}</h2><p>${esc(k.description) || '<span class="mut">Sem descrição</span>'}</p>
  <div class="mut">Criada por ${who(k.created_by)} · prazo ${fmtDate(k.due_date)}${k.estimated_minutes ? ` · ⏱ estimado ${k.estimated_minutes} min` : ''}${k.points ? ` · 🏅 ${k.points} pts` : ''}${k.routine_id ? ' · 🔁 rotina' : ''}${k.returned_count ? ` · ↩ devolvida ${k.returned_count}×` : ''} · <span class="chip p-${k.priority}">${PR[k.priority]}</span></div>
  ${adm ? `<label>Status <select data-c="status" data-v="${k.id}" ${lock ? 'disabled' : ''}>${opts(ST, k.status)}</select></label>` : `<p>Status: <b>${ST[k.status]}</b></p>${lock ? '' : k.status === 'pendente' ? `<button class="gold" data-a="start" data-v="${k.id}">▶ Iniciar tarefa</button>` : k.status === 'andamento' ? (mine?.progress === 100 ? '<p class="ok">✔ Você concluiu a sua parte. Aguardando os outros responsáveis.</p>' : `<button class="gold" data-a="finish" data-v="${k.id}">✔ Concluir tarefa</button>`) : k.status === 'bloqueada' ? `<button class="gold" data-a="resume" data-v="${k.id}">▶ Retomar tarefa</button>` : '<p class="mut">Concluída. Aguardando a validação do admin.</p>'}`}
  ${k.validated ? `<p class="ok">✔ Validada por ${who(k.validated_by)} em ${fmtDT(k.validated_at)} · nota ${k.rating}/5</p>` : ''}
  ${adm && k.status === 'concluida' && !k.validated ? `<div class="valid"><label>Nota do admin (qualidade)<select name="rating">${[5, 4, 3, 2, 1].map(n => `<option value="${n}" ${n === 3 ? 'selected' : ''}>${n} ${'★'.repeat(n)}</option>`).join('')}</select></label><button class="gold" data-a="validate" data-v="${k.id}">Aprovar e validar (+XP${k.points ? `, +${k.points} pontos` : ''})</button> <button class="danger" data-a="return" data-v="${k.id}">↩ Devolver para refazer</button></div>` : ''}
  ${adm && !lock ? `<button class="ghost" data-a="edit" data-v="${k.id}">✏ Editar tarefa</button>` : ''}
  ${adm ? `<button class="danger" data-a="del" data-v="${k.id}">Excluir tarefa</button>` : ''}</section>
  ${adm && editId === k.id && !lock ? `<form data-f="edit" data-v="${k.id}" class="card"><h3>Editar tarefa</h3><input name="title" value="${esc(k.title)}" required maxlength="140"><textarea name="description" maxlength="2000">${esc(k.description)}</textarea><div class="row"><select name="priority" style="width:auto">${opts(PR, k.priority)}</select><input type="date" name="due_date" value="${esc(k.due_date)}" style="width:auto"></div><input type="number" name="est" min="5" max="1440" value="${esc(k.estimated_minutes)}" placeholder="Tempo estimado em minutos"><input type="number" name="pts" min="0" max="100000" value="${esc(k.points)}" placeholder="Pontos desta tarefa"><div class="row"><button type="button" class="ghost" data-a="editcancel">Cancelar</button><button class="gold">Salvar</button></div></form>` : ''}
  <section class="card"><h3>${adm ? `Responsáveis · progresso coletivo ${coll}%` : 'Meu progresso'}</h3>
  ${adm ? (as.map(x => `<div class="row"><span>${who(x.user_id)}</span><b>${x.progress}%</b></div>`).join('') || '<p class="mut">Ninguém atribuído.</p>') : (mine ? `<div class="row"><span>Andamento</span><b>${mine.progress}%</b></div>` : '')}
  ${mine && !lock && k.status === 'andamento' ? `<label>Ajustar meu progresso<input type="range" min="0" max="100" step="5" value="${mine.progress}" data-c="prog" data-v="${k.id}"></label>` : ''}
  ${adm && !lock ? `<form data-f="assign" data-v="${k.id}">${staff().map(p => `<label class="chk"><input type="checkbox" name="as" value="${p.id}" ${as.some(x => x.user_id === p.id) ? 'checked' : ''}>${esc(p.name)}</label>`).join('')}<button class="ghost">Salvar responsáveis</button></form>` : ''}</section>
  ${files.length || canPhoto ? `<section class="card"><h3>Fotos de comprovação (${files.length}/6)</h3>${files.length ? `<div class="thumbs">${files.map(f => `<a href="${esc(urlCache[f.path] || '#')}" target="_blank" rel="noopener"><img src="${esc(urlCache[f.path] || '')}" alt="foto">${adm ? `<small>${who(f.user_id)}</small>` : ''}</a>`).join('')}</div>` : '<p class="mut">Nenhuma foto.</p>'}${canPhoto ? '<label class="btn">📷 Anexar foto<input type="file" accept="image/*" data-c="photo" data-v="' + k.id + '" hidden></label><p class="mut">Anexe a foto antes de concluir a tarefa.</p>' : ''}</section>` : ''}
  <section class="card"><h3>Comentários e impedimentos</h3>
  ${cm.map(m => `<div class="cm ${m.is_blocker ? 'blk' : ''}"><b>${who(m.user_id)}</b> <span class="mut">${fmtDT(m.created_at)}</span>${m.is_blocker ? ` <span class="chip p-urgente">${m.resolved ? 'impedimento resolvido' : 'impedimento'}</span>` : ''}<p>${esc(m.body)}</p>${m.is_blocker && !m.resolved && (adm || m.user_id === me.id) ? `<button class="ghost" data-a="resolve" data-v="${m.id}" data-t="${k.id}">Marcar resolvido</button>` : ''}</div>`).join('') || '<p class="mut">Sem comentários.</p>'}
  <form data-f="comment" data-v="${k.id}" data-lock="${lock}"><textarea name="body" required maxlength="1000" placeholder="Escreva um comentário"></textarea><label class="chk"><input type="checkbox" name="blk">É um impedimento</label><button class="gold">Enviar</button></form></section>`);
  });
}

function viewNotif() {
  swr('notif', async () => {
    const { data, error } = await sb.from('notifications').select('*').order('created_at', { ascending: false }).limit(50);
    if (error) { fail(error); return; } return data;
  }, data => shell(`<div class="row"><h2>Avisos</h2><button class="ghost" data-a="readall">Marcar lidas</button></div>` + (data.map(n => `<div class="card ${n.read ? '' : 'new'}"><b>${esc(n.title)}</b><p>${esc(n.body)}</p><span class="mut">${fmtDT(n.created_at)}</span></div>`).join('') || '<p class="mut">Sem avisos.</p>')));
}

const monthRange = () => {
  const [y, m] = month.split('-').map(Number), nm = m === 12 ? `${y + 1}-01` : `${y}-${String(m + 1).padStart(2, '0')}`;
  return [`${month}-01T00:00:00-03:00`, `${nm}-01T00:00:00-03:00`];
};

const badgeList = (logs, streak) => {
  const n = logs.length, r5 = logs.filter(l => l.rating === 5).length, ot = logs.filter(l => l.on_time).length, fast = logs.filter(l => l.time_factor >= 1.3).length;
  return [['🥇', 'Primeira tarefa', n >= 1], ['🔟', '10 tarefas validadas', n >= 10], ['🏆', '50 tarefas validadas', n >= 50], ['⭐', '5 notas máximas', r5 >= 5], ['🎯', '20 tarefas no prazo', ot >= 20], ['⚡', '5 tarefas bem rápidas', fast >= 5], ['🔥', '3 dias seguidos', streak >= 3], ['🌋', '7 dias seguidos', streak >= 7]];
};
const accountCard = () => `<form data-f="pw" class="card"><h3>Minha conta · alterar senha</h3><input type="password" name="cur" placeholder="Senha atual" autocomplete="current-password" required><input type="password" name="n1" placeholder="Nova senha (mín. 8)" minlength="8" maxlength="72" autocomplete="new-password" required><input type="password" name="n2" placeholder="Repita a nova senha" minlength="8" maxlength="72" autocomplete="new-password" required><button class="gold">Salvar nova senha</button></form>`;

function viewPerf() {
  const adm = me.role === 'admin', none = Promise.resolve({ data: null });
  swr('perf:' + month, async () => {
    const [a, b] = monthRange();
    const [r, t, x, st, al] = await Promise.all([
      sb.rpc('team_month', { p_month: month + '-01' }),
      adm ? sb.from('tasks').select('status,validated,due_date') : none,
      adm ? sb.from('xp_log').select('task_id,rating,minutes,on_time').gte('created_at', a).lt('created_at', b) : none,
      adm ? none : sb.rpc('my_streak'),
      adm ? none : sb.from('xp_log').select('rating,on_time,time_factor')]);
    if (r.error) { fail(r.error); return; }
    return { rows: r.data ?? [], sit: t.data, logs: x.data, streak: st.data ?? 0, all: al.data ?? [] };
  }, ({ rows, sit, logs, streak, all }) => {
    const monthInput = `<input type="month" data-c="month" value="${month}" max="${today().slice(0, 7)}" style="width:auto">`;
    if (!adm) {   // funcionário: só o próprio desempenho
      const r = rows[0] ?? { tarefas: 0, xp_mes: 0, nota_media: null, minutos_medios: null, no_prazo: 0 };
      shell(`<div class="row"><h2>Meu desempenho</h2>${monthInput}</div>
      <div class="grid"><div class="card stat"><b>${r.tarefas}</b><span>Tarefas validadas</span></div><div class="card stat"><b>${r.xp_mes}</b><span>XP no mês</span></div><div class="card stat"><b>${r.nota_media ?? '—'}</b><span>Nota média</span></div><div class="card stat"><b>${r.tarefas ? Math.round(r.no_prazo * 100 / r.tarefas) + '%' : '—'}</b><span>No prazo</span></div><div class="card stat"><b>${r.minutos_medios ?? '—'}</b><span>Min. médios</span></div><div class="card stat"><b>Nv ${Math.floor(me.xp / 100) + 1}</b><span>${me.xp} XP no total</span></div></div>
      <div class="card"><b>🔥 Sequência: ${streak} dia(s)</b><p class="mut">Cada dia seguido com tarefa no prazo dá +5% de XP nas próximas validações (máximo +25%). Domingo não quebra a sequência.</p></div>
      <h3>Conquistas</h3><div class="badges">${badgeList(all, streak).map(([e, n, on]) => `<div class="badge ${on ? 'on' : ''}">${e} ${n}${on ? ' ✓' : ''}</div>`).join('')}</div>
      <h3>Tarefas do mês</h3><div id="det-${me.id}"></div>${accountCard()}`);
      showPerfUser(me.id); return;
    }
    // admin: tarefas contadas uma vez (não por funcionário)
    const uniq = [...new Map((logs ?? []).map((l, i) => [l.task_id ?? 'x' + i, l])).values()];
    const tot = uniq.length, xpm = rows.reduce((s, r) => s + r.xp_mes, 0);
    const nota = tot ? uniq.reduce((s, l) => s + l.rating, 0) / tot : null, mins = tot ? uniq.reduce((s, l) => s + l.minutes, 0) / tot : null;
    const pz = tot ? Math.round(uniq.filter(l => l.on_time).length * 100 / tot) : null;
    const maxXp = Math.max(1, ...rows.map(r => r.xp_mes));
    const late = sit.filter(k => k.due_date && k.due_date < today() && k.status !== 'concluida').length;
    shell(`<div class="row"><h2>Desempenho</h2>${monthInput}</div>
    <div class="row"><button class="ghost" data-a="csv">⬇ Planilha do mês (CSV)</button><button class="ghost" data-a="print">🖨 Imprimir / PDF</button></div>
    <h3>Equipe no mês</h3><div class="grid"><div class="card stat"><b>${tot}</b><span>Tarefas validadas</span></div><div class="card stat"><b>${xpm}</b><span>XP distribuído</span></div><div class="card stat"><b>${nota == null ? '—' : nota.toFixed(1)}</b><span>Nota média</span></div><div class="card stat"><b>${pz == null ? '—' : pz + '%'}</b><span>No prazo</span></div><div class="card stat"><b>${mins == null ? '—' : Math.round(mins)}</b><span>Min. médios</span></div></div>
    <h3>Por pessoa <span class="mut">(toque para ver as tarefas)</span></h3>
    ${rows.map(r => `<div class="card" data-a="perfuser" data-v="${r.uid}"><div class="row"><b>${esc(r.nome)}</b><b>${r.xp_mes} XP</b></div><div class="bar"><i style="width:${Math.round(r.xp_mes * 100 / maxXp)}%"></i></div><div class="mut">${r.tarefas} tarefa(s) · nota ${r.nota_media ?? '—'} · ${r.minutos_medios ?? '—'} min médios · ${r.no_prazo} no prazo</div><div id="det-${r.uid}" data-a="none"></div></div>`).join('') || '<p class="mut">Sem funcionários.</p>'}
    <h3>Ranking geral</h3>${staff().sort((a, b) => b.xp - a.xp).map((p, i) => `<div class="card row"><span>${i + 1}. ${esc(p.name)}</span><b>Nv ${Math.floor(p.xp / 100) + 1} · ${p.xp} XP</b></div>`).join('')}
    <h3>Situação atual</h3><div class="grid">${Object.entries(ST).map(([k, v]) => `<div class="card stat"><b>${sit.filter(x => x.status === k).length}</b><span>${v}</span></div>`).join('')}<div class="card stat"><b>${late}</b><span>Atrasadas</span></div></div>${accountCard()}`);
  });
}

async function showPerfUser(uid) {
  const box = $('#det-' + uid); if (!box) return;
  if (box.innerHTML) { box.innerHTML = ''; return; }
  const [a, b] = monthRange();
  const { data, error } = await sb.from('xp_log').select('title,xp,rating,minutes,on_time,created_at').eq('user_id', uid).gte('created_at', a).lt('created_at', b).order('created_at', { ascending: false });
  if (error) return fail(error);
  box.innerHTML = (data.map(x => `<div class="log">${esc(x.title)} — <b>${x.xp} XP</b> · nota ${x.rating}/5 · ${x.minutes} min · ${x.on_time ? 'no prazo' : 'fora do prazo'}</div>`).join('')) || '<p class="mut">Nenhuma tarefa validada neste mês.</p>';
}

let editPrize = null, pending = 0;
const STR = { pendente: '⏳ Aguardando o admin · pontos reservados', entregue: '✔ Entregue · pontos usados', recusado: '✖ Recusado · pontos devolvidos', cancelado: 'Cancelado · pontos devolvidos' };
const lvl = xp => Math.floor(xp / 100) + 1;

function viewPrizes() {
  const adm = me.role === 'admin', none = Promise.resolve({ data: null });
  swr('prizes', async () => {
    const [rw, rd, pt, xl, rs, ea] = await Promise.all([
      sb.from('rewards').select('*').order('cost'),
      sb.from('redemptions').select('*').order('created_at', { ascending: false }).limit(100),
      adm ? none : sb.rpc('my_points'),
      adm ? none : sb.from('xp_log').select('title,points,created_at').gt('points', 0).order('created_at', { ascending: false }).limit(10),
      adm ? sb.from('redemptions').select('user_id,cost,status').in('status', ['pendente', 'entregue']) : sb.from('redemptions').select('cost,status').in('status', ['pendente', 'entregue']),
      adm ? sb.from('xp_log').select('user_id,points').gt('points', 0) : sb.from('xp_log').select('points').gt('points', 0)]);
    if (rw.error) { fail(rw.error); return; }
    return { rewards: rw.data ?? [], reds: rd.data ?? [], pts: pt.data ?? 0, earned: xl.data ?? [], held: rs.data ?? [], gained: ea.data ?? [] };
  }, ({ rewards, reds, pts, earned, held, gained }) => {
    if (adm) {
      const pend = reds.filter(r => r.status === 'pendente'), hist = reds.filter(r => r.status !== 'pendente').slice(0, 20);
      const usedBy = id => held.filter(r => r.user_id === id && r.status === 'entregue').reduce((s, r) => s + r.cost, 0), resBy = id => held.filter(r => r.user_id === id && r.status === 'pendente').reduce((s, r) => s + r.cost, 0), won = id => gained.filter(r => r.user_id === id).reduce((s, r) => s + r.points, 0);
      shell(`<h2>Prêmios</h2><h3>Pedidos aguardando (${pend.length})</h3>
      ${pend.map(r => `<div class="card"><div class="row"><b>${who(r.user_id)}</b><b>${r.cost} pts</b></div><div>${esc(r.reward_title)}</div><div class="mut">${fmtDT(r.created_at)}</div><div class="row"><button class="gold" data-a="deliver" data-v="${r.id}">✔ Entregue</button><button class="danger" data-a="refuse" data-v="${r.id}">✖ Recusar</button></div></div>`).join('') || '<p class="mut">Nenhum pedido aguardando.</p>'}
      <h3>Prêmios cadastrados</h3>
      ${rewards.map(r => editPrize === r.id
        ? `<form data-f="prizeedit" data-v="${r.id}" class="card"><h3>Editar prêmio</h3><input name="title" value="${esc(r.title)}" required maxlength="100"><textarea name="description" maxlength="500">${esc(r.description)}</textarea><div class="row"><input type="number" name="cost" min="1" max="1000000" value="${esc(r.cost)}" required style="width:auto"><input type="number" name="stock" min="0" value="${esc(r.stock)}" placeholder="Estoque (vazio = ilimitado)" style="width:auto"></div><input type="number" name="lim" min="1" max="31" value="${esc(r.monthly_limit)}" placeholder="Limite por funcionário por mês"><div class="row"><button type="button" class="ghost" data-a="prizecancel">Cancelar</button><button class="gold">Salvar</button></div></form>`
        : `<div class="card"><div class="row"><b>${esc(r.title)}</b><span class="chip ${r.active ? '' : 'p-baixa'}">${r.active ? 'ativo' : 'pausado'}</span></div>${r.description ? `<p class="mut">${esc(r.description)}</p>` : ''}<div class="mut">${r.cost} pts · ${r.stock == null ? 'estoque ilimitado' : 'estoque ' + r.stock}${r.monthly_limit ? ` · ${r.monthly_limit} por mês` : ''}</div><button class="ghost" data-a="prizeedit" data-v="${r.id}">Editar</button><button class="ghost" data-a="ptoggle" data-v="${r.id}" data-on="${r.active}">${r.active ? 'Pausar' : 'Ativar'}</button><button class="danger" data-a="pdel" data-v="${r.id}">Excluir</button></div>`).join('')
        || '<p class="mut">Nenhum prêmio ainda. Ideias: 1 folga (2000 pts) · Entrar mais tarde (1000 pts) · Sair mais cedo · Vale-lanche · Escolher a música do dia.</p>'}
      <form data-f="prize" class="card"><h3>Novo prêmio</h3><input name="title" placeholder="Ex.: 1 folga" required maxlength="100"><textarea name="description" placeholder="Descrição (opcional)" maxlength="500"></textarea><div class="row"><input type="number" name="cost" min="1" max="1000000" placeholder="Pontos" required style="width:auto"><input type="number" name="stock" min="0" placeholder="Estoque (vazio = ilimitado)" style="width:auto"></div><input type="number" name="lim" min="1" max="31" placeholder="Limite por funcionário por mês (opcional)"><button class="gold">Criar prêmio</button></form>
      <h3>Pontos da equipe</h3>${staff().map(p => `<div class="card"><div class="row"><span>${esc(p.name)}</span><b>${won(p.id) - usedBy(p.id) - resBy(p.id)} pts</b></div><div class="mut">ganhou ${won(p.id)} · usou ${usedBy(p.id)} · reservado ${resBy(p.id)}</div></div>`).join('') || '<p class="mut">Sem funcionários.</p>'}
      <h3>Histórico de pedidos</h3>${hist.map(r => `<div class="mut log">${fmtDT(r.created_at)} · ${who(r.user_id)} · ${esc(r.reward_title)} (${r.cost} pts) · ${STR[r.status]}${r.note ? ' — ' + esc(r.note) : ''}</div>`).join('') || '<p class="mut">Sem histórico.</p>'}`);
      return;
    }
    const gainedTotal = gained.reduce((s, r) => s + r.points, 0), used = held.filter(r => r.status === 'entregue').reduce((s, r) => s + r.cost, 0), reserved = held.filter(r => r.status === 'pendente').reduce((s, r) => s + r.cost, 0);
    const extrato = [...earned.map(e => ({ d: e.created_at, t: `+${e.points} · ${esc(e.title)}` })), ...reds.map(r => ({ d: r.decided_at ?? r.created_at, t: r.status === 'pendente' ? `−${r.cost} · ${esc(r.reward_title)} · reservado (aguardando o admin)` : r.status === 'entregue' ? `−${r.cost} · ${esc(r.reward_title)} · usado (entregue)` : `+${r.cost} · ${esc(r.reward_title)} · devolvido (${r.status === 'recusado' ? 'pedido recusado' : 'pedido cancelado'})` }))].sort((a, b) => (a.d < b.d ? 1 : -1)).slice(0, 15);
    shell(`<h2>Meus pontos</h2><div class="card stat big"><b>${pts}</b><span>pontos disponíveis</span></div>
    <div class="grid"><div class="card stat"><b>${gainedTotal}</b><span>Ganhos</span></div><div class="card stat"><b>${reserved}</b><span>Reservados (aguardando)</span></div><div class="card stat"><b>${used}</b><span>Usados (entregues)</span></div></div><p class="mut">Ao pedir um prêmio, os pontos saem do saldo e ficam reservados. Quando o admin entrega, viram usados. Se ele recusar ou você cancelar, voltam. Cada tarefa vale os pontos que o admin definiu.</p><p class="mut">Nível ${lvl(me.xp)} · ${me.xp} XP (o XP é separado dos pontos e não diminui quando você troca pontos).</p>
    <h3>Prêmios</h3>
    ${rewards.filter(r => r.active).map(r => { const need = r.cost - pts, soldout = r.stock != null && r.stock < 1;
      return `<div class="card"><div class="row"><b>${esc(r.title)}</b><b>${r.cost} pts</b></div>${r.description ? `<p class="mut">${esc(r.description)}</p>` : ''}<div class="bar"><i style="width:${Math.min(100, Math.round(pts * 100 / r.cost))}%"></i></div><div class="mut">${r.stock != null ? (soldout ? 'esgotado · ' : `restam ${r.stock} · `) : ''}${r.monthly_limit ? `limite ${r.monthly_limit} por mês · ` : ''}${need > 0 ? `faltam ${need} pontos` : 'você já pode resgatar'}</div><button class="gold" data-a="redeem" data-v="${r.id}" data-t="${esc(r.title)}" data-cost="${r.cost}" ${need > 0 || soldout ? 'disabled' : ''}>${soldout ? 'Esgotado' : need > 0 ? 'Pontos insuficientes' : 'Resgatar'}</button></div>`; }).join('') || '<p class="mut">O admin ainda não cadastrou prêmios.</p>'}
    <h3>Meus pedidos</h3>${reds.map(r => `<div class="card"><div class="row"><b>${esc(r.reward_title)}</b><span>${r.cost} pts</span></div><div class="mut">${STR[r.status]} · ${fmtDT(r.created_at)}${r.note ? ' — ' + esc(r.note) : ''}</div>${r.status === 'pendente' ? `<button class="ghost" data-a="cancelred" data-v="${r.id}">Cancelar pedido</button>` : ''}</div>`).join('') || '<p class="mut">Você ainda não fez pedidos.</p>'}
    <h3>Extrato</h3>${extrato.map(x => `<div class="mut log">${fmtDT(x.d)} · ${x.t}</div>`).join('') || '<p class="mut">Sem movimentos.</p>'}`);
  });
}

const OPS = { INSERT: 'criou', UPDATE: 'alterou', DELETE: 'excluiu', RECALL: 'recolheu as tarefas não concluídas', ROUTINE: 'rotina', create_user: 'criou o usuário', reset_password: 'trocou a senha de', deactivate_user: 'desativou', activate_user: 'reativou' };
const TBL = { tasks: 'tarefa', task_assignees: 'atribuição de', comments: 'comentário', profiles: 'perfil de', routines: 'rotina', rewards: 'prêmio', redemptions: 'pedido de prêmio', 'admin-users': '' };
function fmtAudit(l) {
  const d = l.new_data || l.old_data || {}; let det = '';
  if (l.table_name === 'tasks') {
    det = d.title ? ` “${esc(d.title)}”` : '';
    if (l.op === 'UPDATE' && l.old_data) { if (l.old_data.status !== d.status) det += ` (${ST[l.old_data.status]} → ${ST[d.status]})`; if (!l.old_data.validated && d.validated) det += ` (validada, nota ${esc(d.rating)})`; }
    if (l.op === 'RECALL') det = ` (${esc(d.recolhidas)})`;
  } else if (l.table_name === 'task_assignees') det = ' ' + who(d.user_id);
  else if (l.table_name === 'profiles') det = ' ' + esc(d.name);
  else if (l.table_name === 'comments') det = d.is_blocker ? ' (impedimento)' : '';
  else if (l.table_name === 'routines' || l.table_name === 'rewards') det = d.title ? ` “${esc(d.title)}”` : '';
  else if (l.table_name === 'redemptions') det = ` “${esc(d.reward_title)}” de ${who(d.user_id)} (${esc(d.status)})`;
  else if (l.table_name === 'admin-users') det = ' ' + (l.op === 'create_user' ? esc(l.row_id) : who(l.row_id));
  return `${fmtDT(l.created_at)} · ${l.actor ? who(l.actor) : 'Sistema'} ${OPS[l.op] || esc(l.op)} ${TBL[l.table_name] ?? esc(l.table_name)}${det}`;
}

const DAYS = ['Dom', 'Seg', 'Ter', 'Qua', 'Qui', 'Sex', 'Sáb'];
function viewAdmin() {
  if (me.role !== 'admin') return go('tasks');
  swr('admin', async () => {
    const [l, r, b] = await Promise.all([
      sb.from('audit_log').select('*').order('created_at', { ascending: false }).limit(40),
      sb.from('routines').select('*').order('created_at'),
      sb.from('backups').select('id,taken_at,size_kb').order('taken_at', { ascending: false }).limit(1)]);
    if (l.error) { fail(l.error); return; }
    return { log: l.data, routines: r.data ?? [], backup: (b.data ?? [])[0] ?? null };
  }, ({ log, routines, backup }) => shell(`<h2>Usuários</h2>${people.map(p => `<div class="card row"><span>${esc(p.name)} <span class="mut">@${esc(p.username)}</span> ${p.active ? '' : '<span class="chip p-urgente">inativo</span>'}</span>${p.id === me.id ? '' : `<span><button class="ghost" data-a="reset" data-v="${p.id}">Senha</button><button class="ghost" data-a="toggle" data-v="${p.id}" data-on="${p.active}">${p.active ? 'Desativar' : 'Ativar'}</button></span>`}</div>`).join('')}
  <form data-f="newuser" class="card"><h3>Novo usuário</h3><input name="name" placeholder="Nome" required maxlength="80"><input name="username" placeholder="usuário (letras e números)" required pattern="[A-Za-z0-9._\\-]{3,30}" autocapitalize="none"><input name="password" type="password" placeholder="Senha (mín. 8)" minlength="8" maxlength="72" required autocomplete="new-password"><button class="gold">Criar usuário</button></form>
  <h2>Rotinas</h2><p class="mut">Tarefas que se repetem. Elas nascem sozinhas, já atribuídas, nos dias marcados.</p>
  ${routines.map(r => `<div class="card"><div class="row"><b>${esc(r.title)}</b><span class="chip ${r.active ? '' : 'p-baixa'}">${r.active ? 'ativa' : 'pausada'}</span></div><div class="mut">${r.weekdays.slice().sort().map(i => DAYS[i]).join(' ')} · ${PR[r.priority]}${r.estimated_minutes ? ` · ⏱ ${r.estimated_minutes} min` : ''}${r.points ? ` · 🏅 ${r.points} pts` : ''} · ${r.assignees.map(id => who(id)).join(', ') || 'sem responsáveis'}</div><button class="ghost" data-a="rtoggle" data-v="${r.id}" data-on="${r.active}">${r.active ? 'Pausar' : 'Ativar'}</button><button class="danger" data-a="rdel" data-v="${r.id}">Excluir</button></div>`).join('') || '<p class="mut">Nenhuma rotina.</p>'}
  <form data-f="routine" class="card"><h3>Nova rotina</h3><input name="title" placeholder="Título (ex.: Limpeza da bancada)" required maxlength="140"><textarea name="description" placeholder="Descrição (opcional)" maxlength="2000"></textarea><div class="row"><select name="priority" style="width:auto">${opts(PR, 'media')}</select><input type="number" name="est" min="5" max="1440" placeholder="Minutos (opcional)" style="width:auto"></div><input type="number" name="pts" min="0" max="100000" placeholder="Pontos de cada tarefa gerada (opcional)"><p class="mut">Dias da semana</p><div>${DAYS.map((n, i) => `<label class="chk inline"><input type="checkbox" name="wd" value="${i}" ${i > 0 ? 'checked' : ''}>${n}</label>`).join('')}</div><p class="mut">Quem faz</p>${staff().map(p => `<label class="chk"><input type="checkbox" name="as" value="${p.id}">${esc(p.name)}</label>`).join('') || '<p class="mut">Crie usuários antes.</p>'}<button class="gold">Criar rotina</button></form>
  <form data-f="hours" class="card"><h3>Horário e alertas</h3><div class="row"><label>Abre <input type="time" name="o" value="${cfg.open}" required></label><label>Fecha <input type="time" name="c" value="${cfg.close}" required></label></div><div class="row"><label>Alerta: tarefa parada (min)<input type="number" name="st" min="15" max="1440" value="${cfg.stall}" required></label><label>Alerta: não iniciada após (min)<input type="number" name="idl" min="10" max="600" value="${cfg.idle}" required></label></div><p class="mut">Fora do horário os funcionários não veem tarefas. Ao fechar, as não concluídas voltam para você atribuir de novo. Você recebe um aviso quando uma tarefa fica parada ou não é iniciada.</p><button class="gold">Salvar</button><button type="button" class="ghost" data-a="recall">Recolher tarefas agora</button></form>
  <div class="card"><h3>Cópia de segurança</h3><p class="mut">O sistema guarda uma cópia por dia (últimos 14 dias). ${backup ? `Última: ${fmtDT(backup.taken_at)} (${backup.size_kb} KB).` : 'Ainda não há cópia.'}</p><button class="gold" data-a="backup">⬇ Baixar cópia agora</button></div>
  <h3>Atividade (últimas 40)</h3>${log.map(l => `<div class="mut log">${fmtAudit(l)}</div>`).join('')}`));
}

function download(name, text, type) {
  const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([text], { type })); a.download = name;
  document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 5000);
}
async function exportCsv() {
  const [a, b] = monthRange();
  const { data, error } = await sb.from('xp_log').select('created_at,title,priority,rating,minutes,on_time,xp,points,user_id,streak').gte('created_at', a).lt('created_at', b).order('created_at');
  if (error) return fail(error);
  const nm = id => people.find(p => p.id === id)?.name ?? '';
  const safe = v => { let s = String(v ?? ''); if (/^[=+\-@\t\r]/.test(s)) s = "'" + s; return '"' + s.replace(/"/g, '""') + '"'; };   // evita fórmula maliciosa na planilha
  const rows = [['Data', 'Tarefa', 'Prioridade', 'Funcionário', 'Nota', 'Minutos', 'No prazo', 'XP', 'Pontos', 'Sequência (dias)'],
    ...data.map(x => [new Date(x.created_at).toLocaleDateString('pt-BR'), x.title, PR[x.priority] ?? x.priority, nm(x.user_id), x.rating, x.minutes, x.on_time ? 'Sim' : 'Não', x.xp, x.points ?? 0, x.streak ?? 0])];
  download(`pulsetasks-${month}.csv`, '\ufeff' + rows.map(r => r.map(safe).join(';')).join('\r\n'), 'text/csv;charset=utf-8');
}
async function downloadBackup() {
  const { data: id, error } = await sb.rpc('backup_now'); if (error) return fail(error);
  const { data, error: e2 } = await sb.from('backups').select('data').eq('id', id).single(); if (e2) return fail(e2);
  download(`pulsetasks-backup-${today()}.json`, JSON.stringify(data.data, null, 1), 'application/json');
  toast('Cópia baixada'); dirty();
}
async function compress(file) {   // reduz a foto (máx. 1280px, JPEG) para economizar espaço
  const bmp = await createImageBitmap(file);
  const sc = Math.min(1, 1280 / Math.max(bmp.width, bmp.height));
  const c = document.createElement('canvas'); c.width = Math.max(1, Math.round(bmp.width * sc)); c.height = Math.max(1, Math.round(bmp.height * sc));
  c.getContext('2d').drawImage(bmp, 0, 0, c.width, c.height);
  return await new Promise(r => c.toBlob(r, 'image/jpeg', 0.72));
}
async function uploadPhoto(el) {
  const f = el.files?.[0]; if (!f) return;
  const id = el.dataset.v; toast('Enviando foto…');
  try {
    const blob = await compress(f), path = `${id}/${me.id}-${Date.now()}.jpg`;
    const up = await sb.storage.from('evidencias').upload(path, blob, { contentType: 'image/jpeg' });
    if (up.error) return fail(up.error);
    const { error } = await sb.from('task_files').insert({ task_id: id, path });
    if (error) { await sb.storage.from('evidencias').remove([path]); return fail(error); }
    toast('Foto anexada'); dirty(); viewDetail(id);
  } catch { fail({ message: 'Não consegui processar essa imagem.' }); }
}

async function adminFn(body) {
  const { data, error } = await sb.functions.invoke('admin-users', { body });
  let m = data?.error;
  if (error && !m) {
    if (error.context && typeof error.context.json === 'function') {
      try { const j = await error.context.json(); m = j.error || j.message || `Erro ${error.context.status}`; }
      catch { m = `Erro ${error.context.status || ''} na função admin-users`; }
    } else m = 'Não consegui falar com a função admin-users. Confira se foi publicada com esse nome e com "Verify JWT" desligado.';
  }
  if (m) { toast(m); return false; }
  return true;
}

document.addEventListener('click', async e => {
  const el = e.target.closest('[data-a]'); if (!el) return;
  const a = el.dataset.a, v = el.dataset.v;
  if (a === 'none') return;
  try {
    if (a === 'out') { await sb.auth.signOut(); loginView(); }
    else if (a === 'tab') go(v);
    else if (a === 'new') openNew();
    else if (a === 'closeModal') closeModal();
    else if (a === 'open') viewDetail(v);
    else if (a === 'validate') {
      const rating = +($('select[name=rating]')?.value || 3);
      const { error } = await sb.from('tasks').update({ validated: true, rating }).eq('id', v); if (error) return fail(error);
      toast('Validada, XP concedido'); dirty(); viewDetail(v);
    }
    else if (a === 'del') { if (!confirm('Excluir esta tarefa?')) return; const fl = (await sb.from('task_files').select('path').eq('task_id', v)).data ?? []; if (fl.length) await sb.storage.from('evidencias').remove(fl.map(x => x.path)); const { error } = await sb.from('tasks').delete().eq('id', v); if (error) return fail(error); dirty(); go('tasks'); }
    else if (a === 'resolve') { const { error } = await sb.from('comments').update({ resolved: true }).eq('id', v); if (error) return fail(error); dirty(); viewDetail(el.dataset.t); }
    else if (a === 'readall') { await sb.from('notifications').update({ read: true }).eq('read', false); dirty(); go('notif'); }
    else if (a === 'reset') { const p = prompt('Nova senha (8 a 72 caracteres):'); if (p && await adminFn({ action: 'reset', user_id: v, password: p })) toast('Senha alterada'); }
    else if (a === 'toggle') { if (await adminFn({ action: 'toggle', user_id: v, active: el.dataset.on !== 'true' })) { dirty(); go('admin'); } }
    else if (a === 'recall') { if (!confirm('Devolver ao admin todas as tarefas não concluídas?')) return; const { data, error } = await sb.rpc('recall_now'); if (error) return fail(error); toast(`${data} tarefa(s) recolhida(s)`); dirty(); go('admin'); }
    else if (a === 'perfuser') showPerfUser(v);
    else if (a === 'edit') { editId = v; viewDetail(v); }
    else if (a === 'editcancel') { editId = null; viewDetail($('form[data-f=edit]')?.dataset.v); }
    else if (a === 'return') {
      const reason = prompt('Motivo da devolução (o funcionário vai ver):'); if (!reason?.trim()) return;
      const { error } = await sb.rpc('return_task', { p_task: v, p_reason: reason }); if (error) return fail(error);
      toast('Tarefa devolvida para refazer'); dirty(); viewDetail(v);
    }
    else if (a === 'rtoggle') { const { error } = await sb.from('routines').update({ active: el.dataset.on !== 'true' }).eq('id', v); if (error) return fail(error); dirty(); viewAdmin(); }
    else if (a === 'rdel') { if (!confirm('Excluir esta rotina? As tarefas já criadas continuam.')) return; const { error } = await sb.from('routines').delete().eq('id', v); if (error) return fail(error); dirty(); viewAdmin(); }
    else if (a === 'redeem') {
      if (!confirm(`Resgatar "${el.dataset.t}" por ${el.dataset.cost} pontos? O admin será avisado.`)) return;
      const { error } = await sb.rpc('redeem_reward', { p_reward: v }); if (error) return fail(error);
      toast('Pedido enviado ao admin!'); dirty(); viewPrizes();
    }
    else if (a === 'cancelred') { if (!confirm('Cancelar este pedido? Seus pontos voltam.')) return; const { error } = await sb.rpc('cancel_redemption', { p_id: v }); if (error) return fail(error); toast('Pedido cancelado'); dirty(); viewPrizes(); }
    else if (a === 'deliver' || a === 'refuse') {
      const note = prompt(a === 'deliver' ? 'Observação para o funcionário (opcional):' : 'Motivo da recusa (o funcionário vai ver):'); if (note === null) return;
      const { error } = await sb.rpc('decide_redemption', { p_id: v, p_status: a === 'deliver' ? 'entregue' : 'recusado', p_note: note }); if (error) return fail(error);
      toast(a === 'deliver' ? 'Marcado como entregue' : 'Pedido recusado, pontos devolvidos'); dirty(); await meta(true); viewPrizes();
    }
    else if (a === 'prizeedit') { editPrize = v; viewPrizes(); }
    else if (a === 'prizecancel') { editPrize = null; viewPrizes(); }
    else if (a === 'ptoggle') { const { error } = await sb.from('rewards').update({ active: el.dataset.on !== 'true' }).eq('id', v); if (error) return fail(error); dirty(); viewPrizes(); }
    else if (a === 'pdel') { if (!confirm('Excluir este prêmio? O histórico de pedidos continua.')) return; const { error } = await sb.from('rewards').delete().eq('id', v); if (error) return fail(error); dirty(); viewPrizes(); }
    else if (a === 'backup') downloadBackup();
    else if (a === 'csv') exportCsv();
    else if (a === 'print') window.print();
    else if (a === 'start' || a === 'resume') { const { error } = await sb.from('tasks').update({ status: 'andamento' }).eq('id', v); if (error) return fail(error); dirty(); viewDetail(v); }
    else if (a === 'finish') {   // conclui a SUA parte; a tarefa só fecha quando todos os responsáveis concluem
      const { error } = await sb.from('task_assignees').update({ progress: 100 }).eq('task_id', v).eq('user_id', me.id); if (error) return fail(error);
      toast('Sua parte foi concluída!'); dirty(); viewDetail(v);
    }
  } catch (x) { fail(x); }
});

document.addEventListener('change', async e => {
  const el = e.target, c = el.dataset.c; if (!c) return;
  try {
    if (c === 'photo') await uploadPhoto(el);
    else if (c === 'filter') { filter = el.value; viewTasks(); }
    else if (c === 'month') { if (el.value) { month = el.value; viewPerf(); } }
    else if (c === 'status') { const { error } = await sb.from('tasks').update({ status: el.value }).eq('id', el.dataset.v); if (error) fail(error); dirty(); viewDetail(el.dataset.v); }
    else if (c === 'prog') { const { error } = await sb.from('task_assignees').update({ progress: +el.value }).eq('task_id', el.dataset.v).eq('user_id', me.id); if (error) fail(error); dirty(); viewDetail(el.dataset.v); }
  } catch (x) { fail(x); }
});

document.addEventListener('submit', async e => {
  const f = e.target, k = f.dataset.f; if (!k) return;
  e.preventDefault();
  const d = new FormData(f), id = f.dataset.v;
  try {
    if (k === 'login') {
      const u = d.get('u').trim().toLowerCase();                 // usuário: sem diferenciar maiúsculas
      if (!/^[a-z0-9._-]{3,30}$/.test(u)) return loginView('Usuário ou senha inválidos.');
      const { error } = await sb.auth.signInWithPassword({ email: u + DOMAIN, password: d.get('p') }); // senha: exata
      if (error) return loginView('Usuário ou senha inválidos.');
      boot();
    } else if (k === 'new') {
      const { error } = await sb.from('tasks').insert({ title: d.get('title').trim(), description: d.get('description').trim() || null, priority: d.get('priority'), due_date: d.get('due_date') || null, estimated_minutes: d.get('est') ? +d.get('est') : null, points: d.get('pts') ? +d.get('pts') : 0 });
      if (error) return fail(error);
      closeModal(); toast('Tarefa criada'); dirty(); go('tasks');
    } else if (k === 'assign') {
      const cur = ((await sb.from('task_assignees').select('user_id').eq('task_id', id)).data ?? []).map(x => x.user_id);
      const want = d.getAll('as'), add = want.filter(u => !cur.includes(u)), rem = cur.filter(u => !want.includes(u));
      if (rem.length) { const { error } = await sb.from('task_assignees').delete().eq('task_id', id).in('user_id', rem); if (error) return fail(error); }
      if (add.length) { const { error } = await sb.from('task_assignees').insert(add.map(u => ({ task_id: id, user_id: u }))); if (error) return fail(error); }
      toast('Responsáveis salvos'); dirty(); tab === 'assign' ? viewAssign() : viewDetail(id);
    } else if (k === 'comment') {
      const blk = d.get('blk') === 'on';
      const { error } = await sb.from('comments').insert({ task_id: id, body: d.get('body').trim(), is_blocker: blk });
      if (error) return fail(error);
      if (blk && f.dataset.lock !== 'true' && cache['d:' + id]?.k.status === 'andamento') await sb.from('tasks').update({ status: 'bloqueada' }).eq('id', id);
      dirty(); viewDetail(id);
    } else if (k === 'newuser') {
      if (await adminFn({ action: 'create', name: d.get('name'), username: d.get('username'), password: d.get('password') })) { toast('Usuário criado'); dirty(); go('admin'); }
    } else if (k === 'edit') {
      const { error } = await sb.from('tasks').update({ title: d.get('title').trim(), description: d.get('description').trim() || null, priority: d.get('priority'), due_date: d.get('due_date') || null, estimated_minutes: d.get('est') ? +d.get('est') : null, points: d.get('pts') ? +d.get('pts') : 0 }).eq('id', id);
      if (error) return fail(error);
      editId = null; toast('Tarefa atualizada'); dirty(); viewDetail(id);
    } else if (k === 'routine') {
      const wd = d.getAll('wd').map(Number); if (!wd.length) return toast('Marque pelo menos um dia da semana.');
      const { error } = await sb.from('routines').insert({ title: d.get('title').trim(), description: d.get('description').trim() || null, priority: d.get('priority'), estimated_minutes: d.get('est') ? +d.get('est') : null, points: d.get('pts') ? +d.get('pts') : 0, weekdays: wd, assignees: d.getAll('as') });
      if (error) return fail(error);
      await sb.rpc('tick');   // gera já a tarefa de hoje, sem esperar o agendador
      toast('Rotina criada'); dirty(); viewAdmin();
    } else if (k === 'pw') {
      const cur = d.get('cur'), n1 = d.get('n1'), n2 = d.get('n2');
      if (n1 !== n2) return toast('As senhas novas não são iguais.');
      if (n1.length < 8) return toast('A nova senha precisa ter pelo menos 8 caracteres.');
      if (n1 === cur) return toast('A nova senha precisa ser diferente da atual.');
      const { error: e1 } = await sb.auth.signInWithPassword({ email: me.username + DOMAIN, password: cur }); if (e1) return toast('Senha atual incorreta.');
      const { error } = await sb.auth.updateUser({ password: n1 }); if (error) return fail(error);
      f.reset(); toast('Senha alterada com sucesso.');
    } else if (k === 'prize' || k === 'prizeedit') {
      const row = { title: d.get('title').trim(), description: d.get('description').trim() || null, cost: +d.get('cost'), stock: d.get('stock') === '' ? null : +d.get('stock'), monthly_limit: d.get('lim') === '' ? null : +d.get('lim') };
      const { error } = k === 'prize' ? await sb.from('rewards').insert(row) : await sb.from('rewards').update(row).eq('id', id);
      if (error) return fail(error);
      editPrize = null; toast(k === 'prize' ? 'Prêmio criado' : 'Prêmio atualizado'); dirty(); viewPrizes();
    } else if (k === 'hours') {
      const { error } = await sb.from('app_settings').update({ open_time: d.get('o'), close_time: d.get('c'), stall_minutes: +d.get('st'), idle_start_minutes: +d.get('idl') }).eq('id', true);
      if (error) return fail(error.message.includes('check') ? { message: 'O horário de abrir precisa ser antes do de fechar.' } : error);
      toast('Horário salvo'); dirty(); go('admin');
    }
  } catch (x) { fail(x); }
});

sb.auth.onAuthStateChange(ev => { if (ev === 'SIGNED_OUT') loginView(); });
setInterval(() => { if (me && tab === 'tasks' && !$('#modal') && !typing()) viewTasks(); }, 60000); // acompanha abertura/fechamento sem recarregar
if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
boot();
