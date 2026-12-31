import { useEffect, useEffectEvent, useLayoutEffect, useRef, useState, type CSSProperties } from 'react';
import { ArrowDownToLine, ArrowUpRight, AudioLines, ChevronLeft, ChevronRight, Maximize2, Pause, SlidersHorizontal, Sparkles, X } from 'lucide-react';
import { api } from '../api';
import { shortcutLabel, shortcutsFor } from '../shared/shortcuts';
import type { OverlayCommand, Snapshot } from '../shared/types';
import { AnswerText } from './Markdown';
import { usePreference } from './Workspace';
import styles from './App.module.css';
import overlay from './Overlay.module.css';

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
  const settings = useRef<HTMLDialogElement>(null);
  const [fontSize, setFontSize] = usePreference('overlay-font-size', 16, 12, 24);
  const [opacity, setOpacity] = usePreference('overlay-opacity', 100, 45, 100);
  const [bodyOnly, setBodyOnly] = usePreference('overlay-body-only', 0, 0, 1);
  const [pausing, setPausing] = useState(false);
  const canFade = state.platform === 'win32' || state.platform === 'darwin';
  const applyError = useEffectEvent(onError);
  useEffect(() => {
    if (canFade) void api.setOverlayOpacity(opacity / 100).catch(applyError);
  }, [canFade, opacity]);

  async function pause() {
    setPausing(true);
    try { await api.pauseCapture(); }
    catch (value) { onError(value); }
    finally { setPausing(false); }
  }

  function navigate(command: OverlayCommand) {
    setReadingId(id => {
      if (command === 'latest' || last < 1) return undefined;
      const target = position(id) + (command === 'previous' ? -1 : 1);
      return target >= last ? undefined : answers[Math.max(0, target)].id;
    });
  }

  // 流式更新期间保持同一组监听器，翻题只影响悬浮窗，不触发提问或取消。
  const onShortcut = useEffectEvent(navigate);
  // 在新会话的第一帧可见前绑定，避免刚打开窗口时漏掉首次翻题。
  useLayoutEffect(() => {
    const unsubscribe = api.onOverlayShortcut(onShortcut);
    const onKey = (event: KeyboardEvent) => {
      // 设置中的左右键交给原生滑杆处理。
      if (settings.current?.open) return;
      if (event.defaultPrevented || event.isComposing || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
      if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
      event.preventDefault();
      onShortcut(event.key === 'ArrowLeft' ? 'previous' : 'next');
    };
    window.addEventListener('keydown', onKey);
    return () => { window.removeEventListener('keydown', onKey); unsubscribe(); };
  }, []);

  function shortcutTitle(command: OverlayCommand) {
    const keys = shortcutLabel(shortcutsFor(state.settings)[command], state.platform);
    const local = command === 'previous' ? '，窗口内按 ←' : command === 'next' ? '，窗口内按 →' : '';
    return (state.overlayShortcuts?.includes(command) ? keys : keys + ' 不可用') + local;
  }

  const showMain = () => void api.showMain().catch(onError);
  const streaming = answer?.status === 'streaming';
  const caption = streaming ? '正在生成' : state.session?.demo ? '演示内容' : reviewing ? '历史回答' : '最新回答';
  return <div className={styles.overlay}>
    <header className={styles.overlayHeader}>
      <span><AudioLines size={18} />{bodyOnly && answer ? caption : '参考回答'}</span>
      <div>
        {state.captureMode && <button className={overlay.pause} aria-label="暂停采集" title="暂停全部音频采集"
          disabled={pausing} onClick={() => void pause()}><Pause size={15} />{pausing ? '暂停中' : '暂停'}</button>}
        <button aria-label="阅读设置" title="阅读设置" aria-haspopup="dialog" onClick={() => settings.current?.showModal()}><SlidersHorizontal size={16} /></button>
        <button aria-label="返回工作台" title="返回工作台" onClick={showMain}><Maximize2 size={15} /></button>
        <button aria-label="隐藏悬浮窗" title="隐藏悬浮窗" onClick={() => void api.toggleOverlay().catch(onError)}><X size={17} /></button>
      </div>
    </header>
    <dialog className={overlay.settings} ref={settings} aria-labelledby="reading-title">
      <h2 id="reading-title">阅读设置</h2>
      <label>正文字号
        <input type="range" aria-label="正文字号" min="12" max="24" value={fontSize} onChange={e => setFontSize(e.target.valueAsNumber)} />
        <span>{fontSize} px</span>
      </label>
      <label>不透明度
        <input type="range" aria-label="窗口不透明度" min="45" max="100" step="5" value={canFade ? opacity : 100}
          disabled={!canFade} onChange={e => setOpacity(e.target.valueAsNumber)} />
        <span>{canFade ? opacity : 100}%</span>
      </label>
      {!canFade && <p>仅 Windows 和 macOS 支持调节窗口透明度。</p>}
      <label className={overlay.mode}><input type="checkbox" checked={!!bodyOnly} onChange={e => setBodyOnly(Number(e.target.checked))} />仅显示正文</label>
      <div>
        <button onClick={() => { setFontSize(16); setBodyOnly(0); if (canFade) setOpacity(100); }}>恢复默认</button>
        <button className={styles.primary} onClick={() => settings.current?.close()}>完成</button>
      </div>
    </dialog>
    <div key={answer?.id} className={`${styles.overlayBody} ${overlay.content} ${bodyOnly ? overlay.compact : ''}`}
      style={{ '--reading-size': fontSize + 'px' } as CSSProperties}>
      {answer ? <>
        {!bodyOnly && <><span className={styles.eyebrow}>{caption}</span><h2>{answer.question}</h2></>}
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
    {(!bodyOnly || state.captureMode) && <footer className={styles.overlayFooter}>
      <span><i className={recording ? styles.liveDot : styles.dot} />{!state.captureMode ? '未采集' : (['system', 'mic'] as const)
        .filter(s => state.captureMode === 'dual' || s === state.captureMode)
        .map(s => (s === 'mic' ? '麦克风' : '系统声') + ' · ' + ({ listening: '采集中', connecting: '连接中', error: '断开', idle: '暂停' })[state.asr[s]]).join('  /  ')}</span>
      <button onClick={showMain}>返回工作台 <ArrowUpRight size={14} /></button>
    </footer>}
  </div>;
}
