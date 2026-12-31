import { useEffect, useEffectEvent, useRef, useState } from 'react';
import { ArrowDown, ChartNoAxesColumn, ChevronDown, ChevronLeft, ChevronRight, Copy, List, RotateCcw, Search, Sparkle, X } from 'lucide-react';
import type { Answer } from '../shared/types';
import { AnswerLatency, SessionLatency } from './Latency';
import { AnswerText } from './Markdown';
import common from './App.module.css';
import styles from './AnswerPanel.module.css';

interface AnswerPanelProps {
  answers: Answer[];
  demo: boolean;
  onRetry?: (answer: Answer) => void;
  onCopy: (text: string) => Promise<void>;
  onError: (error: unknown) => void;
  onSelect: (answer: Answer | undefined) => void;
}

const number = (n: number) => String(n).padStart(2, '0');
const status = { streaming: '生成中', complete: '已完成', cancelled: '已停止', error: '失败', truncated: '已截断' };

export function AnswerPanel({ answers, demo, onRetry, onCopy, onError, onSelect }: AnswerPanelProps) {
  // 未固定阅读位置时始终展示新题的开头。分别记录当前题和已看过的最新题，翻旧题不增加未读数。
  const [reading, setReading] = useState<{ id: string; seen: string }>();
  const [directory, setDirectory] = useState(false);
  const [timings, setTimings] = useState(false);
  const last = answers.length - 1;
  const index = reading ? Math.max(0, answers.findIndex(a => a.id === reading.id)) : last;
  const seen = reading ? answers.findIndex(a => a.id === reading.seen) : last;
  const unread = last - Math.max(index, seen);
  const answer = answers[index];
  const streaming = answer?.status === 'streaming';
  const hasMetrics = answer?.metrics || answers.some(a => a.status === 'complete' && a.metrics);
  const jumpLabel = unread > 0 ? `${unread} 条新回答` : index < last ? '回到最新' : '恢复跟随';

  // 题目切换才更新转写高亮，避免每个流式片段都触发左侧重绘。
  const notifySelection = useEffectEvent(() => onSelect(answer));
  useEffect(() => { notifySelection(); }, [answer?.id]);

  function select(target: number) {
    setReading(target === last ? undefined : { id: answers[target].id, seen: answers[Math.max(target, seen)].id });
  }

  return <section className={`${common.answerPanel} ${styles.panel}`} aria-label="参考回答">
    <header className={common.panelHeader}>
      <div><Sparkle size={21} className={common.accentIcon} /><h2>参考回答</h2>
        {demo && <span className={common.demoTag}>预置演示</span>}
      </div>
      <div className={styles.actions}>
        <button className={common.textButton} aria-label="题目目录" title="题目目录" aria-haspopup="dialog"
          disabled={!answer} onClick={() => setDirectory(true)}><List size={16} /><span>题目目录</span></button>
        {answer && onRetry && !answer.hasImage && <button className={common.textButton} aria-label="重新生成" title="重新生成"
          onClick={() => { setReading(undefined); onRetry(answer); }}><RotateCcw size={16} /><span>重新生成</span></button>}
        <button className={common.textButton} aria-label="复制回答" title="复制回答" disabled={!answer?.text}
          onClick={() => void onCopy(answer.text).catch(onError)}><Copy size={16} /><span>复制</span></button>
      </div>
    </header>
    <div key={answer?.id} className={styles.reader} role="region" aria-label="回答内容" tabIndex={0}
      onScroll={({ currentTarget: node }) => {
        // 用户上滚回读或读到一半时固定本题。只有主动滚到底部或点「恢复跟随」才再次自动切题。
        if (!answer || index !== last) return;
        const atEnd = node.scrollHeight - node.scrollTop - node.clientHeight < 2;
        if (atEnd && reading) setReading(undefined);
        else if (!atEnd && !reading) setReading({ id: answer.id, seen: answer.id });
      }}>
      {answer ? <>
        <h3>{answer.question}</h3>
        {answer.hasImage && onRetry && <p className={common.smallNote}>截图未保存，如需重试请重新截图。</p>}
        <AnswerText text={answer.text} streaming={streaming} />
        {streaming && <div className={common.generating} role="status"><span className={common.liveDot} />正在生成</div>}
        {answer.status === 'cancelled' && <p className={common.smallNote}>生成已停止，以上内容已保留。</p>}
        {answer.error && <p className={common.fieldError} role="alert">{answer.error}</p>}
      </> : <div className={styles.empty}>
        <Sparkle size={30} /><h3>等待第一个问题</h3><p>提问后，关键词和参考回答会显示在这里。</p>
      </div>}
    </div>
    {answer && <>
      {timings && hasMetrics && <div className={styles.timings}>
        <div><strong>第 {number(index + 1)} 题</strong><SessionLatency answers={answers} /></div>
        {answer.metrics ? <AnswerLatency metrics={answer.metrics} /> : <p>本题没有耗时记录</p>}
      </div>}
      <footer className={styles.footer}>
        <button className={styles.expand} aria-label="耗时详情" title={hasMetrics ? '耗时详情' : '暂无耗时记录'}
          disabled={!hasMetrics} aria-expanded={timings && !!hasMetrics} onClick={() => setTimings(!timings)}>
          <ChartNoAxesColumn size={16} /><span>耗时详情</span><ChevronDown size={14} />
        </button>
        <nav aria-label="切换回答">
          <button aria-label="上一题" title="上一题" disabled={index <= 0} onClick={() => select(index - 1)}><ChevronLeft size={15} /><span>上一题</span></button>
          <span>{number(index + 1)} / {number(answers.length)}</span>
          <button aria-label="下一题" title="下一题" disabled={index === last} onClick={() => select(index + 1)}><span>下一题</span><ChevronRight size={15} /></button>
        </nav>
        <div aria-live="polite" className={styles.follow}>
          {reading ? <button aria-label={jumpLabel} title={index < last ? '回到最新回答' : '恢复跟随新回答'}
            className={unread > 0 ? styles.unread : undefined} onClick={() => select(last)}>
            <ArrowDown size={16} />{unread > 0 && unread}<span>{unread > 0 ? '条新回答' : jumpLabel}</span>
          </button> : <span>跟随最新</span>}
        </div>
      </footer>
    </>}
    {directory && <QuestionDirectory answers={answers} current={index} onSelect={select} onClose={() => setDirectory(false)} />}
  </section>;
}

function QuestionDirectory({ answers, current, onSelect, onClose }: {
  answers: Answer[]; current: number; onSelect: (index: number) => void; onClose: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const active = useRef<HTMLButtonElement>(null);
  const [query, setQuery] = useState('');
  const filter = query.trim().toLowerCase();
  const items = answers.map((item, index) => ({ item, index }))
    .filter(({ item }) => item.question.toLowerCase().includes(filter));

  useEffect(() => {
    dialog.current?.showModal();
    input.current?.focus();
    active.current?.scrollIntoView({ block: 'nearest' });
  }, []);
  function choose(index: number) {
    onSelect(index);
    dialog.current?.close();
  }
  return <dialog className={styles.directory} aria-labelledby="question-list-title" ref={dialog} onClose={onClose}>
    <header><h2 id="question-list-title">题目目录</h2>
      <button className={common.iconButton} aria-label="关闭题目目录" onClick={() => dialog.current?.close()}><X size={18} /></button>
    </header>
    <label><Search size={16} /><input ref={input} type="search" value={query} aria-label="搜索题目" placeholder="搜索题干"
      onChange={e => setQuery(e.target.value)} onKeyDown={e => {
        if (e.key !== 'Enter' || e.nativeEvent.isComposing || !items.length || e.altKey || e.metaKey || e.ctrlKey || e.shiftKey) return;
        e.preventDefault();
        choose(items[0].index);
      }} /></label>
    <div className={styles.results}>
      {items.map(({ item, index }) => <button key={item.id} ref={index === current ? active : undefined}
        aria-current={index === current} title={item.question} onClick={() => choose(index)}>
        <span>{number(index + 1)}</span><span>{item.question}</span><span data-status={item.status}>{status[item.status]}</span>
      </button>)}
      {!items.length && <p role="status">没有匹配的题目</p>}
    </div>
  </dialog>;
}
