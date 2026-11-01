import { api } from './api';
import type { AudioSource } from './shared/types';

interface Capture { stream: MediaStream; context: AudioContext; input: MediaStreamAudioSourceNode; node: AudioWorkletNode; stopping?: Promise<void> }
export class AudioCapture {
  private captures = new Map<AudioSource, Capture>();
  constructor(private onLevel: (source: AudioSource, level: number) => void, private onEnded: (source: AudioSource) => void) {}
  async start(source: AudioSource) {
    if (this.captures.has(source)) return;
    let stream: MediaStream | undefined;
    let context: AudioContext | undefined;
    try {
      stream = source === 'mic'
        ? await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, channelCount: 1 }, video: false })
        : await navigator.mediaDevices.getDisplayMedia({ audio: true, video: { frameRate: 1, width: 320, height: 180 } });
      if (!stream.getAudioTracks().length) throw new Error('没有捕获到系统声音，请检查 Windows 音频输出设备');
      // Chromium resamples the input before it reaches the worklet.
      context = new AudioContext({ sampleRate: 16000 });
      if (context.sampleRate !== 16000) throw new Error('当前设备无法初始化 16 kHz 音频采集');
      await context.audioWorklet.addModule(new URL('./audio-worklet.js', window.location.href).href);
      const input = context.createMediaStreamSource(new MediaStream(stream.getAudioTracks()));
      const node = new AudioWorkletNode(context, 'pcm-capture');
      const capture = { stream, context, input, node };
      this.captures.set(source, capture);
      await api.startAudio(source);
      node.port.onmessage = event => {
        if (event.data.data instanceof ArrayBuffer) {
          api.sendAudio(source, event.data.data);
          this.onLevel(source, event.data.level);
        }
      };
      input.connect(node); node.connect(context.destination);
      await context.resume();
      stream.getTracks().forEach(track => track.addEventListener('ended', () => this.onEnded(source), { once: true }));
    } catch (error) {
      const current = this.captures.get(source);
      if (current) {
        // A connection error can also trigger the UI's stop handler. Join that
        // cleanup rather than closing the same AudioContext a second time.
        await this.stop(source).catch(() => {});
      } else {
        stream?.getTracks().forEach(track => track.stop());
        if (context && context.state !== 'closed') await context.close().catch(() => {});
        await api.stopAudio(source).catch(() => {});
      }
      if (error instanceof DOMException && error.name === 'NotAllowedError') throw new Error('音频权限未授予，请在系统隐私设置中允许麦克风或屏幕录制');
      throw error;
    }
  }
  async stop(source: AudioSource) {
    const capture = this.captures.get(source);
    if (!capture) { await api.stopAudio(source); return; }
    if (capture.stopping) return capture.stopping;
    capture.stopping = (async () => {
      capture.input.disconnect();
      await new Promise<void>(resolve => {
        const timeout = setTimeout(resolve, 150);
        capture.node.port.addEventListener('message', event => { if (event.data.flushed) { clearTimeout(timeout); resolve(); } }, { once: false });
        capture.node.port.postMessage('flush');
      });
      capture.node.disconnect(); capture.node.port.close();
      capture.stream.getTracks().forEach(track => track.stop());
      await capture.context.close();
      this.captures.delete(source);
      this.onLevel(source, 0);
      await api.stopAudio(source);
    })();
    return capture.stopping;
  }
  async stopAll() { await Promise.all((['system', 'mic'] as const).map(source => this.stop(source))); }
  has(source: AudioSource) { return this.captures.has(source); }
}
