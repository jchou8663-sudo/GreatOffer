import { test, expect } from '@playwright/test';
import { emptySnapshot, type DesktopAPI } from '../../src/shared/types';

test('Windows 双路自检、分路恢复与暂停不会切换提问来源', async ({ page }) => {
  // 完全替换设备和 IPC。浏览器测试不请求用户权限、不访问真实服务。
  const initial = emptySnapshot();
  initial.platform = 'win32';
  initial.settings = { ...initial.settings, asrKeySet: true, llmKeySet: true, autoAnswer: true };
  await page.addInitScript(state => {
    const calls: string[] = [];
    let update = () => {};
    const emit = () => { state.revision++; update(); };
    const desktop: Partial<DesktopAPI> = {
      snapshot: async () => structuredClone(state),
      onSnapshot: notify => {
        update = () => notify(structuredClone(state));
        return () => { update = () => {}; };
      },
      onAnswerShortcut: () => () => {},
      newSession: async () => {
        state.session = { id: crypto.randomUUID(), title: '双路测试', startedAt: Date.now(), transcripts: [], answers: [] };
        calls.push('new'); emit();
      },
      probe: async kind => { calls.push('probe-' + kind); return 32; },
      setAutoAnswer: async enabled => { state.settings.autoAnswer = enabled; emit(); },
      setCaptureMode: async mode => { state.captureMode = mode; calls.push('mode-' + mode); emit(); },
      startAudio: async source => {
        calls.push('start-' + source); state.asr[source] = 'listening'; state.audioErrors[source] = ''; emit();
      },
      pauseSource: async source => { state.asr[source] = 'idle'; emit(); },
      stopAudio: async source => { calls.push('stop-' + source); state.asr[source] = 'idle'; emit(); },
      sendAudio: source => { calls.push('pcm-' + source); },
    };
    Object.defineProperty(window, 'desktop', { value: desktop });
    window.addEventListener('test-disconnect', () => {
      state.asr.system = 'error'; state.audioErrors.system = '系统声模拟断开'; emit();
    });
    window.addEventListener('test-change-model', () => {
      state.settings.model = 'another-model'; emit();
    });
    Object.defineProperty(window, 'audioLog', { value: calls });
    const track = { addEventListener() {}, stop() {} };
    const stream = { getTracks: () => [track], getAudioTracks: () => [track] };
    Object.defineProperty(navigator, 'mediaDevices', { value: {
      enumerateDevices: async () => [{ kind: 'audioinput', label: '备用麦克风', deviceId: 'usb' }],
      getDisplayMedia: async () => stream,
      getUserMedia: async (constraints: { audio: MediaTrackConstraints }) => {
        if ((constraints.audio.deviceId as { exact?: string })?.exact !== 'usb') throw new DOMException('Denied', 'NotAllowedError');
        return stream;
      },
    } });
    Object.defineProperty(window, 'MediaStream', { value: class {} });
    Object.defineProperty(window, 'AudioContext', { value: class {
      sampleRate = 16000; destination = {}; audioWorklet = { addModule: async () => {} };
      createMediaStreamSource() { return { connect() {}, disconnect() {} }; }
      async resume() {}
      async close() {}
    } });
    Object.defineProperty(window, 'AudioWorkletNode', { value: class {
      flush?: (event: unknown) => void;
      port = {
        onmessage: (_event: unknown) => {}, close() {},
        addEventListener: (_name: string, flush: (event: unknown) => void) => { this.flush = flush; },
        postMessage: () => this.flush?.({ data: { flushed: true } }),
      };
      connect() { this.port.onmessage({ data: { data: new ArrayBuffer(3200), level: 0.2 } }); }
      disconnect() {}
    } });
  }, initial);
  const calls = () => page.evaluate(() => (window as unknown as { audioLog: string[] }).audioLog);
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  await page.goto('/');
  await expect(page.getByLabel('采集模式')).toHaveValue('dual');
  await button('会前自检').click();
  const dialog = page.getByRole('dialog');
  await expect(dialog).toContainText('可能产生费用');
  await button('检测系统声').click();
  await expect(dialog).toContainText('已授权，检测到声音');
  expect(await calls()).toEqual([]);
  await button('检测语音转写').click();
  await expect(dialog).toContainText('握手 32 ms');
  await button('检测回答模型').click();
  await expect(dialog).toContainText('首字 32 ms');
  await button('检测麦克风').click();
  await expect(dialog).toContainText('未授权');
  await button('关闭自检').click();
  await expect(button('会前自检')).toContainText('3/4');
  await button('会前自检').click();
  await expect(dialog).toContainText('首字 32 ms');
  await expect(dialog).toContainText('未授权');
  await button('关闭自检').click();
  const auto = page.getByRole('switch', { name: '自动回答' });
  await expect(auto).toBeChecked();
  await button('开始采集').click();
  await expect(page.getByText(/麦克风 · 未授权/)).toBeVisible();
  await expect(button('暂停系统声')).toBeVisible();
  expect(await calls()).toEqual(['probe-asr', 'probe-llm', 'new', 'mode-dual', 'start-system', 'pcm-system']);
  await button('更换设备').click();
  await page.getByLabel('麦克风设备').selectOption('usb');
  await page.keyboard.press('Escape');
  await button('恢复麦克风').click();
  await expect(button('暂停麦克风')).toBeVisible();
  await button('采集设置').click();
  await expect(page.getByLabel('麦克风设备')).toBeDisabled();
  await expect(page.getByLabel(/本次采集全局/)).toBeVisible();
  await page.keyboard.press('Escape');
  await auto.click();
  await expect(auto).not.toBeChecked();
  await auto.click();
  await expect(auto).toBeChecked();
  await page.evaluate(() => window.dispatchEvent(new Event('test-disconnect')));
  await expect(page.getByText(/系统声模拟断开.*自动回答暂停/)).toBeVisible();
  await expect(page.getByLabel('实时转写', { exact: true })).toContainText('仅麦克风 · 自动回答暂停');
  await expect(button('暂停麦克风')).toBeVisible();
  await expect.poll(async () => (await calls()).filter(item => item === 'start-system').length).toBe(2);
  await expect(button('暂停系统声')).toBeVisible();
  expect((await calls()).filter(item => item.startsWith('mode-') || item.startsWith('stop-'))).toEqual(['mode-dual', 'stop-system']);
  await button('暂停采集').click();
  await expect(button('开始采集')).toBeEnabled();
  await expect(page.getByLabel('实时转写', { exact: true })).toContainText('已暂停');
  const after = await calls();
  expect(after.slice(-3)[0]).toBe('mode-null');
  expect(after.slice(-2).sort()).toEqual(['stop-mic', 'stop-system']);
  await button('会前自检').click();
  await expect(dialog).not.toContainText('未授权');
  await expect(dialog).toContainText('首字 32 ms');
  await page.evaluate(() => window.dispatchEvent(new Event('test-change-model')));
  await expect(dialog).not.toContainText('首字 32 ms');
  await expect(dialog).toContainText('握手 32 ms');
  await expect(dialog).toContainText('已授权，检测到声音');
  expect(await calls()).toEqual(after);
});

test('会前自检缺少转写凭据时可直接打开设置', async ({ page }) => {
  await page.addInitScript(state => {
    const desktop: Partial<DesktopAPI> = {
      snapshot: async () => state,
      onSnapshot: () => () => {},
      onAnswerShortcut: () => () => {},
    };
    Object.defineProperty(window, 'desktop', { value: desktop });
  }, emptySnapshot());
  await page.goto('/');
  await page.getByRole('button', { name: '会前自检' }).click();
  await page.getByRole('button', { name: '配置语音转写' }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(page.getByLabel('阿里云 AppKey')).toBeVisible();
});
