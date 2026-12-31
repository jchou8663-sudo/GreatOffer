import { api } from './api';
import type { AudioSource } from './shared/types';

interface Input { close(flush: boolean): Promise<void> }

export interface AudioStatus {
  phase: 'idle' | 'connecting' | 'listening' | 'retrying' | 'stopping' | 'error';
  message?: string;
  attempt?: number;
}

const retryDelays = [1000, 2000, 4000];

interface Capture {
  controller: AbortController;
  input?: Input;
  ready: boolean;
  attempts: number;
  remote: boolean;
  draining?: Promise<void>;
  stopping?: Promise<void>;
  timer?: ReturnType<typeof setTimeout>;
}

export function audioError(error: unknown): string {
  if (error instanceof DOMException) {
    if (error.name === 'NotAllowedError') return '未授权，请允许麦克风或屏幕录制';
    if (error.name === 'NotFoundError' || error.name === 'OverconstrainedError') return '找不到设备，请检查连接或重新选择';
    if (error.name === 'NotReadableError') return '无法读取设备，请检查设备连接和占用情况';
  }
  return (error instanceof Error ? error.message : String(error)).replace(/^Error invoking remote method '[^']+': Error: /, '');
}

// 自检和正式采集经过同一个 16 kHz Worklet。只有正式采集的回调能把 PCM 交给主进程。
async function openInput(
  source: AudioSource, deviceId: string, signal: AbortSignal,
  onFrame: (pcm: ArrayBuffer, level: number) => void, onEnded: () => void,
): Promise<Input> {
  signal.throwIfAborted();
  const stream = source === 'mic'
    ? await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: true, noiseSuppression: true, channelCount: 1, ...(deviceId ? { deviceId: { exact: deviceId } } : {}) },
      video: false,
    })
    : await navigator.mediaDevices.getDisplayMedia({ audio: true, video: { frameRate: 1, width: 320, height: 180 } });
  let context: AudioContext | undefined;
  let released = false;
  const release = () => {
    if (released) return;
    released = true;
    stream.getTracks().forEach(track => track.stop());
    if (context && context.state !== 'closed') return context.close().catch(() => {});
  };
  // 权限对话框不能主动关闭。等待期间若用户暂停，在系统返回设备时立即释放。
  try {
    signal.throwIfAborted();
    signal.addEventListener('abort', release, { once: true });
    if (!stream.getAudioTracks().length) throw new Error(source === 'system' ? '未捕获系统声音，请检查 Windows 输出设备' : '未找到麦克风');
    context = new AudioContext({ sampleRate: 16000 });
    if (context.sampleRate !== 16000) throw new Error('当前设备无法初始化 16 kHz 音频采集');
    await context.audioWorklet.addModule(new URL('./audio-worklet.js', window.location.href).href);
    signal.throwIfAborted();
    const input = context.createMediaStreamSource(new MediaStream(stream.getAudioTracks()));
    const node = new AudioWorkletNode(context, 'pcm-capture');
    node.port.onmessage = event => {
      if (event.data.data instanceof ArrayBuffer) onFrame(event.data.data, event.data.level);
    };
    input.connect(node); node.connect(context.destination);
    await context.resume();
    signal.throwIfAborted();
    for (const track of stream.getTracks()) {
      if (track.readyState === 'ended') throw new Error('设备已断开，请检查连接');
      track.addEventListener('ended', onEnded, { once: true });
    }
    return {
      async close(flush) {
        try {
          input.disconnect();
          if (flush) await new Promise<void>(resolve => {
            const timeout = setTimeout(resolve, 150);
            node.port.addEventListener('message', event => { if (event.data.flushed) { clearTimeout(timeout); resolve(); } });
            node.port.postMessage('flush');
          });
          node.disconnect(); node.port.close();
        } finally { await release(); }
      },
    };
  } catch (error) {
    await release();
    throw error;
  } finally { signal.removeEventListener('abort', release); }
}

export async function measureInput(source: AudioSource, deviceId: string, signal: AbortSignal, onLevel: (level: number) => void) {
  let peak = 0;
  let ended = false;
  let frames = 0;
  const input = await openInput(source, deviceId, signal, (_, level) => {
    peak = Math.max(peak, level);
    frames++;
    onLevel(level);
  }, () => { ended = true; });
  try {
    signal.throwIfAborted();
    await new Promise<void>(resolve => {
      const finish = () => { clearTimeout(timer); signal.removeEventListener('abort', finish); resolve(); };
      const timer = setTimeout(finish, 3000);
      signal.addEventListener('abort', finish, { once: true });
    });
    signal.throwIfAborted();
    if (ended || !frames) throw new Error('未收到连续音频，请检查设备连接');
    return peak;
  } finally { await input.close(false); }
}

export class AudioCapture {
  private captures = new Map<AudioSource, Capture>();
  constructor(private onLevel: (source: AudioSource, level: number) => void, private onStatus: (source: AudioSource, status: AudioStatus) => void) {}

  async start(source: AudioSource, deviceId = '') {
    if (this.captures.has(source)) return;
    const slot: Capture = { controller: new AbortController(), ready: false, remote: false, attempts: 0 };
    const { signal } = slot.controller;
    this.captures.set(source, slot);
    this.onStatus(source, { phase: 'connecting' });
    try {
      // 握手期间只在内存保留最近 12 秒的首段音频。断线期间不积压、不重放。
      const pending: ArrayBuffer[] = [];
      let initializing = true;
      const input = await openInput(source, deviceId, signal, (data, level) => {
        if (this.captures.get(source) !== slot) return;
        this.onLevel(source, level);
        if (slot.ready) api.sendAudio(source, data);
        else if (initializing) {
          if (pending.length >= 120) pending.shift();
          pending.push(data);
        }
      }, () => {
        if (!signal.aborted && this.captures.get(source) === slot) void this.stop(source, '设备已断开，请检查连接后恢复').catch(() => {});
      });
      if (signal.aborted) { await input.close(false); return; }
      slot.input = input;
      await this.connect(source, slot);
      initializing = false;
      if (slot.ready) for (const frame of pending) api.sendAudio(source, frame);
      pending.length = 0;
    } catch (error) {
      if (this.captures.get(source) === slot) await this.stop(source, audioError(error)).catch(() => {});
      throw error;
    }
  }

  private async connect(source: AudioSource, slot: Capture) {
    slot.remote = true;
    await api.startAudio(source);
    if (slot.controller.signal.aborted) return;
    slot.ready = true;
    this.onStatus(source, { phase: 'listening' });
    // 短时间反复握手成功后立即断开，仍计入同一次故障的重试预算。
    if (slot.attempts) slot.timer = setTimeout(() => { slot.attempts = 0; }, 30000);
  }
  private closeRemote(source: AudioSource, slot: Capture) {
    if (slot.remote) { slot.remote = false; slot.draining = api.stopAudio(source); }
    return slot.draining;
  }

  disconnected(source: AudioSource, message: string) {
    const slot = this.captures.get(source);
    if (!slot?.ready || slot.controller.signal.aborted) return;
    slot.ready = false;
    void this.retry(source, slot, message);
  }
  private async retry(source: AudioSource, slot: Capture, message: string) {
    if (slot.controller.signal.aborted) return;
    clearTimeout(slot.timer);
    const delay = retryDelays[slot.attempts++];
    if (delay === undefined) {
      await this.stop(source, `重连已达上限。${message}`).catch(() => {});
      return;
    }
    this.onStatus(source, { phase: 'retrying', message, attempt: slot.attempts });
    try { await this.closeRemote(source, slot); }
    catch (error) { await this.stop(source, audioError(error)).catch(() => {}); return; }
    if (slot.controller.signal.aborted) return;
    // 保持已有设备和权限，单独重建出错的转写通道。
    slot.timer = setTimeout(() => {
      void this.connect(source, slot).catch(error => this.retry(source, slot, audioError(error)));
    }, delay);
  }

  async stop(source: AudioSource, reason?: string) {
    const slot = this.captures.get(source);
    if (!slot) { this.onStatus(source, { phase: 'idle' }); return; }
    if (slot.stopping) return slot.stopping;
    slot.controller.abort();
    clearTimeout(slot.timer);
    this.onStatus(source, { phase: 'stopping' });
    slot.stopping = (async () => {
      try {
        try { await slot.input?.close(slot.ready); }
        finally { await this.closeRemote(source, slot); }
      } catch (error) {
        reason = audioError(error);
        throw error;
      } finally {
        this.captures.delete(source);
        this.onLevel(source, 0);
        this.onStatus(source, reason ? { phase: 'error', message: reason } : { phase: 'idle' });
      }
    })();
    return slot.stopping;
  }
  async stopAll() {
    const results = await Promise.allSettled([this.stop('system'), this.stop('mic')]);
    for (const result of results) if (result.status === 'rejected') throw result.reason;
  }
  has(source: AudioSource) { return this.captures.has(source); }
}
