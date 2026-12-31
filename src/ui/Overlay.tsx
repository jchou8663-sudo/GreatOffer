import { useEffect, useEffectEvent, useState } from 'react';
import { ArrowDownToLine, ArrowUpRight, AudioLines, ChevronLeft, ChevronRight, Maximize2, Sparkles, X } from 'lucide-react';
import { api } from '../api';
import { OVERLAY_SHORTCUTS, type OverlayCommand, type Snapshot } from '../shared/types';
import { AnswerText } from './Markdown';
import styles from './App.module.css';

interface OverlayProps {
  state: Snapshot;
  recording: boolean;
  error: string | null;
  onError: (error: unknown) => void;
}

export function Overlay({ state, recording, error, onError }: OverlayProps) {
  const answers = state.session?.answers ?? [];
  const last = answers.length - 1;
  // 未选定历史回答时跟随最新。用 ID 保持阅读位置，若已超过保留上限则停在最早可见题。
  const [readingId, setReadingId] = useState<string>();
  const position = (id?: string) => id === undefined ? last : Math.max(0, answers.findIndex(a => a.id === id));
  const index = position(readingId);
  const answer = answers[index];
  const reviewing = index < last;

  function navigate(command: OverlayCommand) {
    setReadingId(id => {
      if (command === 'latest' || last < 1) return undefined;
      const target = position(id) + (command === 'previous' ? -1 : 1);
      return target >= last ? undefined : answers[Math.max(0, target)].id;
    });
  }

  // 流式更新期间保持同一组监听器，翻题只影响悬浮窗，不触发提问或取消。
  const onShortcut = useEffectEvent(navigate);
  useEffect(() => {
    const unsubscribe = api.onOverlayShortcut(onShortcut);
    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
      if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
      event.preventDefault();
      onShortcut(event.key === 'ArrowLeft' ? 'previous' : 'next');
    };
    window.addEventListener('keydown', onKey);
    return () => { window.removeEventListener('keydown', onKey); unsubscribe(); };
  }, []);

  function shortcutTitle(command: OverlayCommand) {
    const keys = OVERLAY_SHORTCUTS[command].replace('CommandOrControl', state.platform === 'darwin' ? 'Command' : 'Ctrl');
    const local = command === 'previous' ? '，窗口内按 ←' : command === 'next' ? '，窗口内按 →' : '';
    return (state.overlayShortcuts?.includes(command) ? keys : keys + ' 不可用') + local;
  }

  const showMain = () => void api.showMain().catch(onError);
  const streaming = answer?.status === 'streaming';
  return <div className={styles.overlay}>
    <header className={styles.overlayHeader}>
      <span><AudioLines size={18} />参考回答</span>
      <div>
        <button aria-label="返回工作台" onClick={showMain}><Maximize2 size={15} /></button>
        <button aria-label="隐藏悬浮窗" onClick={() => void api.toggleOverlay().catch(onError)}><X size={17} /></button>
      </div>
    </header>
    <div key={answer?.id} className={styles.overlayBody}>
      {answer ? <>
        <span className={styles.eyebrow}>{streaming ? '正在生成' : state.session?.demo ? '演示内容' : reviewing ? '历史回答' : '回答参考'}</span>
        <h2>{answer.question}</h2>
        <AnswerText text={answer.text} streaming={streaming} />
        {answer.status === 'cancelled' && <p className={styles.smallNote}>生成已停止，以上内容已保留。</p>}
        {answer.error && <p role="alert" className={styles.fieldError}>{answer.error}</p>}
      </> : <div className={styles.emptyCompact}>
        <Sparkles size={25} /><h2>留一点空间给思考</h2><p>在工作台提问后，参考回答会同步到这里。</p>
      </div>}
    </div>
    {error && <p role="alert" className={styles.fieldError}>{error}</p>}
    {last > 0 && <nav className={styles.overlayNav} aria-label="切换回答">
      <button disabled={index === 0} title={shortcutTitle('previous')} onClick={() => navigate('previous')}>
        <ChevronLeft size={16} />上一题
      </button>
      <span aria-live="polite">{index + 1} / {answers.length}</span>
      <button disabled={!reviewing} title={shortcutTitle('next')} onClick={() => navigate('next')}>
        下一题<ChevronRight size={16} />
      </button>
      {reviewing ? <button className={styles.jumpLatest} title={shortcutTitle('latest')} onClick={() => navigate('latest')}>
        <ArrowDownToLine size={15} />回到最新
      </button> : <span className={styles.following}>跟随最新</span>}
    </nav>}
    <footer className={styles.overlayFooter}>
      <span><i className={recording ? styles.liveDot : styles.dot} />{!state.captureMode ? '未采集' : (['system', 'mic'] as const)
        .filter(s => state.captureMode === 'dual' || s === state.captureMode)
        .map(s => (s === 'mic' ? '麦克风' : '系统声') + ' · ' + ({ listening: '采集中', connecting: '连接中', error: '断开', idle: '暂停' })[state.asr[s]]).join('  /  ')}</span>
      <button onClick={showMain}>返回工作台 <ArrowUpRight size={14} /></button>
    </footer>
  </div>;
}
