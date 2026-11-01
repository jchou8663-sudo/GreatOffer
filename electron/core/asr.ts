import WebSocket from 'ws';

export interface ASRResult { text: string; final: boolean; speechFinal: boolean }
export class DeepgramConnection {
  private socket?: WebSocket;
  private keepAlive?: ReturnType<typeof setInterval>;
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
    socket.on('message', raw => {
      try {
        const buffer = Buffer.isBuffer(raw) ? raw : Array.isArray(raw) ? Buffer.concat(raw) : Buffer.from(raw);
        if (buffer.byteLength > 1_000_000) return;
        const event = JSON.parse(buffer.toString());
        if (event.type === 'Results') {
          const text = event.channel?.alternatives?.[0]?.transcript;
          if (typeof text === 'string' && text.length <= 16000) this.onTranscript({ text, final: !!event.is_final, speechFinal: !!event.speech_final });
        } else if (event.type === 'UtteranceEnd') {
          this.onTranscript({ text: '', final: true, speechFinal: true });
        } else if (event.type === 'Error') this.fail('转写服务返回错误，请检查模型、语言及账户额度');
      } catch { this.fail('转写服务返回了无法解析的数据'); }
    });
    socket.on('error', () => this.fail('转写连接失败，请检查网络、Deepgram 密钥与账户额度'));
    socket.on('close', () => {
      clearInterval(this.keepAlive);
      if (!this.closing) this.fail('转写连接已断开，请停止采集后重新开始');
    });
    await new Promise<void>((resolve, reject) => {
      const cleanup = () => { socket.off('open', open); socket.off('error', error); socket.off('close', close); };
      const open = () => { cleanup(); resolve(); };
      const error = () => { cleanup(); reject(new Error('无法连接 Deepgram，请检查网络和密钥')); };
      const close = () => { cleanup(); reject(new Error('转写连接在建立前已关闭')); };
      socket.once('open', open); socket.once('error', error); socket.once('close', close);
    });
    this.keepAlive = setInterval(() => {
      if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify({ type: 'KeepAlive' }));
    }, 4000);
  }

  private fail(message: string) {
    if (this.closing || this.errorReported) return;
    this.errorReported = true;
    this.onError(message);
    this.socket?.terminate();
  }
  send(data: ArrayBuffer) {
    if (!this.socket || this.socket.readyState !== WebSocket.OPEN || this.closing) return;
    if (this.socket.bufferedAmount > 512000) { this.fail('音频发送积压，转写已停止，请检查网络后重新开始'); return; }
    this.socket.send(Buffer.from(data), { binary: true });
  }
  async stop() {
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
