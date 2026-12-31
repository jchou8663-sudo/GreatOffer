import WebSocket from 'ws';
import type { Settings } from '../../src/shared/types';
import { AliyunConnection } from './aliyun';

export interface ASRResult { text: string; final: boolean; speechFinal: boolean; speechEnd?: number }
export interface ASRConnection {
  start(): Promise<void>;
  send(data: ArrayBuffer): void;
  finalize(): Promise<void>;
  stop(): Promise<void>;
}

// 预检和实际采集从同一份配置创建通道，测试端点只允许由主进程注入。
export function createASR(
  settings: Settings, keys: { asr: string; asrAppKey: string },
  onTranscript: (result: ASRResult) => void, onError: (message: string) => void, endpoint?: string,
): ASRConnection {
  if (settings.asrProvider === 'aliyun') {
    if (!keys.asrAppKey || !keys.asr) throw new Error('请先在设置中填写阿里云 AppKey 和临时 Token');
    return new AliyunConnection(keys.asr, keys.asrAppKey, onTranscript, onError, endpoint);
  }
  if (!keys.asr) throw new Error('请先在设置中填写 Deepgram 密钥');
  const connection = new DeepgramConnection(onTranscript, onError, endpoint);
  return {
    start: () => connection.start(keys.asr, settings.asrModel, settings.asrLanguage),
    send: data => connection.send(data),
    finalize: () => connection.finalize(),
    stop: () => connection.stop(),
  };
}

export class DeepgramConnection {
  private socket?: WebSocket;
  private keepAlive?: ReturnType<typeof setInterval>;
  private onFinal?: (error?: Error) => void;
  private sentMs = 0;
  private sentAt = 0;
  private closing = false;
  private errorReported = false;
  constructor(
    private onTranscript: (result: ASRResult) => void,
    private onError: (message: string) => void,
    private endpoint = 'wss://api.deepgram.com/v1/listen',
  ) {}

  async start(key: string, model: string, language: string) {
    const url = new URL(this.endpoint);
    Object.entries({ model, language, encoding: 'linear16', sample_rate: '16000', channels: '1', interim_results: 'true', punctuate: 'true', smart_format: 'true', endpointing: '600', utterance_end_ms: '1200' })
      .forEach(([name, value]) => url.searchParams.set(name, value));
    this.closing = false;
    const socket = this.socket = new WebSocket(url, { headers: { Authorization: `Token ${key}` }, handshakeTimeout: 12000, maxPayload: 1_000_000, followRedirects: false });
    let aliveAt = Date.now();
    socket.on('pong', () => { aliveAt = Date.now(); });
    socket.on('message', raw => {
      aliveAt = Date.now();
      try {
        const buffer = Buffer.isBuffer(raw) ? raw : Array.isArray(raw) ? Buffer.concat(raw) : Buffer.from(raw);
        if (buffer.byteLength > 1_000_000) return;
        const event = JSON.parse(buffer.toString());
        if (event.type === 'Results') {
          const alternative = event.channel?.alternatives?.[0];
          const text = alternative?.transcript;
          // 服务端词尾以音频起点为基准。用最近发出的 PCM 帧对齐本机时钟，缺少词时间时不伪造延迟。
          const wordEnd = alternative?.words?.at(-1)?.end;
          const speechEnd = Number.isFinite(wordEnd) && wordEnd >= 0 && wordEnd * 1000 <= this.sentMs && this.sentAt
            ? Math.round(this.sentAt - this.sentMs + wordEnd * 1000) : undefined;
          if (typeof text === 'string' && text.length <= 16000) {
            this.onTranscript({ text, final: !!event.is_final, speechFinal: !!event.speech_final, speechEnd });
            if (event.is_final && text.trim()) this.onFinal?.();
          }
        } else if (event.type === 'UtteranceEnd') {
          this.onTranscript({ text: '', final: true, speechFinal: true });
        } else if (event.type === 'Error') this.fail('转写服务返回错误，请检查模型、语言及账户额度');
      } catch { this.fail('转写服务返回了无法解析的数据'); }
    });
    socket.on('error', () => this.fail('转写连接失败，请检查网络、Deepgram 密钥与账户额度'));
    socket.on('close', () => {
      clearInterval(this.keepAlive);
      if (!this.closing) this.fail('转写连接已断开，请检查网络');
    });
    await new Promise<void>((resolve, reject) => {
      const cleanup = () => { socket.off('open', open); socket.off('error', error); socket.off('close', close); };
      const open = () => { cleanup(); resolve(); };
      const error = () => { cleanup(); reject(new Error('无法连接 Deepgram，请检查网络和密钥')); };
      const close = () => { cleanup(); reject(new Error('转写连接在建立前已关闭')); };
      socket.once('open', open); socket.once('error', error); socket.once('close', close);
    });
    this.keepAlive = setInterval(() => {
      if (socket.readyState !== WebSocket.OPEN) return;
      if (Date.now() - aliveAt > 16000) { this.fail('转写连接超时，请检查网络'); return; }
      socket.ping();
      socket.send(JSON.stringify({ type: 'KeepAlive' }));
    }, 4000);
  }

  private fail(message: string) {
    if (this.closing || this.errorReported) return;
    this.errorReported = true;
    this.onFinal?.(new Error(message));
    this.onError(message);
    this.socket?.terminate();
  }
  send(data: ArrayBuffer) {
    if (!this.socket || this.socket.readyState !== WebSocket.OPEN || this.closing) return;
    if (this.socket.bufferedAmount > 512000) { this.fail('音频发送积压，请检查网络'); return; }
    this.sentAt = Date.now();
    this.sentMs += data.byteLength / 32; // 16 kHz 单声道 PCM16 每毫秒 32 字节
    this.socket.send(Buffer.from(data), { binary: true });
  }
  async finalize() {
    const socket = this.socket;
    if (!socket || socket.readyState !== WebSocket.OPEN || this.closing) throw new Error('提问通道已断开');
    if (this.onFinal) throw new Error('正在确认当前转写');
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => this.onFinal?.(new Error('当前语音尚未确认，请稍后重试或选段提问')), 2000);
      this.onFinal = error => {
        clearTimeout(timer); this.onFinal = undefined;
        if (error) reject(error); else resolve();
      };
      socket.send(JSON.stringify({ type: 'Finalize' }));
    });
  }
  async stop() {
    this.onFinal?.(new Error('采集已暂停，未发送当前问题'));
    this.closing = true;
    clearInterval(this.keepAlive);
    const socket = this.socket;
    if (!socket || socket.readyState === WebSocket.CLOSED) return;
    if (socket.readyState !== WebSocket.OPEN) { socket.terminate(); return; }
    await new Promise<void>(resolve => {
      const timeout = setTimeout(() => { socket.terminate(); resolve(); }, 2200);
      socket.once('close', () => { clearTimeout(timeout); resolve(); });
      socket.send(JSON.stringify({ type: 'CloseStream' }));
    });
  }
}
