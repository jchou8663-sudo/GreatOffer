import { expect, test, type Page } from '@playwright/test';
import { emptySnapshot, type DesktopAPI, type AnswerRequest } from '../../src/shared/types';
import { defaultShortcuts } from '../../src/shared/shortcuts';
import { createDemoSession } from '../../src/shared/demo';

async function open(page: Page) {
  const state = emptySnapshot();
  const sample = createDemoSession();
  state.platform = 'win32';
  state.captureMode = 'dual';
  state.asr = { system: 'listening', mic: 'listening' };
  state.settings = { ...state.settings, llmKeySet: true, asrKeySet: true, shortcuts: defaultShortcuts };
  state.session = {
    ...sample, demo: false, endedAt: undefined,
    answers: Array.from({ length: 12 }, (_, i) => ({ ...sample.answers[0], id: String(i), metrics: { firstTokenMs: 260 } })),
  };
  await page.addInitScript(initial => {
    const requests: (AnswerRequest | string)[] = [];
    let update = () => {};
    const desktop: Partial<DesktopAPI> = {
      snapshot: async () => structuredClone(initial),
      onSnapshot: notify => {
        update = () => { initial.revision++; notify(structuredClone(initial)); };
        return () => {};
      },
      onAnswerShortcut: () => () => {},
      answer: async request => { requests.push(request); },
      cutQuestion: async (_id, source) => { requests.push(source); },
      captureScreen: async () => {
        // 只使用测试像素，避免读取真实桌面。
        const canvas = document.createElement('canvas');
        canvas.width = 600; canvas.height = 400;
        return canvas.toDataURL('image/jpeg');
      },
    };
    Object.defineProperty(window, 'desktop', { value: desktop });
    Object.defineProperty(window, 'requests', { value: requests });
    window.addEventListener('start-answer', () => {
      initial.session!.answers.at(-1)!.status = 'streaming';
      initial.settings.shortcuts!.answer = 'CommandOrControl+Shift+Enter';
      update();
    });
  }, state);
  await page.goto('/');
  await expect(page.getByRole('heading', { name: sample.answers[0].question })).toBeVisible();
  const calls = () => page.evaluate(() => (window as unknown as { requests: (AnswerRequest | string)[] }).requests);
  return { calls, sample, button: (name: string) => page.getByRole('button', { name, exact: true }) };
}

test('选段后快捷键和按钮都提交选段，生成中使用新的提问键排队', async ({ page }) => {
  const { button, calls, sample } = await open(page);
  await button('选段提问').click();
  await page.getByLabel('选择第 2 段').check();
  await page.getByLabel('选择第 1 段').check();
  await expect(page.getByRole('button', { name: /回答选中的 2 段/ })).toBeEnabled();
  await page.keyboard.press('Control+Enter');
  const expected = { transcriptIds: [sample.transcripts[1].id, sample.transcripts[0].id], question: '', enqueue: true };
  await expect.poll(calls).toMatchObject([expected]);
  await button('选段提问').click();
  await page.getByLabel('选择第 2 段').check();
  await page.getByLabel('选择第 1 段').check();
  await page.getByRole('button', { name: /回答选中的 2 段/ }).click();
  await expect.poll(calls).toMatchObject([expected, expected]);
  await page.getByRole('button', { name: /立即回答/ }).click();
  await expect.poll(calls).toMatchObject([expected, expected, 'system']);
  await page.evaluate(() => window.dispatchEvent(new Event('start-answer')));
  const input = page.getByLabel('输入面试问题');
  await input.fill('下一题');
  await expect(page.getByRole('button', { name: /加入待答/ })).toBeEnabled();
  await input.press('Control+Enter');
  expect(await calls()).toHaveLength(3);
  await input.press('Control+Shift+Enter');
  await expect.poll(calls).toMatchObject([expected, expected, 'system', { question: '下一题', enqueue: true }]);
  await expect(button('停止生成')).toBeVisible();
});

test('截图在本地预览裁剪，快捷键不发送，手动发送只包含选区', async ({ page }) => {
  const { button, calls } = await open(page);
  await button('截图提问').click();
  await page.getByRole('button', { name: /预览与裁剪/ }).click();
  const box = (await page.getByAltText('截图预览').boundingBox())!;
  await page.mouse.move(box.x + 20, box.y + 10);
  await page.mouse.down();
  await page.mouse.move(box.x + 270, box.y + 180);
  await page.mouse.up();
  await button('应用裁剪').click();
  await expect(page.getByAltText('待发送的主屏幕截图')).toHaveJSProperty('naturalWidth', 250);
  await page.getByLabel('输入面试问题').press('Control+Enter');
  await expect(page.getByRole('alert')).toContainText('请核对截图');
  expect(await calls()).toHaveLength(0);
  await button('发送截图并回答').click();
  await expect.poll(calls).toHaveLength(1);
  const request = (await calls())[0] as AnswerRequest;
  expect(request.enqueue).toBe(false);
  expect(await page.evaluate(async src => {
    const img = new Image(); img.src = src; await img.decode();
    return [img.naturalWidth, img.naturalHeight];
  }, request.image!)).toEqual([250, 170]);
});

test('桌面尺寸下可直接阅读和提问，分栏支持拖动、键盘、重置和重新打开', async ({ page }) => {
  const errors: string[] = [];
  page.on('console', message => { if (message.type() === 'error') errors.push(message.text()); });
  const { button } = await open(page);
  await expect(page.getByRole('navigation', { name: '主导航' })).toBeHidden();
  await button('上一题').click();
  for (const [width, height] of [[1366, 768], [1280, 720], [850, 620]]) {
    await page.setViewportSize({ width, height });
    await expect(page.getByText(/我会让数据库/)).toBeInViewport({ ratio: 1 });
    await expect(page.getByRole('button', { name: /立即回答/ })).toBeInViewport({ ratio: 1 });
    expect(await page.locator('main').evaluate(e => e.scrollWidth - e.clientWidth)).toBe(0);
  }
  const bar = page.getByRole('separator');
  const box = (await bar.boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + 80);
  await page.mouse.down();
  await page.mouse.move(box.x + 100, box.y + 80);
  await page.mouse.up();
  const width = Number(await bar.getAttribute('aria-valuenow'));
  expect(width).toBeGreaterThan(39);
  await bar.press('ArrowLeft');
  await expect(bar).toHaveAttribute('aria-valuenow', String(width - 2));
  await page.reload();
  await expect(bar).toHaveAttribute('aria-valuenow', String(width - 2));
  await bar.dblclick();
  await expect(bar).toHaveAttribute('aria-valuenow', '39');
  expect(errors).toEqual([]);
});
