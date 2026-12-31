import { memo, useEffect, useRef, useState } from 'react';
import { ArrowDown, AudioLines, Mic, Monitor, Play, Scissors } from 'lucide-react';
import type { InterviewSession, Snapshot, Transcript } from '../shared/types';
import styles from './App.module.css';

const clock = new Intl.DateTimeFormat('zh-CN', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
const pageSize = 80;

const Row = memo(function Row({ item, index, active, checked, toggle }: {
  item: Transcript; index: number; active: boolean; checked: boolean; toggle: (id: string) => void;
}) {
  const mic = item.source === 'mic';
  return <article className={`${styles.transcript} ${mic ? styles.myTranscript : ''} ${checked ? styles.checked : ''}`}>
    <div className={styles.speakerIcon}>{mic ? <Mic size={13} /> : <Monitor size={13} />}</div>
    <div>
      <div className={styles.transcriptMeta}>
        <strong>{item.external ? '外部麦克风' : mic ? '我 · 麦克风' : '对方 · 系统声音'}</strong>
        <time>{clock.format(item.at)}</time>
        {active && <input type="checkbox" aria-label={`选择第 ${index + 1} 段`} checked={checked} onChange={() => toggle(item.id)} />}
      </div>
      <p>{item.text}</p>
    </div>
  </article>;
});

export function TranscriptPanel({ session, interim, recording, onDemo, onCut, onAsk, canCut }: {
  session: InterviewSession | null; interim: Snapshot['interim']; recording: boolean; canCut: boolean;
  onDemo: () => void; onCut: () => void; onAsk: (ids: string[]) => Promise<boolean>;
}) {
  const scroller = useRef<HTMLDivElement>(null);
  const pinned = useRef(true);
  const [away, setAway] = useState(false);
  const [selected, setSelected] = useState<string[]>([]);
  const [anchor, setAnchor] = useState<string>();
  const transcripts = session?.transcripts ?? [];
  const active = !!session && !session.endedAt;
  // 用稳定的片段 ID 定位翻页，实时追加和达到保留上限时都不会跳到另一页。
  const located = anchor ? transcripts.findIndex(t => t.id === anchor) : -1;
  const start = located >= 0 ? located : Math.max(0, transcripts.length - pageSize);
  const latestId = transcripts.at(-1)?.id;
  const [toggle] = useState(() => (id: string) => setSelected(ids => ids.includes(id)
    ? ids.filter(x => x !== id) : ids.length < 100 ? [...ids, id] : ids));
  useEffect(() => {
    if (pinned.current && scroller.current && !anchor) scroller.current.scrollTop = scroller.current.scrollHeight;
  }, [latestId, interim.mic, interim.system, anchor]);
  function show(index?: number) {
    pinned.current = index === undefined;
    setAway(!pinned.current);
    setAnchor(index === undefined ? undefined : transcripts[index]?.id);
    if (scroller.current) scroller.current.scrollTop = index === undefined ? scroller.current.scrollHeight : 0;
  }
  const status = session?.demo ? '演示' : recording ? '采集中' : session?.endedAt ? '已结束' : '待开始';
  return <section className={styles.transcriptPanel} aria-label="实时转写">
    <header className={styles.panelHeader}>
      <div><AudioLines size={17} /><h2>实时转写</h2><span className={styles.count}>{String(transcripts.length).padStart(2, '0')}</span></div>
      <span className={recording ? styles.statusReady : styles.statusNeutral}>{status}</span>
    </header>
    {active && <div className={styles.tools}>
      <button type="button" disabled={!canCut} onClick={onCut} title="用提问通道已确认的文字立即组题"><Scissors size={13} />截断提问</button>
      <button type="button" disabled={!selected.length} onClick={async () => { if (await onAsk(selected)) setSelected([]); }}>
        选段提问{selected.length > 0 && ` (${selected.length})`}
      </button>
      {!!selected.length && <button onClick={() => setSelected([])}>清空</button>}
    </div>}
    <div className={styles.transcriptScroll} ref={scroller} onScroll={e => {
      const el = e.currentTarget;
      pinned.current = !anchor && el.scrollHeight - el.scrollTop - el.clientHeight < 90;
      setAway(!pinned.current);
    }}>
      {!transcripts.length && !recording ? <div className={styles.emptyTranscript}>
        <div className={styles.waveIllustration} aria-hidden="true">{[12, 24, 39, 58, 35, 78, 49, 30, 56, 23, 14].map((height, i) => <i key={i} style={{ height }} />)}</div>
        <h3>从一段对话开始</h3><p>选择声音来源，开始实时转写。<br />也可以直接输入问题。</p>
        <button className={styles.secondary} onClick={onDemo}><Play size={13} />先看看演示</button>
      </div> : <>
        {transcripts.length > pageSize && <div className={styles.tools}>
          <button disabled={!start} onClick={() => show(Math.max(0, start - pageSize))}>更早</button>
          <span>{start + 1}–{Math.min(start + pageSize, transcripts.length)} / {transcripts.length}</span>
          <button disabled={!anchor} onClick={() => show(start + 2 * pageSize >= transcripts.length ? undefined : start + pageSize)}>更新</button>
        </div>}
        {transcripts.slice(start, start + pageSize).map((t, i) => <Row key={t.id} item={t} active={active} index={start + i} checked={selected.includes(t.id)} toggle={toggle} />)}
        {!anchor && (['system', 'mic'] as const).map(source => interim[source] && <article className={styles.interim} key={source}><span>{source === 'system' ? '系统声音' : '麦克风'} · 识别中</span><p>{interim[source]}<i className={styles.cursor} /></p></article>)}
        {!anchor && recording && !interim.mic && !interim.system && <div className={styles.listening}><span className={styles.liveDot} />正在聆听，文字将在这里出现</div>}
      </>}
    </div>
    {away && <button className={styles.scrollLatest} onClick={() => show()}><ArrowDown size={14} />回到最新</button>}
  </section>;
}
