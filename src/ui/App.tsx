import { useEffect, useRef, useState, type FormEvent } from 'react';
import { ArrowDown, ArrowUpRight, AudioLines, Check, ChevronRight, CircleHelp, Copy, Download, FileText, History, LayoutDashboard, Maximize2, Mic, Monitor, PanelTop, Pause, Play, Plus, Settings2, Sparkles, Square, Trash2, X } from 'lucide-react';
import { api, isDesktop } from '../api';
import { AudioCapture } from '../audio';
import { emptySnapshot, type AudioSource, type Snapshot, type Answer } from '../shared/types';
import { Markdown } from './Markdown';
import { SettingsPage } from './Settings';
import styles from './App.module.css';

type Page = 'workspace' | 'context' | 'settings' | 'history';
const time = (at: number) => new Date(at).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
const date = (at: number) => new Date(at).toLocaleString('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' });
const errorMessage = (error: unknown) => (error instanceof Error ? error.message : String(error)).replace(/^Error invoking remote method '[^']+': Error: /, '');

export function App() {
  const [state, setState] = useState<Snapshot>(emptySnapshot);
  const [page, setPage] = useState<Page>('workspace');
  const [error, setError] = useState('');
  const [toast, setToast] = useState('');
  const [busy, setBusy] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [sources, setSources] = useState<Record<AudioSource, boolean>>({ system: false, mic: true });
  const [levels, setLevels] = useState<Record<AudioSource, number>>({ system: 0, mic: 0 });
  const [question, setQuestion] = useState('');
  const [screenshot, setScreenshot] = useState<string>();
  const captureRef = useRef<AudioCapture | null>(null);
  const askRef = useRef<() => void>(() => {});
  const isOverlay = window.location.hash === '#/overlay';
  const onError = (value: unknown) => setError(errorMessage(value));
  if (!captureRef.current) captureRef.current = new AudioCapture(
    (source, level) => setLevels(value => ({ ...value, [source]: level })),
    source => { void captureRef.current?.stop(source).catch(onError); },
  );
  const capture = captureRef.current;

  useEffect(() => {
    const unsubscribe = api.onSnapshot(setState);
    void api.snapshot().then(value => { setState(value); setSources({ system: value.platform === 'win32', mic: true }); setLoaded(true); }).catch(onError);
    const unshortcut = api.onAnswerShortcut(() => { if (!isOverlay) askRef.current(); });
    return () => { unsubscribe(); unshortcut(); };
  }, [isOverlay]);
  useEffect(() => {
    if (isOverlay) return;
    for (const source of ['mic', 'system'] as const) if (state.asr[source] === 'error' && capture.has(source)) void capture.stop(source).catch(onError);
  }, [state.asr.mic, state.asr.system, capture, isOverlay]);
  useEffect(() => {
    if (!toast) return;
    const timer = setTimeout(() => setToast(''), 3500); return () => clearTimeout(timer);
  }, [toast]);

  async function perform(action: () => Promise<unknown>) {
    if (busy) return;
    setBusy(true); setError('');
    try { await action(); } catch (value) { onError(value); } finally { setBusy(false); }
  }
  async function newSession() {
    await capture.stopAll(); await api.newSession();
    setQuestion(''); setScreenshot(undefined); setPage('workspace');
  }
  async function startCapture() {
    if (!state.settings.asrKeySet) { setPage('settings'); throw new Error('先配置 Deepgram 密钥，再开始语音采集。你也可以直接输入问题。'); }
    if (!sources.system && !sources.mic) throw new Error('请至少选择一个音频来源');
    if (!state.session || state.session.endedAt) await api.newSession();
    try {
      for (const source of ['system', 'mic'] as const) if (sources[source]) await capture.start(source);
    } catch (value) { await capture.stopAll(); throw value; }
  }
  async function ask(event?: FormEvent) {
    event?.preventDefault();
    if (busy) return;
    const lastQuestion = [...(state.session?.transcripts ?? [])].reverse().find(t => t.source === 'system')?.text ?? state.session?.transcripts.at(-1)?.text;
    const prompt = question.trim() || (screenshot ? '请分析截图中的问题，给出清晰的解答和思路。' : lastQuestion);
    if (!prompt) { setError('输入问题，或先采集一段对话。'); return; }
    await perform(async () => {
      if (!state.settings.llmKeySet) { setPage('settings'); throw new Error('请先配置回答模型的 API 密钥'); }
      if (!state.session || state.session.endedAt) await api.newSession();
      await api.answer({ question: prompt, image: screenshot });
      setQuestion(''); setScreenshot(undefined); setPage('workspace');
    });
  }
  askRef.current = () => { void ask(); };
  const latest = state.session?.answers.at(-1);
  const generating = latest?.status === 'streaming';
  const recording = Object.values(state.asr).some(status => status === 'listening' || status === 'connecting');
  const active = state.session && !state.session.endedAt;

  if (isOverlay) return <div className={styles.overlay}>
    <header className={styles.overlayHeader}><span><AudioLines size={18} />参考回答</span><div><button aria-label="返回工作台" onClick={() => void api.showMain().catch(onError)}><Maximize2 size={15} /></button><button aria-label="隐藏悬浮窗" onClick={() => void api.toggleOverlay().catch(onError)}><X size={17} /></button></div></header>
    <div className={styles.overlayBody}>{latest ? <><span className={styles.eyebrow}>{generating ? '正在生成' : state.session?.demo ? '演示内容' : '回答参考'}</span><h2>{latest.question}</h2><Markdown text={latest.text || '正在组织回答…'} />{latest.error && <p role="alert" className={styles.fieldError}>{latest.error}</p>}</> : <div className={styles.emptyCompact}><Sparkles size={25} /><h2>留一点空间给思考</h2><p>在工作台提问后，参考回答会同步到这里。</p></div>}</div>
    {error && <p role="alert" className={styles.fieldError}>{error}</p>}
    <footer className={styles.overlayFooter}><span><i className={recording ? styles.liveDot : styles.dot} />{recording ? '采集中' : '未采集'}</span><button onClick={() => void api.showMain().catch(onError)}>返回工作台 <ArrowUpRight size={14} /></button></footer>
  </div>;

  return <div className={styles.app}>
    <a className={styles.skipLink} href="#main-content">跳转到主要内容</a>
    <aside className={styles.sidebar}>
      <div className={styles.brand}><div className={styles.brandMark}><AudioLines size={23} strokeWidth={1.8} /></div><div><strong>面试工作台</strong><span>INTERVIEW WORKBENCH</span></div></div>
      <button className={styles.newSession} disabled={busy || !loaded} onClick={() => void perform(newSession)}><Plus size={17} />新建练习<span>↗</span></button>
      <nav className={styles.nav} aria-label="主导航">
        {([{ id: 'workspace', label: '练习工作台', icon: LayoutDashboard }, { id: 'context', label: '个人背景', icon: FileText }, { id: 'history', label: '会话记录', icon: History }] as const).map(item => <button key={item.id} className={page === item.id ? styles.navActive : ''} onClick={() => setPage(item.id)} aria-current={page === item.id ? 'page' : undefined}><item.icon size={18} />{item.label}{page === item.id && <span className={styles.navDot} />}</button>)}
      </nav>
      <div className={styles.recent}><div className={styles.sidebarLabel}>最近的会话 <span>{state.history.length.toString().padStart(2, '0')}</span></div>
        {state.history.slice(0, 5).map(session => <button key={session.id} className={state.session?.id === session.id ? styles.recentActive : ''} disabled={busy} onClick={() => void perform(async () => { await capture.stopAll(); await api.openSession(session.id); setPage('workspace'); })}><span className={styles.recentDot} /><div><strong>{session.title}</strong><small>{date(session.startedAt)}</small></div></button>)}
        {!state.history.length && <p className={styles.sidebarHint}>练习结束后，<br />随时回来复盘。</p>}
      </div>
      <div className={styles.sidebarBottom}><div className={styles.localNote}><span className={styles.dot} />会话保存在本机</div><button className={page === 'settings' ? styles.navActive : ''} onClick={() => setPage('settings')}><Settings2 size={18} />服务与设置<span className={styles.settingsStatus}>{state.settings.llmKeySet && state.settings.asrKeySet ? <Check size={13} /> : '待配置'}</span></button><div className={styles.version}><span>个人工作空间</span><span>v{state.version}</span></div></div>
    </aside>
    <div className={styles.mainColumn}>
      <header className={styles.topbar}><div><span>我的工作空间</span><ChevronRight size={13} /><strong>{{ workspace: '练习工作台', context: '个人背景', history: '会话记录', settings: '服务与设置' }[page]}</strong></div><div className={styles.topbarRight}><span className={styles.localBadge}>{isDesktop ? '桌面版' : '浏览器预览'}</span><button aria-label="查看功能演示" title="查看功能演示" onClick={() => void perform(async () => { await capture.stopAll(); await api.demo(); setPage('workspace'); })}><CircleHelp size={17} /></button></div></header>
      {(error || state.notice) && <div className={styles.errorBanner} role="alert"><span>{error || state.notice}</span><button aria-label="关闭提示" onClick={() => { setError(''); void api.dismissNotice().catch(onError); }}><X size={16} /></button></div>}
      {toast && <div className={styles.toast} role="status"><Check size={16} />{toast}</div>}
      <main id="main-content" className={styles.mainContent}>
        {page === 'workspace' && <div className={styles.workspace}>
          <div className={styles.workspaceHeading}><div><div className={styles.eyebrow}>PRACTICE, WITH PERSPECTIVE</div><h1>{state.session?.demo ? '一场练习的样子' : '面试练习'}</h1><p>{state.session?.demo ? '预置示例，体验转写与回答的阅读方式。' : '专注对话，让思路清晰可见。'}</p></div><div className={styles.headingActions}><button className={styles.secondary} disabled={busy} onClick={() => void perform(() => api.toggleOverlay())}><PanelTop size={16} />悬浮窗</button><button className={styles.iconButton} aria-label="导出当前会话" title="导出 Markdown" disabled={!state.session || busy} onClick={() => void perform(async () => { if (await api.exportSession()) setToast('会话已导出'); })}><Download size={17} /></button></div></div>
          <div className={styles.captureBar}>
            <div className={styles.captureSources}>{(['system', 'mic'] as const).map(source => <label key={source} className={`${styles.sourceToggle} ${sources[source] ? styles.sourceSelected : ''}`} title={source === 'system' && state.platform !== 'win32' ? '系统声音采集需使用 Windows 桌面版' : ''}><input type="checkbox" checked={sources[source]} disabled={recording || busy || (source === 'system' && state.platform !== 'win32')} onChange={e => setSources(s => ({ ...s, [source]: e.target.checked }))} />{source === 'system' ? <Monitor size={17} /> : <Mic size={17} />}<span>{source === 'system' ? '系统声音' : '麦克风'}</span><div className={styles.meter} aria-hidden="true">{[0, 1, 2, 3].map(n => <i key={n} style={{ opacity: levels[source] * 7 > n ? 1 : 0.2 }} />)}</div></label>)}</div>
            <div className={styles.captureActions}>{active && <Elapsed startedAt={state.session!.startedAt} endedAt={state.session!.endedAt} />}<button className={recording ? styles.secondary : styles.primary} disabled={busy || !loaded} onClick={() => void perform(recording ? () => capture.stopAll() : startCapture)}>{recording ? <Pause size={15} /> : <Play size={15} fill="currentColor" />}{busy ? '处理中…' : recording ? '暂停采集' : '开始采集'}</button>{active && <button className={styles.iconButton} title="结束并保存会话" aria-label="结束会话" disabled={busy} onClick={() => void perform(async () => { await capture.stopAll(); await api.endSession(); setToast('会话已结束并保存'); })}><Square size={15} /></button>}</div>
          </div>
          <div className={styles.contextStrip}><FileText size={14} /><span>{state.settings.resume ? '已加载个人简历' : '添加个人背景，让回答更贴近你的经历'}</span><button onClick={() => setPage('context')}>{state.settings.resume ? '查看背景' : '去添加'}<ArrowUpRight size={13} /></button><span className={styles.contextMode}>{state.settings.autoAnswer ? '自动回答' : '手动提问'}</span></div>
          <div className={styles.splitPanels}>
            <TranscriptPanel state={state} recording={recording} onDemo={() => void perform(async () => { await capture.stopAll(); await api.demo(); })} />
            <AnswerPanel answers={state.session?.answers ?? []} demo={!!state.session?.demo} onCopy={async text => { await navigator.clipboard.writeText(text); setToast('回答已复制'); }} onError={onError} />
          </div>
          <form className={styles.composer} onSubmit={ask}>
            {screenshot && <div className={styles.attachment}><img src={screenshot} alt="待发送的主屏幕截图" /><div><strong>主屏幕截图</strong><span>将在点击提问时发送给模型</span></div><button type="button" aria-label="移除截图" onClick={() => setScreenshot(undefined)}><X size={16} /></button></div>}
            <label className={styles.srOnly} htmlFor="question">输入面试问题</label><textarea id="question" rows={2} maxLength={8000} value={question} onChange={e => setQuestion(e.target.value)} placeholder="输入问题，或根据刚才的对话生成回答…" onKeyDown={e => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); if (!isDesktop) void ask(); } }} />
            <div className={styles.composerBottom}><button className={styles.textButton} type="button" disabled={busy} onClick={() => void perform(async () => setScreenshot(await api.captureScreen()))}><Monitor size={15} />截图提问</button><span>回答仅供参考，请结合实际经历判断</span><div>{generating ? <button className={styles.secondary} type="button" onClick={() => void perform(() => api.cancelAnswer())}><Square size={14} />停止生成</button> : <button className={styles.primary} type="submit" disabled={busy || !loaded}><Sparkles size={15} />生成回答<kbd>Ctrl ↵</kbd></button>}</div></div>
          </form>
        </div>}
        {(page === 'settings' || page === 'context') && loaded && <SettingsPage key={page} state={state} contextOnly={page === 'context'} onError={onError} onSaved={() => setError('')} />}
        {page === 'history' && <HistoryPage state={state} busy={busy} onOpen={id => void perform(async () => { await capture.stopAll(); await api.openSession(id); setPage('workspace'); })} onDelete={id => void perform(async () => { if (id === state.session?.id) await capture.stopAll(); await api.deleteSession(id); })} onNew={() => void perform(newSession)} />}
      </main>
      <footer className={styles.statusbar}><span><i className={recording ? styles.liveDot : styles.dot} />{recording ? '正在采集音频' : '音频采集未开启'}</span><span>{isDesktop ? (state.session?.demo ? '演示内容 · 未调用 AI' : state.settings.llmKeySet ? `模型 · ${state.settings.model}` : '配置服务后，即可开始真实练习') : '浏览器仅供预览 · 真实采集与本地保存请使用桌面版'}</span><span className={styles.footerShortcut}>{state.shortcutRegistered ? 'Ctrl Shift Space · 悬浮窗' : isDesktop ? '悬浮窗快捷键未注册' : 'v0.1'}</span></footer>
    </div>
  </div>;
}

function Elapsed({ startedAt, endedAt }: { startedAt: number; endedAt?: number }) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => { const interval = setInterval(() => setNow(Date.now()), 1000); return () => clearInterval(interval); }, []);
  const seconds = Math.max(0, Math.floor(((endedAt ?? now) - startedAt) / 1000));
  return <span className={styles.elapsed}>{Math.floor(seconds / 60).toString().padStart(2, '0')}:{(seconds % 60).toString().padStart(2, '0')}</span>;
}

function TranscriptPanel({ state, recording, onDemo }: { state: Snapshot; recording: boolean; onDemo: () => void }) {
  const scroller = useRef<HTMLDivElement>(null);
  const pinned = useRef(true);
  const [away, setAway] = useState(false);
  const transcripts = state.session?.transcripts ?? [];
  useEffect(() => { if (pinned.current && scroller.current) scroller.current.scrollTop = scroller.current.scrollHeight; }, [transcripts.length, state.interim.mic, state.interim.system]);
  return <section className={styles.transcriptPanel} aria-label="实时转写"><header className={styles.panelHeader}><div><AudioLines size={17} /><h2>实时转写</h2><span className={styles.count}>{transcripts.length.toString().padStart(2, '0')}</span></div><span className={recording ? styles.statusReady : styles.statusNeutral}>{state.session?.demo ? '演示' : recording ? '采集中' : state.session?.endedAt ? '已结束' : '待开始'}</span></header>
    <div className={styles.transcriptScroll} ref={scroller} onScroll={() => { const node = scroller.current!; pinned.current = node.scrollHeight - node.scrollTop - node.clientHeight < 90; setAway(!pinned.current); }}>
      {!transcripts.length && !recording ? <div className={styles.emptyTranscript}><div className={styles.waveIllustration} aria-hidden="true">{[12, 24, 39, 58, 35, 78, 49, 30, 56, 23, 14].map((height, i) => <i key={i} style={{ height }} />)}</div><h3>从一段对话开始</h3><p>选择声音来源，开始实时转写。<br />对方的问题与自己的表达，一目了然。</p><button className={styles.secondary} onClick={onDemo}><Play size={13} />先看看演示</button><span className={styles.emptyHint}>也可以直接在下方输入问题</span></div> : <>
        <div className={styles.sessionDate}>{state.session && date(state.session.startedAt)} · {state.session?.demo ? '演示会话' : '本次练习'}</div>
        {transcripts.map(t => <article className={`${styles.transcript} ${t.source === 'mic' ? styles.myTranscript : ''}`} key={t.id}><div className={styles.speakerIcon}>{t.source === 'mic' ? <Mic size={13} /> : <Monitor size={13} />}</div><div><div className={styles.transcriptMeta}><strong>{t.source === 'mic' ? '我 · 麦克风' : '对方 · 系统声音'}</strong><time>{time(t.at)}</time></div><p>{t.text}</p></div></article>)}
        {(['system', 'mic'] as const).map(source => state.interim[source] && <article className={styles.interim} key={source}><span>{source === 'system' ? '对方' : '我'} · 识别中</span><p>{state.interim[source]}<i className={styles.cursor} /></p></article>)}
        {recording && !state.interim.mic && !state.interim.system && <div className={styles.listening}><span className={styles.liveDot} />正在聆听，文字将在这里出现</div>}
      </>}
    </div>{away && <button className={styles.scrollLatest} onClick={() => { pinned.current = true; scroller.current!.scrollTop = scroller.current!.scrollHeight; setAway(false); }}><ArrowDown size={14} />回到最新</button>}
  </section>;
}

function AnswerPanel({ answers, demo, onCopy, onError }: { answers: Answer[]; demo: boolean; onCopy: (text: string) => Promise<void>; onError: (error: unknown) => void }) {
  const [selectedId, setSelectedId] = useState<string>();
  const scroller = useRef<HTMLDivElement>(null);
  const pinned = useRef(true);
  const latest = answers.at(-1);
  useEffect(() => { setSelectedId(latest?.id); pinned.current = true; }, [latest?.id]);
  const answer = answers.find(x => x.id === selectedId) ?? latest;
  useEffect(() => { if (pinned.current && scroller.current && answer?.status === 'streaming') scroller.current.scrollTop = scroller.current.scrollHeight; }, [answer?.text, answer?.status]);
  return <section className={styles.answerPanel} aria-label="参考回答"><header className={styles.panelHeader}><div><Sparkles size={17} className={styles.accentIcon} /><h2>参考回答</h2></div><div>{demo && <span className={styles.demoTag}>预置演示</span>}{answer && <button className={styles.iconButton} aria-label="复制回答" disabled={!answer.text} onClick={() => void onCopy(answer.text).catch(onError)}><Copy size={15} /></button>}</div></header>
    {answers.length > 1 && <div className={styles.answerTabs} role="tablist" aria-label="历史回答">{answers.map((item, index) => <button key={item.id} role="tab" aria-selected={item.id === answer?.id} className={item.id === answer?.id ? styles.tabActive : ''} onClick={() => { setSelectedId(item.id); pinned.current = true; }}>问题 {String(index + 1).padStart(2, '0')}</button>)}</div>}
    <div className={styles.answerScroll} ref={scroller} onScroll={() => { const node = scroller.current!; pinned.current = node.scrollHeight - node.scrollTop - node.clientHeight < 90; }}>
      {answer ? <><div className={styles.questionHeading}><span className={styles.eyebrow}>QUESTION {String(answers.indexOf(answer) + 1).padStart(2, '0')}</span><h3>{answer.question}</h3></div><Markdown text={answer.text || '正在组织回答…'} />{answer.status === 'streaming' && <div className={styles.generating} role="status"><span className={styles.liveDot} />正在生成</div>}{answer.status === 'cancelled' && <p className={styles.smallNote}>生成已停止，以上内容已保留。</p>}{answer.error && <p className={styles.fieldError} role="alert">{answer.error}</p>}</> : <div className={styles.emptyAnswer}><span className={styles.answerGlyph}>a<span>✳</span></span><h3>思路，在这里展开</h3><p>一个清晰的结论，几个关键点，<br />再加上属于你的项目经历。</p><div className={styles.answerOutline}><span>01 <strong>先说结论</strong></span><span>02 <strong>展开思路</strong></span><span>03 <strong>结合经历</strong></span></div><span className={styles.emptyHint}>回答会随着生成逐步显示</span></div>}
    </div>
  </section>;
}

function HistoryPage({ state, busy, onOpen, onDelete, onNew }: { state: Snapshot; busy: boolean; onOpen: (id: string) => void; onDelete: (id: string) => void; onNew: () => void }) {
  const [confirmId, setConfirmId] = useState<string>();
  return <div className={styles.historyPage}><div className={styles.pageHeading}><div><span className={styles.eyebrow}>A LITTLE BETTER, EVERY TIME</span><h1>会话记录</h1><p>回看问题与回答，找到下一次练习的方向。</p></div><button className={styles.primary} disabled={busy} onClick={onNew}><Plus size={16} />新建练习</button></div>
    {!state.history.length ? <div className={styles.emptyHistory}><History size={30} /><h2>还没有会话记录</h2><p>开始一次练习，转写与回答会自动保存在本机。</p></div> : <div className={styles.historyList}>{state.history.map(session => <article key={session.id}><button className={styles.historyOpen} disabled={busy} onClick={() => onOpen(session.id)}><div className={styles.historyIcon}><FileText size={19} /></div><div><h3>{session.title}</h3><p>{date(session.startedAt)} <span>·</span> {session.answerCount} 个回答 <span>·</span> {session.demo ? '演示会话' : session.endedAt ? '已结束' : '进行中'}</p></div><ChevronRight size={18} /></button><div>{confirmId === session.id ? <><button className={styles.dangerButton} disabled={busy} onClick={() => { onDelete(session.id); setConfirmId(undefined); }}>确认删除</button><button className={styles.iconButton} aria-label="取消删除" onClick={() => setConfirmId(undefined)}><X size={15} /></button></> : <button className={styles.iconButton} aria-label={`删除会话 ${session.title}`} onClick={() => setConfirmId(session.id)}><Trash2 size={16} /></button>}</div></article>)}</div>}
  </div>;
}
