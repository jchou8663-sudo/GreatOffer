import { memo, useEffect, useRef, useState, type Dispatch, type SetStateAction } from 'react';
import { ArrowDown, AudioLines, Mic, Monitor, Play, X } from 'lucide-react';
import type { InterviewSession, Snapshot, Transcript } from '../shared/types';
import styles from './App.module.css';

const clock = new Intl.DateTimeFormat('zh-CN', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
const pageSize = 80;

const Row = memo(function Row({ item, index, selecting, checked, highlighted, toggle }: {
  item: Transcript; index: number; selecting: boolean; checked: boolean; highlighted: boolean; toggle: (id: string) => void;
}) {
  const mic = item.source === 'mic';
  return <article className={[styles.transcript, mic && styles.myTranscript, highlighted && styles.current, checked && styles.checked].filter(Boolean).join(' ')}>
    <div className={styles.speakerIcon}>{mic ? <Mic size={19} /> : <Monitor size={19} />}</div>
    <div>
      <div className={styles.transcriptMeta}>
        <strong title={item.external ? '外部麦克风' : mic ? '麦克风' : '系统声音'}>{item.external ? '外部麦克风' : mic ? '我' : '对方'}</strong>
        <time>{clock.format(item.at)}</time>
        {selecting && <input type="checkbox" aria-label={`选择第 ${index + 1} 段`} checked={checked} onChange={() => toggle(item.id)} />}
      </div>
      <p>{item.text}</p>
    </div>
  </article>;
});

export function TranscriptPanel({ session, interim, recording, summary, onDemo, selected, setSelected, highlight, blocked }: {
  session: InterviewSession | null; interim: Snapshot['interim']; recording: boolean; summary: string;
  onDemo: () => void; selected: string[]; setSelected: Dispatch<SetStateAction<string[]>>;
  highlight?: string[]; blocked: boolean;
}) {
  const scroller = useRef<HTMLDivElement>(null);
  const pinned = useRef(true);
  const [away, setAway] = useState(false);
  const [selecting, setSelecting] = useState(false);
  const [anchor, setAnchor] = useState<string>();
  const transcripts = session?.transcripts ?? [];
  const active = !!session && !session.endedAt;
  const choosing = active && (selecting || selected.length > 0);
  // 用稳定的片段 ID 定位翻页，实时追加和达到保留上限时都不会跳到另一页。
  const located = anchor ? transcripts.findIndex(t => t.id === anchor) : -1;
  const start = located >= 0 ? located : Math.max(0, transcripts.length - pageSize);
  const latestId = transcripts.at(-1)?.id;
  const [toggle] = useState(() => (id: string) => setSelected(ids => ids.includes(id)
    ? ids.filter(x => x !== id) : ids.length < 100 ? [...ids, id] : ids));
  useEffect(() => {
    if (selected.length || blocked) setSelecting(false);
  }, [selected.length, blocked]);
  useEffect(() => {
    if (pinned.current && scroller.current && !anchor && !choosing) scroller.current.scrollTop = scroller.current.scrollHeight;
    if (anchor && located < 0) setAnchor(undefined);
  }, [latestId, interim.mic, interim.system, anchor, located, choosing]);
  function show(index?: number) {
    pinned.current = index === undefined;
    setAway(!pinned.current);
    setAnchor(index === undefined ? undefined : transcripts[index]?.id);
    if (scroller.current) scroller.current.scrollTop = index === undefined ? scroller.current.scrollHeight : 0;
  }
  const status = session?.demo ? '演示' : session?.endedAt ? '已结束' : summary;
  return <section className={styles.transcriptPanel} aria-label="实时转写">
    <header className={styles.panelHeader}>
      <div><AudioLines size={20} /><h2>实时转写</h2>
        <span className={status === '采集中' ? styles.liveStatus : styles.statusNeutral}>{status}</span>
      </div>
      {active && <button type="button" className={styles.textButton} aria-pressed={choosing} disabled={!choosing && (!transcripts.length || blocked)}
        title={blocked ? '请先处理已输入的问题或截图' : '勾选多段转写后，在底部统一提问'}
        onClick={() => { setSelecting(!choosing); setSelected([]); }}>
        {choosing ? <><X size={15}/>取消选段</> : <><span className={styles.selectIcon}/>选段提问</>}
      </button>}
    </header>
    <div className={styles.transcriptScroll} ref={scroller} onScroll={e => {
      const el = e.currentTarget;
      pinned.current = !anchor && el.scrollHeight - el.scrollTop - el.clientHeight < 36;
      setAway(!pinned.current);
    }}>
      {!transcripts.length && !recording ? <div className={styles.emptyTranscript}>
        <div className={styles.waveIllustration} aria-hidden="true">{[12, 24, 39, 58, 35, 78, 49, 30, 56, 23, 14].map((height, i) => <i key={i} style={{ height }} />)}</div>
        <h3>从一段对话开始</h3><p>选择声音来源，开始实时转写。<br />也可以直接输入问题。</p>
        {!session && <button className={styles.secondary} onClick={onDemo}><Play size={13} />先看看演示</button>}
      </div> : <>
        {transcripts.length > pageSize && <div className={styles.tools}>
          <button disabled={!start} onClick={() => show(Math.max(0, start - pageSize))}>更早</button>
          <span>{start + 1}–{Math.min(start + pageSize, transcripts.length)} / {transcripts.length}</span>
          <button disabled={!anchor} onClick={() => show(start + 2 * pageSize >= transcripts.length ? undefined : start + pageSize)}>更新</button>
        </div>}
        {transcripts.slice(start, start + pageSize).map((t, i) => <Row key={t.id} item={t}
          index={start + i} selecting={choosing} checked={selected.includes(t.id)} toggle={toggle}
          highlighted={!!highlight?.includes(t.id)} />)}
        {!anchor && (['system', 'mic'] as const).map(source => interim[source] && <article className={styles.interim} key={source}><span>{source === 'system' ? '系统声音' : '麦克风'} · 识别中</span><p>{interim[source]}<i className={styles.cursor} /></p></article>)}
      </>}
    </div>
    <footer className={styles.transcriptFooter}>
      {choosing ? <span>已选 {selected.length} / 100 段</span> :
        recording ? <span><AudioLines size={20} />正在聆听</span> : <span>共 {transcripts.length} 段</span>}
      <button disabled={!away && !anchor} onClick={() => show()}><ArrowDown size={16}/>回到最新</button>
    </footer>
  </section>;
}
