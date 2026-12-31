import { randomUUID } from 'node:crypto';
import WebSocket from 'ws';
import type { ASRConnection, ASRResult } from './asr';

const id = () => randomUUID().replaceAll('-', '');
const gateway = 'wss://nls-gateway-cn-shanghai.aliyuncs.com/ws/v1';
const authError = '阿里云鉴权失败，请更新临时 Token 并检查 AppKey 是否属于同一账号';

function taskError(code: unknown) {
  // status_text 和连接错误可能带有凭据，界面只显示本地说明和数字错误码。
  const hint = code === 403 || code === 40020106 || code === 41000003 ? authError
    : code === 40000004 ? '阿里云转写等待音频超时，请检查采集设备'
    : '阿里云转写失败，请检查 Token、项目的 16 kHz 模型及并发额度';
  return Number.isInteger(code) ? `${hint}（${code}）` : hint;
}

/** 一次音频采集可以包含多次 NLS 任务。每条通道独立处理临时结果、断句和尾帧。 */
export class AliyunConnection implements ASRConnection {
  private socket?: WebSocket;
  private taskId = '';
  private phase: 'idle' | 'starting' | 'listening' | 'draining' = 'idle';
  private stopped = false;
  private heartbeat?: ReturnType<typeof setInterval>;
  private settle?: (error?: Error) => void;
  private draining?: Promise<void>;
  private lastFinal = 0;
  private interimIndex = 0;
  private sentMs = 0;
  private sentAt = 0;
  private buffered: ArrayBuffer[] = [];
  private bufferedBytes = 0;

  constructor(
    private token: string, private appKey: string,
    private onTranscript: (result: ASRResult) => void,
    private onError: (message: string) => void,
    private endpoint = gateway,
  ) {}

  private command(name: 'StartTranscription' | 'StopTranscription') {
    const header = { appkey: this.appKey, namespace: 'SpeechTranscriber', name, task_id: this.taskId, message_id: id() };
    const payload = name === 'StartTranscription' ? {
      format: 'pcm', sample_rate: 16000, enable_intermediate_result: true,
      enable_punctuation_prediction: true, enable_inverse_text_normalization: true,
      enable_words: true, max_sentence_silence: 600,
    } : undefined;
    this.socket!.send(JSON.stringify({ header, payload }));
  }

  // WebSocket 打开尚未通过项目鉴权。启动与停止分别等到服务端确认，且都要有超时。
  private waitForAck(timeout: number, message: string) {
    return new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => this.close(new Error(message)), timeout);
      this.settle = error => {
        clearTimeout(timer);
        this.settle = undefined;
        if (error) reject(error); else resolve();
      };
    });
  }

  async start() {
    if (this.stopped || this.phase !== 'idle') throw new Error('转写任务状态已变化');
    const url = new URL(this.endpoint);
    url.searchParams.set('token', this.token);
    const socket = this.socket = new WebSocket(url, { followRedirects: false, maxPayload: 1_000_000, handshakeTimeout: 12000 });
    this.taskId = id();
    this.lastFinal = this.interimIndex = this.sentMs = this.sentAt = 0;
    this.phase = 'starting';
    this.draining = undefined;
    let aliveAt = Date.now();
    socket.on('open', () => {
      if (socket !== this.socket) return;
      this.command('StartTranscription');
      this.heartbeat = setInterval(() => {
        if (socket !== this.socket || socket.readyState !== WebSocket.OPEN) return;
        if (Date.now() - aliveAt > 16000) this.close(new Error('阿里云转写连接超时，请检查网络'));
        else socket.ping();
      }, 4000);
    });
    socket.on('pong', () => { aliveAt = Date.now(); });
    socket.on('message', raw => {
      if (socket !== this.socket) return;
      aliveAt = Date.now();
      try { this.receive(JSON.parse(raw.toString())); }
      catch { this.close(new Error('阿里云转写返回了无法解析的数据')); }
    });
    socket.on('error', error => {
      if (socket !== this.socket) return;
      this.close(new Error(/response: (401|403)\b/.test(error.message) ? authError : '无法连接阿里云转写，请检查网络和临时 Token'));
    });
    socket.on('close', () => {
      if (socket === this.socket) this.close(new Error('阿里云转写连接中断，请检查网络和临时 Token'));
    });
    await this.waitForAck(12000, '阿里云转写启动超时，请检查网络、AppKey 和临时 Token');
  }

  private receive({ header, payload }: {
    header: { name: string; task_id?: string; status: number };
    payload?: { index: number; result: string; words?: { endTime: number }[] };
  }) {
    if (header.task_id && header.task_id !== this.taskId) return;
    if (header.name === 'TaskFailed' || header.status !== 20000000) {
      this.close(new Error(taskError(header.status))); return;
    }
    if (header.name === 'TranscriptionStarted' && this.phase === 'starting') {
      this.phase = 'listening';
      this.settle?.();
      const frames = this.takeBuffered();
      for (const frame of frames) this.send(frame);
      return;
    }
    if (header.name === 'TranscriptionCompleted') {
      this.close(this.phase === 'draining' ? undefined : new Error('阿里云转写任务提前结束'));
      return;
    }
    if (this.phase !== 'listening' && this.phase !== 'draining') return;
    const final = header.name === 'SentenceEnd';
    if (!final && header.name !== 'TranscriptionResultChanged') return;
    if (!payload || !Number.isInteger(payload.index) || typeof payload.result !== 'string' || payload.result.length > 16000) {
      this.close(new Error('阿里云转写结果格式不正确')); return;
    }
    if (payload.index <= this.lastFinal || payload.index < this.interimIndex) return;
    if (final) this.lastFinal = payload.index;
    if (payload.result.trim()) this.interimIndex = final ? 0 : payload.index;
    const end = payload.words?.at(-1)?.endTime;
    // 词时间为本任务内毫秒偏移。payload.time 含静音，不能用作最后一个词的时间。
    const speechEnd = end !== undefined && Number.isFinite(end) && end >= 0 && end <= this.sentMs && this.sentAt
      ? Math.round(this.sentAt - this.sentMs + end) : undefined;
    this.onTranscript({ text: payload.result, final, speechFinal: final, speechEnd });
  }

  private close(error?: Error) {
    const socket = this.socket;
    if (!socket) return;
    this.socket = undefined;
    this.phase = 'idle';
    clearInterval(this.heartbeat);
    this.settle?.(error);
    if (error) {
      this.takeBuffered();
      socket.terminate();
      if (!this.stopped) this.onError(error.message);
    } else socket.close();
  }

  private takeBuffered() {
    this.bufferedBytes = 0;
    const frames = this.buffered;
    this.buffered = [];
    return frames;
  }

  send(data: ArrayBuffer) {
    if (this.stopped || !this.socket) return;
    if (this.phase !== 'listening') {
      // 截断后新任务尚未就绪，只缓存下一段现场音频，不能发给已停止的旧任务。
      this.bufferedBytes += data.byteLength;
      if (this.bufferedBytes > 12000 * 32) { this.close(new Error('转写切换等待超过 12 秒音频，请检查网络')); return; }
      this.buffered.push(data);
      return;
    }
    if (this.socket.readyState !== WebSocket.OPEN) return;
    if (this.socket.bufferedAmount > 512000) { this.close(new Error('音频发送积压，请检查网络')); return; }
    this.sentMs += data.byteLength / 32;
    this.sentAt = Date.now();
    this.socket.send(Buffer.from(data), { binary: true });
  }

  private drain() {
    if (this.draining) return this.draining;
    this.phase = 'draining';
    this.draining = this.waitForAck(2200, '阿里云转写未确认最后一句，请检查网络');
    this.command('StopTranscription');
    return this.draining;
  }

  async finalize() {
    if (this.phase !== 'listening' || this.stopped || !this.interimIndex) throw new Error('当前没有可截断的语音');
    // NLS 不支持流内 Finalize。先排空旧任务，确认本句，再为后续语音建立独立任务。
    const index = this.interimIndex;
    await this.drain();
    if (this.stopped) throw new Error('采集已暂停，未发送当前问题');
    const confirmed = this.interimIndex === 0 && this.lastFinal >= index;
    // 新任务握手与本题生成并行。启动失败已通过 onError 通知本路自动重连。
    void this.start().catch(() => {});
    if (!confirmed) {
      this.onTranscript({ text: '', final: true, speechFinal: false });
      throw new Error('当前语音尚未确认，请选段提问或重新输入');
    }
  }

  async stop() {
    this.stopped = true;
    this.takeBuffered();
    if (this.phase === 'starting') this.close(new Error('采集已暂停'));
    else if (this.phase !== 'idle') await this.drain().catch(() => {});
  }
}
