import { useEffect, useMemo, useState, type FormEvent } from 'react';
import { Check, ChevronDown, ChevronRight, History, Pencil, Plus, Search, Star, Trash2, X } from 'lucide-react';
import { api, isDesktop } from '../api';
import type { SessionReview, Snapshot } from '../shared/types';
import { AnswerText } from './Markdown';
import app from './App.module.css';
import styles from './HistoryPage.module.css';

const formattedDate = new Intl.DateTimeFormat('zh-CN', { dateStyle: 'medium', timeStyle: 'short' });
function localDate(at: number) {
  const date = new Date(at);
  return [date.getFullYear(), String(date.getMonth() + 1).padStart(2, '0'), String(date.getDate()).padStart(2, '0')].join('-');
}

function message(error: unknown) {
  return error instanceof Error ? error.message.replace(/^Error invoking remote method '[^']+': Error: /, '') : String(error);
}

interface HistoryProps {
  state: Snapshot;
  busy: boolean;
  onOpen: (id: string) => void;
  onDelete: (id: string) => void;
  onNew: () => void;
}

export function HistoryPage({ state, busy, onOpen, onDelete, onNew }: HistoryProps) {
  const [query, setQuery] = useState('');
  const [date, setDate] = useState('');
  const [favorites, setFavorites] = useState(false);
  const [expanded, setExpanded] = useState<string>();
  const [confirmId, setConfirmId] = useState<string>();
  const [edit, setEdit] = useState<{ id: string; title: string }>();
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const disabled = busy || saving;

  const sessions = useMemo(() => {
    const term = query.trim().toLowerCase();
    return state.history.filter(s => (s.title.toLowerCase().includes(term) || s.profile?.profileName.toLowerCase().includes(term))
      && (!date || localDate(s.startedAt) === date) && (!favorites || s.favoriteCount));
  }, [state.history, query, date, favorites]);

  async function rename(event: FormEvent) {
    event.preventDefault();
    if (!edit?.title.trim() || disabled) return;
    setSaving(true);
    setError('');
    try {
      await api.renameSession(edit.id, edit.title.trim());
      setEdit(undefined);
    } catch (err) { setError(message(err)); }
    finally { setSaving(false); }
  }

  return <div className={app.historyPage}>
    <div className={app.pageHeading}>
      <div><h2 className={styles.heading}>练习复盘</h2><p>展开题目即可回看和收藏，不会中断当前练习。</p></div>
      <button className={app.primary} disabled={disabled} onClick={onNew}><Plus size={16} />新建练习</button>
    </div>
    {!state.history.length ? <div className={app.emptyHistory}>
      <History size={30} /><h2>还没有会话记录</h2><p>开始一次练习，转写与回答会自动保存在本机。</p>
    </div> : <>
      <div className={styles.filters}>
        <label className={styles.search}><Search size={16} /><input type="search" aria-label="搜索会话标题或方案名称"
          value={query} onChange={e => setQuery(e.target.value)} placeholder="搜索会话标题或方案名称" /></label>
        <input type="date" aria-label="按练习日期筛选" value={date} onChange={e => setDate(e.target.value)} />
        <button className={app.secondary} aria-pressed={favorites} onClick={() => setFavorites(!favorites)}>
          <Star size={15} fill={favorites ? 'currentColor' : 'none'} />只看收藏
        </button>
      </div>
      {error && <p className={app.fieldError} role="alert">{error}</p>}
      {!sessions.length && <div className={app.emptyHistory}>
        <h2>没有匹配的会话</h2>
        <button className={app.textButton} onClick={() => { setDate(''); setQuery(''); setFavorites(false); }}>清除筛选</button>
      </div>}
      {sessions.map(session => <article className={styles.entry} key={session.id}>
        <div className={styles.row}>
          {edit?.id === session.id ? <form className={styles.rename} onSubmit={rename}>
            <input aria-label="会话标题" autoFocus required maxLength={120} disabled={disabled} value={edit.title}
              onChange={e => setEdit({ ...edit, title: e.target.value })}
              onKeyDown={e => { if (e.key === 'Escape' && !e.nativeEvent.isComposing) setEdit(undefined); }} />
            <button className={app.primary} disabled={disabled || !edit.title.trim()}><Check size={15} />保存</button>
            <button className={app.iconButton} aria-label="取消重命名" type="button" disabled={disabled}
              onClick={() => { setEdit(undefined); setError(''); }}><X size={16} /></button>
          </form> : <>
            <button className={styles.open} disabled={disabled} onClick={() => onOpen(session.id)}>
              <div><h3>{session.title}</h3>
                <p>{formattedDate.format(session.startedAt)} · {session.demo ? '演示会话' : session.endedAt ? '已结束' : '进行中'}
                  {session.profile && ' · ' + session.profile.profileName}
                  {!!session.favoriteCount && <span> · {session.favoriteCount} 道收藏</span>}</p>
              </div>
              <ChevronRight size={17} />
            </button>
            <div className={styles.actions}>
              {confirmId === session.id ? <>
                <button className={app.dangerButton} disabled={disabled} onClick={() => { onDelete(session.id); setConfirmId(undefined); }}>确认删除</button>
                <button className={app.iconButton} aria-label="取消删除" onClick={() => setConfirmId(undefined)}><X size={16} /></button>
              </> : <>
                <button className={app.textButton} disabled={!session.answerCount} aria-expanded={expanded === session.id}
                  aria-label={(expanded === session.id ? '收起题目 ' : '展开题目 ') + session.title}
                  onClick={() => setExpanded(expanded === session.id ? undefined : session.id)}>
                  {session.answerCount} 个回答<ChevronDown size={15} />
                </button>
                <button className={app.iconButton} disabled={disabled || !isDesktop} title="重命名" aria-label={'重命名会话 ' + session.title}
                  onClick={() => { setError(''); setConfirmId(undefined); setEdit({ id: session.id, title: session.title }); }}>
                  <Pencil size={15} />
                </button>
                <button className={app.iconButton} disabled={disabled || !isDesktop} title="删除" aria-label={'删除会话 ' + session.title}
                  onClick={() => setConfirmId(session.id)}><Trash2 size={16} /></button>
              </>}
            </div>
          </>}
        </div>
        {expanded === session.id && <Review id={session.id} favorites={favorites} disabled={disabled}
          live={state.session?.id === session.id ? state.session : undefined} />}
      </article>)}
    </>}
  </div>;
}

function Review({ id, live, favorites, disabled }: {
  id: string; live?: SessionReview; favorites: boolean; disabled: boolean;
}) {
  const [saved, setSaved] = useState<SessionReview>();
  const [query, setQuery] = useState('');
  const [reading, setReading] = useState<string>();
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const review = live ?? saved;
  const term = query.trim().toLowerCase();
  const stars = new Set(review?.favoriteIds);
  const answers = review?.answers.filter(a => (!favorites || stars.has(a.id)) && a.question.toLowerCase().includes(term));

  // 只在展开时读取一条历史会话。当前练习直接消费流式状态，不切换会话。
  useEffect(() => {
    if (live) return;
    let ignore = false;
    void api.reviewAnswers(id).then(result => { if (!ignore) setSaved(result); })
      .catch(err => { if (!ignore) setError(message(err)); });
    return () => { ignore = true; };
  }, [id, live]);

  async function toggle(answerId: string) {
    setSaving(true);
    setError('');
    try {
      const favoriteIds = await api.favoriteAnswer(id, answerId, !stars.has(answerId));
      setSaved(current => current && { ...current, favoriteIds });
    } catch (err) { setError(message(err)); }
    finally { setSaving(false); }
  }

  return <section className={styles.review} aria-label="回看题目">
    {error && <p className={app.fieldError} role="alert">{error}</p>}
    {!review && !error && <p role="status">正在读取题目…</p>}
    {review && <input type="search" aria-label="搜索本场题目" placeholder="搜索本场题目" value={query} onChange={e => setQuery(e.target.value)} />}
    {answers?.length === 0 && <p role="status">没有匹配的题目</p>}
    {answers?.map(a => <div key={a.id}>
      <div className={styles.question}>
        <button aria-expanded={reading === a.id} onClick={() => setReading(reading === a.id ? undefined : a.id)}>
          <ChevronDown size={15} />{a.question}
        </button>
        <button className={app.iconButton} aria-pressed={stars.has(a.id)} disabled={saving || disabled || !isDesktop}
          aria-label={(stars.has(a.id) ? '取消收藏 ' : '收藏 ') + a.question} onClick={() => void toggle(a.id)}>
          <Star size={16} fill={stars.has(a.id) ? 'currentColor' : 'none'} />
        </button>
      </div>
      {reading === a.id && <div className={styles.body}>
        <AnswerText text={a.text} streaming={a.status === 'streaming'} />
        {a.status === 'cancelled' && <p>生成已停止</p>}
        {a.error && <p className={app.fieldError}>{a.error}</p>}
      </div>}
    </div>)}
  </section>;
}
