import { expect, test, type Page } from '@playwright/test';
import { ANSWER_LIMIT, emptySnapshot, type Answer, type DesktopAPI, type StateUpdate } from '../../src/shared/types';

const answer = (n: number): Answer => ({
  id: String(n), at: n, status: 'complete', question: `第${n}题`, text: `回答${n}。`.repeat(n === 1 ? 200 : 1),
});

async function openOverlay(page: Page, platform = 'browser') {
  const session = { id: 'first', title: '练习', startedAt: 1, transcripts: [], answers: [answer(1), answer(2)] };
  const state = { ...emptySnapshot(), platform, overlayVisible: true, session };
  await page.addInitScript(initial => {
    const calls: (number | string)[] = [];
    const desktop: Partial<DesktopAPI> = {
      snapshot: async () => initial,
      onSnapshot: notify => {
        const receive = (event: Event) => notify((event as CustomEvent<StateUpdate>).detail);
        window.addEventListener('test-update', receive);
        return () => window.removeEventListener('test-update', receive);
      },
      onAnswerShortcut: () => () => {},
      onOverlayShortcut: () => () => {},
      setOverlayOpacity: async value => { calls.push(value); },
      pauseCapture: async () => { calls.push('pause'); },
    };
    Object.defineProperty(window, 'desktop', { value: desktop });
    Object.defineProperty(window, 'overlayCalls', { value: calls });
  }, state);
  await page.goto('/#/overlay');
  await expect(page.getByRole('heading')).toHaveText('第2题');
  const send = (data: StateUpdate) => page.evaluate(detail => window.dispatchEvent(new CustomEvent('test-update', { detail })), data);
  return {
    calls: () => page.evaluate(() => (window as unknown as { overlayCalls: (number | string)[] }).overlayCalls),
    capture: (on: boolean) => send({ changes: { revision: ++state.revision, captureMode: on ? 'mic' : null,
      asr: { mic: on ? 'listening' : 'idle', system: 'idle' } } }),
    push: (item: Answer) => send({ changes: { revision: ++state.revision }, session: { id: session.id, title: session.title, answer: item } }),
    replace: (answers: Answer[], id = session.id) => send({ ...state, revision: ++state.revision, session: { ...session, id, answers } }),
  };
}

test('悬浮窗回看时保留题目和滚动位置，翻至末题或回到最新后继续跟随', async ({ page }) => {
  await page.setViewportSize({ width: 340, height: 320 });
  const { push } = await openOverlay(page);
  const heading = page.getByRole('heading');
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  await page.keyboard.press('ArrowLeft');
  await expect(heading).toHaveText('第1题');
  await expect(button('上一题')).toBeDisabled();
  await heading.evaluate(node => { node.parentElement!.scrollTop = 90; });
  await push({ ...answer(3), status: 'streaming', text: '正在生成的片段' });
  await expect(page.getByText(/^1\s*\/\s*3$/)).toBeVisible();
  await expect(heading).toHaveText('第1题');
  expect(await heading.evaluate(node => node.parentElement!.scrollTop)).toBe(90);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(340);
  await push(answer(3));
  await button('下一题').click();
  await expect(heading).toHaveText('第2题');
  await page.keyboard.press('ArrowRight');
  await expect(page.getByText('回答3。')).toBeVisible();
  await expect(button('下一题')).toBeDisabled();
  await push(answer(4));
  await expect(heading).toHaveText('第4题');
  await button('上一题').click();
  await expect(heading).toHaveText('第3题');
  await button('回到最新').click();
  await expect(heading).toHaveText('第4题');
  await push(answer(5));
  await expect(heading).toHaveText('第5题');
});

test('回看的题目超出保留上限时显示仍在列表的最早一题，切换会话才重置到最新', async ({ page }) => {
  const { push, replace } = await openOverlay(page);
  await page.keyboard.press('ArrowLeft');
  await expect(page.getByRole('heading')).toHaveText('第1题');
  await replace(Array.from({ length: ANSWER_LIMIT }, (_, i) => answer(i + 1)));
  await expect(page.getByText(new RegExp(`^1\\s*/\\s*${ANSWER_LIMIT}$`))).toBeVisible();
  await push(answer(ANSWER_LIMIT + 1));
  await expect(page.getByRole('heading')).toHaveText('第2题');
  await replace([answer(7), answer(8)], 'second');
  await expect(page.getByRole('heading')).toHaveText('第8题');
});

test('悬浮窗调节阅读选项时不翻题，仅正文仍可翻题，重新打开保留偏好', async ({ page }) => {
  await page.setViewportSize({ width: 340, height: 320 });
  const { calls } = await openOverlay(page, 'win32');
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  await button('阅读设置').click();
  await page.getByRole('slider', { name: '正文字号' }).press('ArrowLeft');
  await page.getByRole('slider', { name: '窗口不透明度' }).press('ArrowLeft');
  await expect.poll(calls).toContain(0.95);
  await page.getByLabel('仅显示正文').check();
  await button('完成').click();
  await expect(page.getByRole('heading')).toHaveCount(0);
  await expect(page.getByText('回答2。')).toHaveCSS('font-size', '15px');
  await page.keyboard.press('ArrowLeft');
  await expect(button('上一题')).toBeDisabled();
  await page.reload();
  await expect(page.getByText('回答2。')).toHaveCSS('font-size', '15px');
  await expect.poll(calls).toContain(0.95);
  await button('阅读设置').click();
  await button('恢复默认').click();
  await button('完成').click();
  await expect(page.getByRole('heading')).toHaveText('第2题');
  await expect(page.getByText('回答2。')).toHaveCSS('font-size', '16px');
  await expect.poll(calls).toContain(1);
});

test('Linux 不发透明度指令，快速暂停仅在采集期间可用且等状态确认', async ({ page }) => {
  const { calls, capture } = await openOverlay(page, 'linux');
  await page.getByRole('button', { name: '阅读设置' }).click();
  await expect(page.getByRole('slider', { name: '窗口不透明度' })).toBeDisabled();
  await expect(page.getByText(/仅 Windows 和 macOS/)).toBeVisible();
  await page.keyboard.press('Escape');
  const pause = page.getByRole('button', { name: '暂停采集' });
  await expect(pause).toHaveCount(0);
  await capture(true);
  await pause.click();
  expect(await calls()).toEqual(['pause']);
  await expect(page.getByText('麦克风 · 采集中')).toBeVisible();
  await capture(false);
  await expect(pause).toHaveCount(0);
});
