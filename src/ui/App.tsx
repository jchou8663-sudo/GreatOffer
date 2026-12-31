import { useEffect, useRef, useState, type CSSProperties } from 'react';
import { AudioLines, Check, CircleHelp, Download, FileText, History, LayoutDashboard, Menu, PanelTop, Plus, Settings2, Square, X } from 'lucide-react';
import { api, isDesktop } from '../api';
import { useAudioControls } from './AudioControls';
import { AnswerPanel } from './AnswerPanel';
import { TranscriptPanel } from './TranscriptPanel';
import { applyUpdate } from '../shared/updates';
import { emptySnapshot, type StateUpdate, type Snapshot, type Answer, type CaptureMode, type ProfileChange } from '../shared/types';
import { shortcutLabel, shortcutsFor, matchesShortcut } from '../shared/shortcuts';
import { Overlay } from './Overlay';
import { SettingsPage, type ContextDraft } from './Settings';
import { ProfileBar } from './Profiles';
import type { SettingsGuard } from './SettingsGuard';
import { HistoryPage } from './HistoryPage';
import { Composer, SplitPanels, usePreference } from './Workspace';
import styles from './App.module.css';

type Page = 'workspace' | 'context' | 'settings' | 'history';
const date = (at: number) => new Date(at).toLocaleString('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' });
const errorMessage = (error: unknown) => (error instanceof Error ? error.message : String(error)).replace(/^Error invoking remote method '[^']+': Error: /, '');
const navigation = [
  { id: 'workspace', label: '练习工作台', icon: LayoutDashboard },
  { id: 'context', label: '个人背景', icon: FileText },
  { id: 'history', label: '会话记录', icon: History },
] as const;

export function App() {
  const [state, setState] = useState<Snapshot>(emptySnapshot);
  const [page, setPage] = useState<Page>('workspace');
  const [target, setTarget] = useState<'llm' | 'asr'>();
  const [contextDraft, setContextDraft] = useState<ContextDraft>();
  const settingsGuard = useRef<SettingsGuard>(null);
  const [drawer, setDrawer] = useState(false);
  const [font, setFont] = usePreference('reading-size', 16, 14, 24);
  const [error, setError] = useState('');
  const [toast, setToast] = useState('');
  const [busy, setBusy] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [question, setQuestion] = useState('');
  const [screenshot, setScreenshot] = useState<string>();
  const [selected, setSelected] = useState<string[]>([]);
  const [reading, setReading] = useState<Answer>();
  const askRef = useRef<() => void>(() => {});
  const isOverlay = window.location.hash === '#/overlay';
  const onError = (value: unknown) => setError(errorMessage(value));
  const { settings, session, queue, captureMode } = state;
  const active = !!session && !session.endedAt;
  const focus = page === 'workspace' && !!session;
  const generating = session?.answers.at(-1)?.status === 'streaming';
  const previousMode = useRef<CaptureMode | null>(null);
  const keys = shortcutsFor(settings);
  const keyLabel = shortcutLabel(keys.answer, state.platform);
  const autoPending = queue.filter(item => !item.manual).length;
  function beforeLeaving(action: () => void) {
    if (settingsGuard.current) settingsGuard.current.requestLeave(action);
    else action();
  }
  useEffect(() => {
    if (!isOverlay) return api.onCloseRequest?.(() => beforeLeaving(() => api.continueClose()));
  }, [isOverlay]);
  function showPage(to: Page, field?: 'llm' | 'asr') {
    setPage(to); setTarget(field); setDrawer(false);
  }
  function navigate(to: Page, field?: 'llm' | 'asr') {
    if (to === page) showPage(to, field);
    else beforeLeaving(() => showPage(to, field));
  }
  function configure(field: 'asr' | 'llm') { navigate('settings', field); }
  const { controls, stopAll, recording, preferredSource, captureButton, summary, mode, invalidateChecks } =
    useAudioControls(state, onError, isOverlay, {
      autoBusy: busy || !loaded, answerKey: keyLabel, onConfigure: configure,
      onAuto: () => {
        if (settings.autoAnswer && autoPending && !window.confirm(`关闭自动回答将清除 ${autoPending} 个自动待答问题，是否继续？`)) return;
        void perform(() => api.setAutoAnswer(!settings.autoAnswer));
      },
      onBeforeStart: (): boolean => !busy && (!autoPending || mode === previousMode.current ||
        window.confirm(`切换采集模式将清除 ${autoPending} 个自动待答问题，是否继续？`)),
    });
  const canCut = active && !!captureMode && state.asr[preferredSource] === 'listening';
  const queueReady = canCut || queue.some(item => item.manual);

  useEffect(() => {
    // 初始快照在途时暂存增量，避免悬浮窗刚打开时漏掉新片段。
    let buffer: StateUpdate[] | undefined = [];
    const unsubscribe = api.onSnapshot(value => {
      if (buffer) buffer.push(value);
      else setState(previous => applyUpdate(previous, value));
    });
    void api.snapshot().then(value => {
      setState((buffer ?? []).reduce<Snapshot>(applyUpdate, value));
      buffer = undefined;
      setLoaded(true);
    }).catch(onError);
    const unshortcut = api.onAnswerShortcut(() => { if (!isOverlay) askRef.current(); });
    return () => { unsubscribe(); unshortcut(); };
  }, [isOverlay]);
  useEffect(() => {
    if (isOverlay) return;
    return api.onPauseCapture?.(() => { void stopAll().catch(onError); });
  }, [isOverlay]);
  useEffect(() => {
    if (captureMode) { previousMode.current = captureMode; setDrawer(false); }
  }, [captureMode]);
  function clearDraft() { setQuestion(''); setScreenshot(undefined); setSelected([]); }
  // 首次开始采集时保留用户先写好的问题，结束、切换已有会话或模型服务时清除。
  const prior = useRef({ id: session?.id, endpoint: settings.baseUrl });
  useEffect(() => {
    if (session?.endedAt || (prior.current.id && prior.current.id !== session?.id) ||
        prior.current.endpoint !== settings.baseUrl) clearDraft();
    prior.current = { id: session?.id, endpoint: settings.baseUrl };
  }, [session?.id, session?.endedAt, settings.baseUrl]);
  useEffect(() => {
    if (!toast) return;
    const timer = setTimeout(() => setToast(''), 3500); return () => clearTimeout(timer);
  }, [toast]);

  async function perform(action: () => Promise<unknown>): Promise<boolean> {
    if (busy) return false;
    setBusy(true); setError('');
    try { await action(); return true; }
    catch (value) { onError(value); return false; }
    finally { setBusy(false); }
  }
  function pendingLosses() {
    return [generating && '停止当前回答', queue.length && `清除 ${queue.length} 个待答问题`,
      (question.trim() || screenshot || selected.length) && '清除未发送的内容'].filter(Boolean);
  }
  function confirmEnd(switching: boolean) {
    const pending = pendingLosses();
    if (!pending.length && (!switching || !active)) return true;
    return window.confirm((switching ? (active ? '切换将结束当前会话' : '切换会话') : '结束并保存会话') +
      (pending.length ? '，同时会' + pending.join('、') : '') + '。是否继续？');
  }
  async function changeProfile(change: ProfileChange) {
    const warnings = pendingLosses();
    if (active) warnings.unshift('结束并保存当前练习，另开一场');
    if (captureMode) warnings.unshift('停止采集');
    const deleting = change.type === 'delete';
    const name = change.type === 'create' ? change.profile.profileName :
      state.profiles.find(p => p.profileId === change.profileId)?.profileName;
    const title = deleting ? `删除「${name}」后无法恢复。将启用上一次使用的方案，保留历史会话。` : `切换到「${name}」。`;
    if ((deleting || warnings.length) &&
        !window.confirm(title + (warnings.length ? '这将' + warnings.join('、') + '。' : '') + '是否继续？')) return false;
    return perform(async () => {
      if (active) await stopAll();
      await api.changeProfile(change, active ? session.id : undefined);
      clearDraft();
      if (page === 'workspace') setToast('面试方案已切换');
    });
  }
  function switchSession(action: () => Promise<void>) {
    beforeLeaving(() => void perform(async () => {
      if (!confirmEnd(true)) return;
      await stopAll();
      await action();
      clearDraft(); showPage('workspace');
    }));
  }
  function newSession() { switchSession(() => api.newSession()); }
  function demo() { switchSession(() => api.demo()); }
  function openSession(id: string) {
    if (session?.id === id) { navigate('workspace'); return; }
    switchSession(() => api.openSession(id));
  }
  function endSession() {
    if (!confirmEnd(false)) return;
    void perform(async () => { await stopAll(); await api.endSession(); setToast('会话已结束并保存'); });
  }
  function ask() {
    if (busy || !loaded || page !== 'workspace' || session?.endedAt || (generating && screenshot)) return;
    const prompt = question.trim() || (screenshot ? '请分析截图中的问题，给出清晰的解答和思路。' : '');
    if (!prompt && !canCut && !selected.length) { setError('请先输入问题，或选择已确认的转写。'); return; }
    void perform(async () => {
      if (!settings.llmKeySet) { configure('llm'); throw new Error('请先配置回答模型的 API 密钥'); }
      if (!session) await api.newSession();
      const sessionId = session?.id ?? (await api.snapshot()).session?.id;
      if (!sessionId) throw new Error('会话未就绪');
      if (selected.length) await api.answer({ sessionId, question: '', transcriptIds: selected, enqueue: true });
      else if (prompt) await api.answer({ sessionId, question: prompt, image: screenshot, enqueue: !screenshot });
      else await api.cutQuestion(sessionId, preferredSource, true);
      clearDraft();
    });
  }
  function blockImage() { setError('请核对截图并点击「发送截图并回答」发送'); }
  askRef.current = () => {
    if (!state.answerShortcut || !canCut || page !== 'workspace' || busy || drawer || document.querySelector('dialog[open], :popover-open')) return;
    if (screenshot) return blockImage();
    if (!document.hasFocus() && (question.trim() || selected.length || generating)) return;
    ask();
  };

  if (isOverlay) return <Overlay key={session?.id} state={state} recording={recording}
    error={error || state.notice || (captureMode && state.audioErrors[preferredSource])} onError={onError} />;

  const exportButton = <button className={styles.textButton} aria-label="导出当前会话" title="导出 Markdown" disabled={!session || busy}
    onClick={() => {
      setDrawer(false);
      void perform(async () => { if (await api.exportSession()) setToast('会话已导出'); });
    }}><Download size={16} />导出当前会话</button>;
  const brand = <div className={styles.brand}><AudioLines size={25} /><strong>面试工作台</strong></div>;
  return <div className={styles.app} style={{ '--reading-size': font + 'px' } as CSSProperties}
    onKeyDown={e => {
      if (e.key === 'Escape' && drawer) setDrawer(false);
      if (e.nativeEvent.isComposing || page !== 'workspace' || state.answerShortcut || drawer ||
          document.querySelector('dialog[open], :popover-open') || !matchesShortcut(keys.answer, e.nativeEvent, state.platform)) return;
      if (!selected.length && e.target !== document.getElementById('question')) return;
      e.preventDefault();
      if (e.repeat) return;
      if (screenshot) blockImage(); else ask();
    }}>
    <a className={styles.skipLink} href="#main-content">跳转到主要内容</a>
    {focus && drawer && <button className={styles.scrim} aria-label="收起导航" onClick={() => setDrawer(false)} />}
    {(!focus || drawer) && <aside className={styles.sidebar} aria-label="工作空间">
      <div className={styles.sideTitle}>{brand}{focus && <button className={styles.iconButton} aria-label="关闭导航" autoFocus onClick={() => setDrawer(false)}><X size={19}/></button>}</div>
      <button className={styles.newSession} disabled={busy || !loaded} onClick={newSession}><Plus size={17} />新建练习<span>↗</span></button>
      <nav className={styles.nav} aria-label="主导航">
        {navigation.map(item => <button key={item.id} className={page === item.id ? styles.navActive : ''} onClick={() => navigate(item.id)}
          aria-current={page === item.id ? 'page' : undefined}><item.icon size={18} />{item.label}{item.id === 'context' && contextDraft && ' · 未保存'}</button>)}
      </nav>
      <div className={styles.recent}><div className={styles.sidebarLabel}>最近的会话 <span>{state.history.length.toString().padStart(2, '0')}</span></div>
        {state.history.slice(0, 5).map(item => <button key={item.id} className={session?.id === item.id ? styles.recentActive : ''} disabled={busy} onClick={() => openSession(item.id)}>
          <span className={styles.recentDot} /><div><strong>{item.title}</strong><small>{date(item.startedAt)}{item.profile && ' · ' + item.profile.profileName}</small></div></button>)}
        {!state.history.length && <p className={styles.sidebarHint}>练习结束后，<br />随时回来复盘。</p>}
      </div>
      <div className={styles.sidebarBottom}>
        {session && exportButton}
        {focus && <button onClick={demo} aria-label="查看功能演示"><CircleHelp size={16} />查看功能演示</button>}
        <button className={page === 'settings' ? styles.navActive : ''} onClick={() => navigate('settings')}><Settings2 size={18} />服务与设置
          <span className={styles.settingsStatus}>{settings.llmKeySet && settings.asrKeySet ? <Check size={13} /> : '待配置'}</span></button>
        <div className={styles.version}><span>会话保存在本机</span><span>v{state.version}</span></div>
      </div>
    </aside>}
    <div className={styles.mainColumn} inert={focus && drawer}>
      {!focus && <header className={styles.topbar}>
        <div><h1>{page === 'workspace' ? '面试练习' : navigation.find(item => item.id === page)?.label || '服务与设置'}</h1></div>
        <div className={styles.topbarRight}>
          {active && <button className={styles.textButton} onClick={() => navigate('workspace')}>{summary} · 返回工作台</button>}
          <span className={styles.localBadge}>{isDesktop ? '桌面版' : '浏览器预览'}</span>
          <button aria-label="查看功能演示" title="查看功能演示" onClick={demo}><CircleHelp size={17} /></button>
        </div>
      </header>}
      {(error || state.notice) && <div className={styles.errorBanner} role="alert"><span>{error || state.notice}</span>
        <button aria-label="关闭提示" onClick={() => { setError(''); void api.dismissNotice().catch(onError); }}><X size={16} /></button></div>}
      {toast && <div className={styles.toast} role="status"><Check size={16} />{toast}</div>}
      <main id="main-content" className={styles.mainContent} key={page}>
        {page === 'workspace' && <div className={styles.workspace}>
          <header className={styles.captureBar}>
            {focus && <div className={styles.identity}>
              <button className={styles.iconButton} aria-label="打开导航" onClick={() => setDrawer(true)}><Menu size={20}/></button>{brand}
            </div>}
            <div className={styles.audioGroup}>{controls}</div>
            <div className={styles.captureActions}>
              {active && <Elapsed key={session.id} startedAt={session.startedAt} recording={recording} />}
              <button className={styles.overlayButton} aria-label="悬浮窗" title={state.shortcutRegistered ? shortcutLabel(keys.toggle, state.platform) : '悬浮窗快捷键未注册'}
                aria-pressed={state.overlayVisible} disabled={busy} onClick={() => void perform(() => api.toggleOverlay())}><PanelTop size={18} /><span>悬浮窗</span></button>
              {captureButton}
              {active && <button className={styles.end} title="结束并保存会话" aria-label="结束并保存" disabled={busy} onClick={endSession}><Square size={15} />结束并保存</button>}
            </div>
          </header>
          <ProfileBar state={state} disabled={busy || !loaded} onManage={() => navigate('context')}
            onSelect={profileId => void changeProfile({ type: 'select', profileId })} />
          {queue.length > 0 && <div className={styles.queue} aria-label="待答问题">
            <strong>{queueReady && !state.queuePaused ? '待答' : '已暂停'} · {queue.length}</strong>
            {state.queuePaused && <button disabled={!queueReady} onClick={() => void api.resumeQueue().catch(onError)}>继续回答</button>}
            {queue.map(item => <span key={item.id}><button title={item.question} aria-label={'移除待答问题 ' + item.question}
              onClick={() => void api.removeQueued(item.id).catch(onError)}><span>{item.question}</span><X size={13} /></button></span>)}
          </div>}
          <SplitPanels
            transcript={<TranscriptPanel key={'transcript-' + session?.id} session={session} interim={state.interim} recording={recording} summary={summary}
              onDemo={demo} selected={selected} setSelected={setSelected} blocked={busy || !!question.trim() || !!screenshot} highlight={reading?.transcriptIds} />}
            answer={<AnswerPanel key={'answer-' + session?.id} answers={session?.answers ?? []} demo={!!session?.demo} onSelect={setReading}
              onRetry={active && !generating ? answer => void perform(() => api.answer({ sessionId: session.id, question: answer.question, enqueue: true })) : undefined}
              onCopy={async text => { await navigator.clipboard.writeText(text); setToast('回答已复制'); }} onError={onError} />} />
          {session?.endedAt ? <div className={styles.readOnly}>
            <span>{session.demo ? '演示内容仅供查看' : '历史会话仅供查看'}{session.profile && ' · 本场方案 · ' + session.profile.profileName}</span>
            {exportButton}<button className={styles.secondary} onClick={newSession}>新建会话提问</button>
          </div> : <Composer question={question} setQuestion={setQuestion} screenshot={screenshot} setScreenshot={setScreenshot}
            selected={selected.length} busy={busy || !loaded} generating={generating} canCut={canCut} shortcut={keyLabel}
            onSubmit={ask} onCapture={() => void perform(async () => setScreenshot(await api.captureScreen()))}
            onStop={() => void perform(() => api.cancelAnswer())} />}
        </div>}
        {(page === 'settings' || page === 'context') && loaded && <SettingsPage ref={settingsGuard} state={state} contextOnly={page === 'context'} onError={onError}
          target={target} draft={contextDraft} setDraft={setContextDraft} font={font} setFont={setFont} onProfileChange={changeProfile}
          onSaved={changed => { invalidateChecks(changed); setError(''); }} />}
        {page === 'history' && <HistoryPage state={state} busy={busy} onOpen={openSession}
          onDelete={id => void perform(async () => {
            if (id === session?.id) {
              if (!confirmEnd(false)) return;
              await stopAll();
            }
            await api.deleteSession(id);
          })} onNew={newSession} />}
      </main>
      {!focus && <footer className={styles.statusbar}><span><i className={recording ? styles.liveDot : styles.dot} />{summary}</span>
        <span>{isDesktop ? (settings.llmKeySet ? '模型 · ' + settings.model : '配置服务后，即可开始真实练习') : '浏览器仅供预览 · 真实采集与本地保存请使用桌面版'}</span>
        <span className={styles.footerShortcut}>{state.shortcutRegistered ? shortcutLabel(keys.toggle, state.platform) + ' · 悬浮窗' : isDesktop ? '悬浮窗快捷键未注册' : state.version}</span>
      </footer>}
    </div>
  </div>;
}

function Elapsed({ startedAt, recording }: { startedAt: number; recording: boolean }) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => { const interval = setInterval(() => setNow(Date.now()), 1000); return () => clearInterval(interval); }, []);
  const seconds = Math.max(0, Math.floor((now - startedAt) / 1000));
  return <span className={styles.elapsed} title="本场已用时间"><i className={recording ? styles.liveDot : styles.dot} />
    {Math.floor(seconds / 60).toString().padStart(2, '0')}:{(seconds % 60).toString().padStart(2, '0')}</span>;
}
