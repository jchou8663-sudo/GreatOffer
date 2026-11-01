import { afterEach, expect, it, vi } from 'vitest';

afterEach(() => { vi.unstubAllGlobals(); vi.resetModules(); });

it('joins error-triggered cleanup when ASR startup and a UI stop race', async () => {
  let rejectStart: (error: Error) => void = () => {};
  const stopTrack = vi.fn();
  const closeContext = vi.fn(async function (this: any) { this.state = 'closed'; });
  const stopAudio = vi.fn(async () => {});
  const bridge = {
    startAudio: vi.fn(() => new Promise<void>((_resolve, reject) => { rejectStart = reject; })),
    stopAudio, sendAudio: vi.fn(),
  };
  vi.stubGlobal('window', { desktop: bridge, location: { href: 'file:///tmp/app/index.html' } });
  vi.stubGlobal('navigator', { mediaDevices: { getUserMedia: async () => ({ getAudioTracks: () => [track], getTracks: () => [track] }) } });
  const track = { stop: stopTrack, addEventListener: vi.fn() };
  vi.stubGlobal('MediaStream', class {});
  vi.stubGlobal('AudioContext', class {
    state = 'running'; sampleRate = 16000; audioWorklet = { addModule: async () => {} }; destination = {};
    createMediaStreamSource() { return { connect: vi.fn(), disconnect: vi.fn() }; }
    close = closeContext;
    async resume() {}
  });
  vi.stubGlobal('AudioWorkletNode', class {
    listeners: ((event: any) => void)[] = [];
    port = { onmessage: null, close: vi.fn(), addEventListener: (_name: string, callback: (event: any) => void) => this.listeners.push(callback), postMessage: () => setTimeout(() => this.listeners.forEach(cb => cb({ data: { flushed: true } })), 10) };
    connect() {} disconnect() {}
  });
  const { AudioCapture } = await import('../src/audio');
  const capture = new AudioCapture(() => {}, () => {});
  const starting = capture.start('mic');
  const failure = expect(starting).rejects.toThrow('network failed');
  await vi.waitFor(() => expect(bridge.startAudio).toHaveBeenCalled());
  const stopping = capture.stop('mic');
  rejectStart(new Error('network failed'));
  await Promise.all([failure, stopping]);
  expect(closeContext).toHaveBeenCalledTimes(1); expect(stopTrack).toHaveBeenCalledTimes(1);
  expect(stopAudio).toHaveBeenCalledTimes(1); expect(capture.has('mic')).toBe(false);
});
