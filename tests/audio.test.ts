import { afterEach, expect, it, vi } from 'vitest';

afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); vi.resetModules(); });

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

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(done => { resolve = done; });
  return { resolve, promise };
}

async function fixture() {
  const bridge = {
    startAudio: vi.fn(async (_source: string) => {}),
    stopAudio: vi.fn(async (_source: string) => {}),
    sendAudio: vi.fn(),
  };
  vi.stubGlobal('window', { desktop: bridge, location: { href: 'file:///mock/index.html' } });
  const createTrack = () => {
    const events = new EventTarget();
    return { stop: vi.fn(), addEventListener: events.addEventListener.bind(events), end: () => events.dispatchEvent(new Event('ended')) };
  };
  const mic = createTrack(), system = createTrack();
  const stream = (track: typeof mic) => ({ getAudioTracks: () => [track], getTracks: () => [track] });
  const devices = {
    getUserMedia: vi.fn(async (_constraints: unknown) => stream(mic)),
    getDisplayMedia: vi.fn(async () => stream(system)),
  };
  vi.stubGlobal('navigator', { mediaDevices: devices });
  vi.stubGlobal('MediaStream', class {});
  const close = vi.fn(async () => {});
  vi.stubGlobal('AudioContext', class {
    sampleRate = 16000; destination = {}; audioWorklet = { addModule: async () => {} };
    createMediaStreamSource() { return { connect() {}, disconnect() {} }; }
    close = close;
    async resume() {}
  });
  const frames: ((value: number) => void)[] = [];
  vi.stubGlobal('AudioWorkletNode', class {
    flush?: (event: unknown) => void;
    port = {
      onmessage: (_event: unknown) => {}, close() {},
      addEventListener: (_name: string, cb: (event: unknown) => void) => { this.flush = cb; },
      postMessage: () => this.flush?.({ data: { flushed: true } }),
    };
    constructor() {
      frames.push(level => this.port.onmessage({ data: { level, data: new ArrayBuffer(3200) } }));
    }
    connect() {} disconnect() {}
  });
  const { AudioCapture, measureInput } = await import('../src/audio');
  const status = vi.fn();
  const capture = new AudioCapture(vi.fn(), status);
  return { bridge, devices, stream, mic, system, close, frames, status, capture, measureInput };
}

it('keeps system audio when microphone permission fails and restores the selected mic independently', async () => {
  const { capture, devices, mic, system, bridge, status } = await fixture();
  devices.getUserMedia.mockRejectedValueOnce(new DOMException('blocked', 'NotAllowedError'));
  await Promise.all([capture.start('system'), expect(capture.start('mic')).rejects.toThrow('blocked')]);
  expect(status).toHaveBeenCalledWith('mic', { phase: 'error', message: expect.stringContaining('未授权') });
  expect(capture.has('system')).toBe(true);
  expect(bridge.stopAudio).not.toHaveBeenCalled();
  await capture.start('mic', 'usb-mic');
  expect(devices.getUserMedia).toHaveBeenLastCalledWith(expect.objectContaining({ audio: expect.objectContaining({ deviceId: { exact: 'usb-mic' } }) }));
  mic.end();
  await vi.waitFor(() => expect(capture.has('mic')).toBe(false));
  expect(status).toHaveBeenLastCalledWith('mic', { phase: 'error', message: expect.stringContaining('已断开') });
  expect(system.stop).not.toHaveBeenCalled();
  expect(bridge.stopAudio.mock.calls).toEqual([['mic']]);
  await capture.stopAll();
  expect(system.stop).toHaveBeenCalledOnce();
});

it('reconnects only the dropped ASR stream, limits retries and leaves manual recovery available', async () => {
  const { capture, bridge, status, devices, system, mic, frames } = await fixture();
  await capture.start('system'); await capture.start('mic');
  vi.useFakeTimers();
  capture.disconnected('system', '断线');
  capture.disconnected('system', '重复通知');
  frames[0](0.2); frames[1](0.3);
  expect(bridge.sendAudio.mock.calls.map(c => c[0])).toEqual(['mic']);
  await vi.advanceTimersByTimeAsync(1000);
  expect(status).toHaveBeenLastCalledWith('system', { phase: 'listening' });
  expect(devices.getDisplayMedia).toHaveBeenCalledOnce();
  expect(bridge.sendAudio).toHaveBeenCalledOnce();
  // 短暂恢复后再次断线不能重置重试预算。
  bridge.startAudio.mockRejectedValue(new Error('仍然断线'));
  capture.disconnected('system', '断线');
  await vi.advanceTimersByTimeAsync(60000);
  expect(bridge.startAudio.mock.calls.map(c => c[0])).toEqual(['system', 'mic', 'system', 'system', 'system']);
  expect(status).toHaveBeenLastCalledWith('system', { phase: 'error', message: expect.stringContaining('重连已达上限') });
  expect(system.stop).toHaveBeenCalledOnce();
  expect(mic.stop).not.toHaveBeenCalled();
  expect(capture.has('system')).toBe(false);
  bridge.startAudio.mockResolvedValue(undefined);
  await capture.start('system');
  expect(status).toHaveBeenLastCalledWith('system', { phase: 'listening' });
  await capture.stopAll();
});

it('cancels a scheduled reconnect and releases a late device grant after pause', async () => {
  const { capture, bridge, devices, mic, stream } = await fixture();
  const permission = deferred<ReturnType<typeof stream>>();
  devices.getUserMedia.mockReturnValueOnce(permission.promise);
  const starting = capture.start('mic');
  await capture.start('system');
  vi.useFakeTimers();
  capture.disconnected('system', '断线');
  await vi.advanceTimersByTimeAsync(100);
  await capture.stopAll();
  permission.resolve(stream(mic));
  await expect(starting).rejects.toMatchObject({ name: 'AbortError' });
  await vi.advanceTimersByTimeAsync(60000);
  expect(mic.stop).toHaveBeenCalledOnce();
  expect(bridge.startAudio.mock.calls).toEqual([['system']]);
  expect(bridge.stopAudio.mock.calls).toEqual([['system']]);
});

it('sends first frames only after successful ASR startup, without replaying frames after pause', async () => {
  const { bridge, capture, frames } = await fixture();
  const connected = deferred<void>();
  bridge.startAudio.mockReturnValueOnce(connected.promise);
  const starting = capture.start('mic');
  await vi.waitFor(() => expect(bridge.startAudio).toHaveBeenCalledOnce());
  frames[0](0.25);
  expect(bridge.sendAudio).not.toHaveBeenCalled();
  connected.resolve();
  await starting;
  expect(bridge.sendAudio).toHaveBeenCalledOnce();
  await capture.stopAll();
  frames[0](0.3);
  expect(bridge.sendAudio).toHaveBeenCalledOnce();
});

it('measures local input through the worklet without opening ASR and releases devices on cancel', async () => {
  const { bridge, measureInput, system, mic, frames, close } = await fixture();
  vi.useFakeTimers();
  const controller = new AbortController();
  const level = vi.fn();
  const result = measureInput('system', '', controller.signal, level);
  await vi.advanceTimersByTimeAsync(100);
  frames[0](0.3); frames[0](0.6);
  await vi.advanceTimersByTimeAsync(3000);
  expect(await result).toBe(0.6);
  expect(level).toHaveBeenLastCalledWith(0.6);
  const cancelled = measureInput('mic', '', controller.signal, level);
  await vi.advanceTimersByTimeAsync(100);
  controller.abort();
  await expect(cancelled).rejects.toMatchObject({ name: 'AbortError' });
  expect(close).toHaveBeenCalledTimes(2);
  expect(mic.stop).toHaveBeenCalledOnce();
  expect(system.stop).toHaveBeenCalledOnce();
  expect(bridge.startAudio).not.toHaveBeenCalled();
  expect(bridge.sendAudio).not.toHaveBeenCalled();
  expect(bridge.stopAudio).not.toHaveBeenCalled();
});
