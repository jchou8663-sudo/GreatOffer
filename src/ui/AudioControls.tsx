import { useCallback, useEffect, useRef, useState } from 'react';
import { Activity, ChevronDown, CirclePause, CirclePlay, LoaderCircle, Play, TriangleAlert, X } from 'lucide-react';
import { api, isDesktop } from '../api';
import { AudioCapture, audioError, measureInput, type AudioStatus } from '../audio';
import type { AudioSource, CaptureMode, Snapshot } from '../shared/types';
import styles from './AudioControls.module.css';

const inputs: Record<CaptureMode, AudioSource[]> = { system: ['system'], dual: ['system', 'mic'], mic: ['mic'] };
const modeLabels = { system: '电脑系统声', dual: '双路采集', mic: '外部麦克风' };
const titles = { system: '系统声', mic: '麦克风', asr: '语音转写', llm: '回答模型' };
const statusLabels = {
  idle: '已暂停', connecting: '连接中 · 可能缓存声音', listening: '采集中',
  retrying: '重连中', stopping: '停止中', error: '已中断',
};
const hasInput = (status: AudioStatus) => status.phase !== 'idle' && status.phase !== 'error';

type Check = AudioSource | 'asr' | 'llm';
type Results = Partial<Record<Check, { good: boolean; text: string; time: string }>>;
interface AudioOptions {
  onAuto: () => void;
  autoBusy: boolean;
  onConfigure: (kind: 'asr' | 'llm') => void;
  onBeforeStart: () => boolean;
  answerKey?: string;
}

export function useAudioControls(state: Snapshot, onError: (error: unknown) => void, isOverlay: boolean, options: AudioOptions) {
  const [choice, setChoice] = useState<CaptureMode>();
  const mode = state.captureMode ?? choice ?? (state.platform === 'win32' ? 'dual' : 'mic');
  const preferredSource: AudioSource = mode === 'mic' ? 'mic' : 'system';
  const [micId, setMicId] = useState('');
  const [devices, setDevices] = useState<MediaDeviceInfo[]>([]);
  const [routes, setRoutes] = useState<Record<AudioSource, AudioStatus>>({ system: { phase: 'idle' }, mic: { phase: 'idle' } });
  const [working, setWorking] = useState(false);
  const [lastCapture, setLastCapture] = useState<string>();
  const [results, setResults] = useState<Results>({});
  const starting = useRef<Promise<void> | null>(null);
  const stopping = useRef<Promise<void> | null>(null);
  const meters = useRef<Partial<Record<AudioSource, HTMLMeterElement | null>>>({});
  const [capture] = useState(() => new AudioCapture(
    (source, level) => {
      // 电平每 100 ms 刷新一次，避免连带整场转写和 Markdown 重绘。
      const meter = meters.current[source];
      if (meter) meter.value = Math.sqrt(level);
    },
    (source, status) => setRoutes(old => ({ ...old, [source]: status })),
  ));
  const active = !!state.captureMode;
  const recording = inputs.dual.some(source => state.asr[source] === 'listening');
  const windows = state.platform === 'win32';
  const { settings, session } = state;
  useEffect(() => { if (active && session) setLastCapture(session.id); }, [active, session?.id]);

  // 会前检测只在本次运行中保留。密钥内容对渲染进程不可见，更新凭据后由保存入口主动失效。
  const invalidateChecks = useCallback((kinds: readonly Check[]) => {
    setResults(old => {
      if (!kinds.some(kind => old[kind])) return old;
      const next = { ...old };
      for (const kind of kinds) delete next[kind];
      return next;
    });
  }, []);
  useEffect(() => invalidateChecks(['mic']), [micId, invalidateChecks]);
  useEffect(() => invalidateChecks(['llm']), [settings.baseUrl, settings.model, settings.llmKeySet, invalidateChecks]);
  useEffect(() => invalidateChecks(['asr']), [settings.asrProvider, settings.asrModel, settings.asrLanguage, settings.asrKeySet, invalidateChecks]);

  async function refreshDevices() {
    if (isOverlay || !isDesktop || !navigator.mediaDevices?.enumerateDevices) return;
    try {
      const list = await navigator.mediaDevices.enumerateDevices();
      setDevices(list.filter(x => x.kind === 'audioinput' && x.deviceId && x.deviceId !== 'default'));
    } catch { /* 枚举受限时仍可通过默认设备申请权限。 */ }
  }
  useEffect(() => {
    if (isOverlay || !isDesktop) return;
    void refreshDevices();
    const deviceChanged = () => {
      // 默认输入和系统回放设备都可能随热插拔切换。
      invalidateChecks(['mic', 'system']);
      void refreshDevices();
    };
    navigator.mediaDevices?.addEventListener?.('devicechange', deviceChanged);
    return () => {
      navigator.mediaDevices?.removeEventListener?.('devicechange', deviceChanged);
      void capture.stopAll().catch(() => {});
    };
  }, [capture, isOverlay, invalidateChecks]);
  useEffect(() => {
    if (isOverlay) return;
    for (const source of inputs.dual) {
      if (state.asr[source] === 'error' && routes[source].phase === 'listening') {
        capture.disconnected(source, state.audioErrors[source] || '转写连接断开');
      }
    }
  }, [state.asr, state.audioErrors, routes, capture, isOverlay]);

  function startOne(source: AudioSource) {
    // 失败信息在本路状态中展示，另一路可继续工作。授权后重新枚举以获得真实设备名。
    void capture.start(source, micId).catch(() => {}).finally(() => { if (source === 'mic') void refreshDevices(); });
  }
  async function stopOne(source: AudioSource) {
    // 停止派发后才排空 Worklet 和转写尾帧，防止暂停期间启动新的模型请求。
    try { await api.pauseSource(source); } finally { await capture.stop(source); }
  }
  function startAll() {
    if (active || starting.current || stopping.current) return;
    if (!isDesktop) return onError(new Error('音频采集需要桌面版'));
    if (!state.settings.asrKeySet) {
      const required = state.settings.asrProvider === 'aliyun' ? '阿里云 AppKey 和临时 Token' : 'Deepgram 密钥';
      options.onConfigure('asr');
      return onError(new Error(`请先在「服务与设置」填写${required}，再开始采集`));
    }
    if (!options.onBeforeStart()) return;
    setWorking(true);
    starting.current = (async () => {
      if (!state.session || state.session.endedAt) await api.newSession();
      if (stopping.current) return;
      await api.setCaptureMode(mode);
      if (!stopping.current) inputs[mode].forEach(startOne);
    })().catch(onError).finally(() => {
      starting.current = null;
      if (!stopping.current) setWorking(false);
    });
  }
  async function stopAll() {
    if (isOverlay || !isDesktop) return;
    if (stopping.current) return stopping.current;
    setWorking(true);
    stopping.current = (async () => {
      try {
        await starting.current;
        // 先关闭自动触发，再排空各路尾帧，避免暂停时又产生新问题。
        await api.setCaptureMode(null);
      } finally { await capture.stopAll(); }
    })().finally(() => { stopping.current = null; setWorking(false); });
    return stopping.current;
  }

  // 采集中和提问可用是两种状态。双路只剩麦克风时不能把自己的声音当作对方的问题。
  function captureSummary() {
    if (session?.demo) return '演示';
    if (session?.endedAt) return '已结束';
    if (!active) return session && (session.id === lastCapture || session.transcripts.length) ? '已暂停' : '待开始';
    const live = inputs[mode].filter(source => state.asr[source] === 'listening');
    if (!live.length) {
      const phases = inputs[mode].map(source => routes[source].phase);
      if (phases.includes('retrying')) return '重连中';
      if (phases.includes('connecting')) return '连接中';
      if (phases.includes('stopping')) return '停止中';
      return phases.includes('error') ? '已中断' : '已暂停';
    }
    const label = live.length === inputs[mode].length ? '采集中' : `仅${titles[live[0]]}`;
    if (!settings.autoAnswer) return label;
    if (!settings.llmKeySet) return label + ' · 模型待配置';
    if (!live.includes(preferredSource) || state.queuePaused) return label + ' · 自动回答暂停';
    return label;
  }
  const summary = captureSummary();
  const deviceSelect = mode !== 'system' && <select className={styles.device} aria-label="麦克风设备" value={micId}
    disabled={working || hasInput(routes.mic)} onFocus={() => void refreshDevices()} onChange={e => setMicId(e.target.value)}>
    <option value="">默认麦克风</option>
    {micId && !devices.some(d => d.deviceId === micId) && <option value={micId}>原设备已断开</option>}
    {devices.map((d, i) => <option key={d.deviceId} value={d.deviceId}>{d.label || `麦克风 ${i + 1}`}</option>)}
  </select>;
  const controls = <div className={styles.controls}>
    {active ? <>
      <button type="button" className={styles.mode} popoverTarget="capture-options" aria-label="采集设置"
        title="采集设置 · 麦克风设备与全局快捷键">{modeLabels[mode]}<ChevronDown size={16} /></button>
      <div id="capture-options" popover="auto" className={styles.options} role="group" aria-label="本次采集设置">
        <strong>{modeLabels[mode]}</strong>
        <p>暂停采集后可切换模式。{mode === 'dual' && '双路采集时仅从系统声提问。'}</p>
        {deviceSelect && <><label>麦克风设备{deviceSelect}</label>
          <p>{hasInput(routes.mic) ? '单击顶栏的麦克风暂停该路，即可更换设备。' : '更换后请点击顶栏的麦克风恢复采集。'}</p></>}
        <label className={styles.shortcut}><input type="checkbox" checked={state.answerShortcut}
          onChange={e => void api.enableShortcut(e.target.checked).catch(onError)} />
          本次采集全局 {options.answerKey ?? 'Ctrl+Enter'}
        </label>
        <p>提问通道在线时可在其他窗口提问。暂停整场采集或结束会话后自动关闭。</p>
      </div>
      <div className={styles.channels}>{inputs[mode].map(source => {
        const channel = routes[source];
        const action = hasInput(channel) ? channel.phase === 'retrying' ? '取消重连' : '暂停' : '恢复';
        const name = titles[source];
        return <button type="button" className={styles.channel} data-phase={channel.phase} key={source}
          aria-label={`${action}${name}`} title={`${name} · ${statusLabels[channel.phase]}，点击${action}`}
          disabled={working || channel.phase === 'stopping'}
          onClick={() => hasInput(channel) ? void stopOne(source).catch(onError) : startOne(source)}>
          <meter aria-label={`${name}电平`} min={0} max={1} ref={el => { meters.current[source] = el; }} />
          {channel.phase === 'idle' ? <CirclePlay size={16} /> : channel.phase === 'error' ? <TriangleAlert size={16} /> :
            channel.phase !== 'listening' && <LoaderCircle size={16} />}
          {name}
        </button>;
      })}</div>
    </> : <>
      <div className={styles.selectors}>
        <select aria-label="采集模式" value={mode} disabled={working} onChange={e => setChoice(e.target.value as CaptureMode)}>
          <option value="system" disabled={!windows}>{modeLabels.system}{windows ? '' : '（限 Windows）'}</option>
          <option value="dual" disabled={!windows}>{modeLabels.dual}{windows ? '' : '（限 Windows）'}</option>
          <option value="mic">{modeLabels.mic}</option>
        </select>
        {deviceSelect}
      </div>
      <Preflight mode={mode} micId={micId} state={state} refreshDevices={refreshDevices} results={results}
        onResult={(kind, result) => setResults(old => ({ ...old, [kind]: result }))} onConfigure={options.onConfigure} />
    </>}
    <button type="button" role="switch" className={styles.auto} aria-checked={settings.autoAnswer}
      title={mode === 'dual' ? '检测到系统声中的问题时自动生成回答' : '检测到问题时自动生成回答'}
      disabled={options.autoBusy} onClick={options.onAuto}>
      自动回答<span aria-hidden="true" />
    </button>
    {active && inputs[mode].map(source => {
      const { phase, message, attempt } = routes[source];
      const suspended = settings.autoAnswer && source === preferredSource && ['error', 'retrying', 'idle'].includes(phase);
      if (!message && !suspended) return null;
      return <div key={source} className={styles.warning} role="status">
        <span>{titles[source]} · {message || '已暂停'}{suspended && ' · 自动回答暂停'}
          {phase === 'retrying' && ` · 重连中 ${attempt}/3，期间的音频不会补录`}</span>
        {source === 'mic' && phase === 'error' && <button type="button" popoverTarget="capture-options">更换设备</button>}
      </div>;
    })}
  </div>;
  const captureButton = <button type="button" className={active ? styles.pause : styles.primary} disabled={working}
    onClick={active ? () => void stopAll().catch(onError) : startAll}>
    {active ? <CirclePause size={19} /> : <Play size={16} fill="currentColor" />}
    {working ? '处理中…' : active ? '暂停采集' : '开始采集'}
  </button>;
  return { stopAll, controls, recording, preferredSource, captureButton, summary, mode, invalidateChecks };
}

function Preflight({ mode, micId, state, refreshDevices, results, onResult, onConfigure }: {
  mode: CaptureMode; micId: string; state: Snapshot; refreshDevices: () => Promise<void>;
  results: Results; onResult: (kind: Check, result: Required<Results>[Check]) => void;
  onConfigure: AudioOptions['onConfigure'];
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const pending = useRef<AbortController | null>(null);
  const [current, setCurrent] = useState<Check>();
  const [level, setLevel] = useState(0);
  const checks: Check[] = [...inputs[mode], 'asr', 'llm'];
  const passed = checks.filter(kind => results[kind]?.good).length;
  const failed = checks.some(kind => results[kind]?.good === false);
  useEffect(() => () => { pending.current?.abort(); }, []);
  function close() {
    pending.current?.abort(); pending.current = null;
    setCurrent(undefined);
  }
  async function check(kind: Check) {
    if (pending.current) return;
    const controller = pending.current = new AbortController();
    setCurrent(kind); setLevel(0);
    let result;
    try {
      if (kind === 'asr' || kind === 'llm') {
        const elapsed = await api.probe(kind);
        result = { good: true, text: `连接成功 · ${kind === 'asr' ? '握手' : '首字'} ${Math.round(elapsed)} ms` };
      } else {
        const peak = await measureInput(kind, micId, controller.signal, setLevel);
        result = peak >= 0.005
          ? { good: true, text: '已授权，检测到声音' }
          : { good: false, text: '已授权，未检测到明显声音，请重试' };
      }
    } catch (error) { result = { good: false, text: audioError(error) }; }
    finally { if (kind === 'mic') void refreshDevices(); }
    if (controller.signal.aborted) return;
    onResult(kind, { ...result, time: new Date().toLocaleTimeString('zh-CN', { hour12: false }) });
    setCurrent(undefined); pending.current = null;
  }
  function row(kind: Check, configured = true) {
    const result = results[kind];
    const running = current === kind;
    const label = titles[kind];
    return <div key={kind} className={styles.check}>
      <div><strong>{label}</strong>{!running && result && <time>{result.time}</time>}
        <p role="status" className={running || !result ? '' : result.good ? styles.listening : styles.error}>
          {running ? '检测中…' : result?.text || (!isDesktop ? '需使用桌面版' : configured ? '待检测' : '请先在设置中填写密钥')}
        </p>
        {running && (kind === 'mic' || kind === 'system') && <meter aria-label={`${label}自检电平`} value={Math.sqrt(level)} />}
      </div>
      {isDesktop && !configured && (kind === 'asr' || kind === 'llm')
        ? <button type="button" className={styles.secondary} aria-label={`配置${label}`} disabled={!!current}
            onClick={() => { dialog.current?.close(); onConfigure(kind); }}>去配置</button>
        : <button type="button" className={styles.secondary} aria-label={`检测${label}`} disabled={!!current || !isDesktop}
            onClick={() => void check(kind)}>{result ? '重新检测' : '检测'}</button>}
    </div>;
  }
  return <>
    <button type="button" className={styles.preflight} aria-label="会前自检"
      title={checks.map(kind => `${titles[kind]} · ${results[kind]?.text || '待检测'}`).join('\n')}
      onClick={() => dialog.current?.showModal()}>
      <Activity size={17} />会前自检
      {(passed > 0 || failed) && <span className={failed ? styles.error : passed === checks.length ? styles.listening : ''}>{passed}/{checks.length}</span>}
    </button>
    <dialog ref={dialog} className={styles.dialog} onClose={close} aria-labelledby="preflight-title">
      <header><h2 id="preflight-title">会前自检</h2><button type="button" aria-label="关闭自检" onClick={() => dialog.current?.close()}><X size={17} /></button></header>
      <h3>音频设备</h3>
      <p>本地检测 3 秒，不上传声音。{mode !== 'mic' && '检查系统声时请播放音频。'}{mode !== 'system' && '检查麦克风时请说话。'}</p>
      {inputs[mode].map(source => row(source))}
      <h3>服务连接</h3>
      <p>点击各项检测会向对应服务发起真实请求，可能产生费用。</p>
      {row('asr', state.settings.asrKeySet)}
      {row('llm', state.settings.llmKeySet)}
    </dialog>
  </>;
}
