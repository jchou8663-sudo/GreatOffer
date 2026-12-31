import { useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { Camera, Crop, GripVertical, RotateCcw, Sparkles, Square, X, ZoomIn } from 'lucide-react';
import styles from './App.module.css';

// 只存界面尺寸，不持久化会话草稿、截图或凭据。
export function usePreference(key: string, initial: number, min: number, max: number) {
  const clamp = (n: number) => Math.min(max, Math.max(min, Math.round(n)));
  const [value, setValue] = useState(() => {
    try {
      const raw = localStorage.getItem(key);
      if (raw && Number.isFinite(Number(raw))) return clamp(Number(raw));
    } catch { /* 一些预览环境禁用本地存储。 */ }
    return initial;
  });
  function update(n: number) {
    const next = clamp(n);
    setValue(next);
    try { localStorage.setItem(key, String(next)); return true; }
    catch { return false; } // 当前窗口仍可调整。
  }
  return [value, update] as const;
}

export function SplitPanels({ transcript, answer }: { transcript: ReactNode; answer: ReactNode }) {
  const [width, resize] = usePreference('transcript-width', 39, 30, 55);
  const container = useRef<HTMLDivElement>(null);
  return <div className={styles.splitPanels} ref={container} style={{ '--split': width + '%' } as CSSProperties}>
    {transcript}
    <div className={styles.divider} role="separator" tabIndex={0} aria-label="调整转写栏宽度" aria-orientation="vertical"
      aria-valuenow={width} aria-valuemin={30} aria-valuemax={55} title="拖动调整宽度，双击恢复默认"
      onPointerDown={e => { if (e.button === 0) e.currentTarget.setPointerCapture(e.pointerId); }}
      onPointerMove={e => {
        if (!e.currentTarget.hasPointerCapture(e.pointerId)) return;
        const box = container.current!.getBoundingClientRect();
        resize((e.clientX - box.left) * 100 / box.width);
      }}
      onDoubleClick={() => resize(39)}
      onKeyDown={e => {
        if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight' && e.key !== 'Home') return;
        e.preventDefault();
        resize(e.key === 'Home' ? 39 : width + (e.key === 'ArrowLeft' ? -2 : 2));
      }}>
      <GripVertical size={17} />
    </div>
    {answer}
  </div>;
}

type Point = { x: number; y: number };

function Attachment({ src, change }: { src: string; change: (value?: string) => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const image = useRef<HTMLImageElement>(null);
  const [start, setStart] = useState<Point>();
  const [end, setEnd] = useState<Point>();
  const [problem, setProblem] = useState('');
  function point(x: number, y: number) {
    const box = image.current!.getBoundingClientRect();
    const unit = (n: number) => Math.max(0, Math.min(1, n));
    return { x: unit((x - box.left) / box.width), y: unit((y - box.top) / box.height) };
  }
  const box = start && end && {
    x: Math.min(start.x, end.x), y: Math.min(start.y, end.y),
    w: Math.abs(start.x - end.x), h: Math.abs(start.y - end.y),
  };
  function clear() { setStart(undefined); setEnd(undefined); setProblem(''); }
  function crop() {
    const img = image.current!;
    if (!box) return;
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(box.w * img.naturalWidth);
    canvas.height = Math.round(box.h * img.naturalHeight);
    if (canvas.width < 2 || canvas.height < 2) return setProblem('选区过小，请重新框选。');
    const ctx = canvas.getContext('2d');
    if (!ctx) return setProblem('无法裁剪截图，请重试。');
    ctx.drawImage(img, box.x * img.naturalWidth, box.y * img.naturalHeight, canvas.width, canvas.height, 0, 0, canvas.width, canvas.height);
    change(canvas.toDataURL('image/jpeg', 0.9));
    dialog.current?.close();
  }
  return <div className={styles.attachment}>
    <button type="button" onClick={() => dialog.current?.showModal()}>
      <img src={src} alt="待发送的主屏幕截图" /><ZoomIn size={16} />预览与裁剪
    </button>
    <span>仅点击「发送截图并回答」时发送</span>
    <button type="button" aria-label="移除截图" onClick={() => change()}><X size={17} /></button>
    <dialog ref={dialog} aria-label="预览与裁剪" className={styles.preview} onClose={clear}>
      <header>拖动框选要保留的区域<button type="button" aria-label="关闭预览" onClick={() => dialog.current?.close()}><X size={18} /></button></header>
      <div className={styles.cropArea}
        onPointerDown={e => {
          if (e.button !== 0) return;
          e.currentTarget.setPointerCapture(e.pointerId);
          clear(); setStart(point(e.clientX, e.clientY));
        }}
        onPointerMove={e => { if (e.currentTarget.hasPointerCapture(e.pointerId)) setEnd(point(e.clientX, e.clientY)); }}
        onPointerUp={e => { if (start) setEnd(point(e.clientX, e.clientY)); }} onPointerCancel={clear}>
        <img ref={image} src={src} alt="截图预览" draggable={false} />
        {box && <div style={{ left: box.x * 100 + '%', top: box.y * 100 + '%', width: box.w * 100 + '%', height: box.h * 100 + '%' }} />}
      </div>
      <footer>{problem && <span role="alert">{problem}</span>}
        <button type="button" className={styles.secondary} onClick={clear}><RotateCcw size={15} />重置选区</button>
        <button type="button" className={styles.primary} disabled={!box?.w || !box.h} onClick={crop}><Crop size={15}/>应用裁剪</button>
      </footer>
    </dialog>
  </div>;
}

interface ComposerProps {
  question: string; setQuestion: (text: string) => void;
  screenshot?: string; setScreenshot: (src?: string) => void;
  selected: number; busy: boolean; generating: boolean; canCut: boolean;
  shortcut: string;
  onSubmit: () => void; onCapture: () => void; onStop: () => void;
}
export function Composer({ question, setQuestion, screenshot, setScreenshot, selected, busy, generating, canCut,
  shortcut, onSubmit, onStop, onCapture }: ComposerProps) {
  const text = !!question.trim();
  const action = screenshot ? '发送截图并回答' : selected ? '回答选中的 ' + selected + ' 段' : text || !canCut ? '生成回答' : '立即回答';
  const label = generating && !screenshot ? (selected ? '选中 ' + selected + ' 段排队' : '加入待答') : action;
  return <form className={styles.composer} onSubmit={e => { e.preventDefault(); onSubmit(); }}>
    {screenshot && <Attachment src={screenshot} change={setScreenshot} />}
    <div className={styles.composerBottom}>
      <button type="button" className={styles.captureImage} disabled={busy || !!selected} onClick={onCapture}
        title={selected ? '请先取消选段' : '截取主屏幕，可预览和裁剪'} aria-label="截图提问"><Camera size={19} /><span>截图提问</span></button>
      <textarea id="question" aria-label="输入面试问题" rows={1} maxLength={8000} value={question}
        disabled={!!selected || busy} onChange={e => setQuestion(e.target.value)}
        placeholder={selected ? '正在使用选中的转写，取消选段后可手动输入' : screenshot ? '可补充截图中的问题…' : '输入问题，或直接回答刚才的提问…'}
        />
      {generating && <button className={styles.secondary} type="button" disabled={busy} onClick={onStop}><Square size={13} />停止生成</button>}
      <button className={styles.primary} type="submit" disabled={busy || (generating && !!screenshot) || (!text && !selected && !screenshot && !canCut)}>
        <Sparkles size={17} />{label}{!screenshot && <kbd>{shortcut}</kbd>}
      </button>
    </div>
  </form>;
}
