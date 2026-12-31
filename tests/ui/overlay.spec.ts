import { expect, test, type Page } from '@playwright/test';
import { ANSWER_LIMIT, emptySnapshot, type Answer, type DesktopAPI, type StateUpdate } from '../../src/shared/types';

const answer = (n: number): Answer => ({
  id: String(n), at: n, status: 'complete', question: `第${n}题`, text: `回答${n}。`.repeat(n === 1 ? 200 : 1),
});

async function openOverlay(page: Page) {
  const session = { id: 'first', title: '练习', startedAt: 1, transcripts: [], answers: [answer(1), answer(2)] };
  const state = { ...emptySnapshot(), overlayVisible: true, session };
  await page.addInitScript(initial => {
    const desktop: Partial<DesktopAPI> = {
      snapshot: async () => initial,
      onSnapshot: notify => {
        const receive = (event: Event) => notify((event as CustomEvent<StateUpdate>).detail);
        window.addEventListener('test-update', receive);
        return () => window.removeEventListener('test-update', receive);
      },
      onAnswerShortcut: () => () => {},
      onOverlayShortcut: () => () => {},
    };
    Object.defineProperty(window, 'desktop', { value: desktop });
  }, state);
  await page.goto('/#/overlay');
  await expect(page.getByRole('heading')).toHaveText('第2题');
  const send = (data: StateUpdate) => page.evaluate(detail => window.dispatchEvent(new CustomEvent('test-update', { detail })), data);
  return {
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
