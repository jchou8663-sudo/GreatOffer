import { useEffect, useRef, useState } from 'react';
import { Activity, Mic, Monitor, Pause, Play, X } from 'lucide-react';
import { api, isDesktop } from '../api';
import { AudioCapture, audioError, measureInput, type AudioStatus } from '../audio';
import type { AudioSource, CaptureMode, Snapshot } from '../shared/types';
import styles from './AudioControls.module.css';

const inputs: Record<CaptureMode, AudioSource[]> = { system: ['system'], dual: ['system', 'mic'], mic: ['mic'] };
const titles = { system: '系统声', mic: '麦克风', asr: '语音转写', llm: '回答模型' };
const statusLabels = {
  idle: '已暂停', connecting: '连接中 · 可能缓存声音', listening: '采集中',
  retrying: '重连中', stopping: '停止中', error: '已中断',
};
const hasInput = (status: AudioStatus) => status.phase !== 'idle' && status.phase !== 'error';

export function useAudioControls(state: Snapshot, onError: (error: unknown) => void, isOverlay: boolean) {
  const [choice, setChoice] = useState<CaptureMode>();
  const mode = state.captureMode ?? choice ?? (state.platform === 'win32' ? 'dual' : 'mic');
  const preferredSource: AudioSource = mode === 'mic' ? 'mic' : 'system';
  const [micId, setMicId] = useState('');
  const [devices, setDevices] = useState<MediaDeviceInfo[]>([]);
  const [routes, setRoutes] = useState<Record<AudioSource, AudioStatus>>({ system: { phase: 'idle' }, mic: { phase: 'idle' } });
  const [working, setWorking] = useState(false);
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
    navigator.mediaDevices?.addEventListener?.('devicechange', refreshDevices);
    return () => {
      navigator.mediaDevices?.removeEventListener?.('devicechange', refreshDevices);
      void capture.stopAll().catch(() => {});
    };
  }, [capture, isOverlay]);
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
      return onError(new Error(`请先在「服务与设置」填写${required}，再开始采集`));
    }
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

  const controls = <div className={styles.controls}>
    <div className={styles.selectors}>
      <select aria-label="采集模式" value={mode} disabled={active || working} onChange={e => setChoice(e.target.value as CaptureMode)}>
        <option value="system" disabled={!windows}>电脑系统声{windows ? '' : '（限 Windows）'}</option>
        <option value="dual" disabled={!windows}>双路采集{windows ? '' : '（限 Windows）'}</option>
        <option value="mic">外部麦克风</option>
      </select>
      {mode !== 'system' && <select aria-label="麦克风设备" value={micId} disabled={working || hasInput(routes.mic)}
        onFocus={() => void refreshDevices()} onChange={e => setMicId(e.target.value)}>
        <option value="">默认麦克风</option>
        {micId && !devices.some(d => d.deviceId === micId) && <option value={micId}>原设备已断开</option>}
        {devices.map((d, i) => <option key={d.deviceId} value={d.deviceId}>{d.label || `麦克风 ${i + 1}`}</option>)}
      </select>}
    </div>
    {active && <div className={styles.channels}>{inputs[mode].map(source => {
      const channel = routes[source];
      const action = hasInput(channel) ? channel.phase === 'retrying' ? '取消重连' : '暂停' : '恢复';
      const name = titles[source];
      return <div className={styles.channel} key={source}>
        {source === 'system' ? <Monitor size={14} /> : <Mic size={14} />}
        <span>{name}</span>
        <meter aria-label={`${name}电平`} min={0} max={1} ref={el => { meters.current[source] = el; }} />
        <span className={styles[channel.phase]}>{statusLabels[channel.phase]}{channel.attempt && ` ${channel.attempt}/3`}</span>
        <button type="button" aria-label={`${action}${name}`} disabled={working || channel.phase === 'stopping'}
          onClick={() => hasInput(channel) ? void stopOne(source).catch(onError) : startOne(source)}>{action}</button>
      </div>;
    })}</div>}
    <div className={styles.actions}>
      {!active && <Preflight mode={mode} micId={micId} state={state} refreshDevices={refreshDevices} />}
      <button type="button" className={active ? styles.secondary : styles.primary} disabled={working}
        onClick={active ? () => void stopAll().catch(onError) : startAll}>
        {active ? <Pause size={15} /> : <Play size={15} fill="currentColor" />}
        {working ? '处理中…' : active ? '暂停采集' : '开始采集'}
      </button>
    </div>
    {active && inputs[mode].map(source => {
      const { phase, message } = routes[source];
      const suspended = state.settings.autoAnswer && source === preferredSource && ['error', 'retrying', 'idle'].includes(phase);
      if (!message && !suspended) return null;
      return <p key={source} className={styles.warning} role="status">{titles[source]} · {message || '已暂停'}{suspended && ' · 自动回答暂停'}</p>;
    })}
  </div>;
  return { stopAll, controls, recording, preferredSource };
}

type Check = AudioSource | 'asr' | 'llm';
function Preflight({ mode, micId, state, refreshDevices }: {
  mode: CaptureMode; micId: string; state: Snapshot; refreshDevices: () => Promise<void>;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const pending = useRef<AbortController | null>(null);
  const [current, setCurrent] = useState<Check>();
  const [level, setLevel] = useState(0);
  const [results, setResults] = useState<Partial<Record<Check, { good: boolean; text: string }>>>({});
  useEffect(() => () => { pending.current?.abort(); }, []);
  function close() {
    pending.current?.abort(); pending.current = null;
    setCurrent(undefined); setResults({});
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
    setResults(old => ({ ...old, [kind]: result }));
    setCurrent(undefined); pending.current = null;
  }
  function row(kind: Check, configured = true) {
    const result = results[kind];
    const running = current === kind;
    const label = titles[kind];
    return <div key={kind} className={styles.check}>
      <div><strong>{label}</strong>
        <p role="status" className={running || !result ? '' : result.good ? styles.listening : styles.error}>
          {running ? '检测中…' : result?.text || (!isDesktop ? '需使用桌面版' : configured ? '待检测' : '请先在设置中填写密钥')}
        </p>
        {running && (kind === 'mic' || kind === 'system') && <meter aria-label={`${label}自检电平`} value={Math.sqrt(level)} />}
      </div>
      <button type="button" className={styles.secondary} aria-label={`检测${label}`} disabled={!!current || !isDesktop || !configured} onClick={() => void check(kind)}>
        {result ? '重新检测' : '检测'}
      </button>
    </div>;
  }
  return <>
    <button type="button" className={styles.preflight} onClick={() => dialog.current?.showModal()}><Activity size={15} />会前自检</button>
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
