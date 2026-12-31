import { expect, test, type Page } from '@playwright/test';
import { ANSWER_LIMIT, emptySnapshot, type Answer, type DesktopAPI, type StateUpdate } from '../../src/shared/types';

function answer(n: number, fields: Partial<Answer> = {}): Answer {
  return { id: String(n), at: n, question: `第${n}题`, status: 'complete', text: '关键词 · 例子\n\n回答正文', ...fields };
}

async function open(page: Page, answers: Answer[]) {
  const session = { id: 'review', startedAt: Date.now(), title: '练习', transcripts: [], answers };
  const state = { ...emptySnapshot(), session, platform: 'win32' };
  state.settings.llmKeySet = state.settings.asrKeySet = true;
  await page.addInitScript(initial => {
    const desktop: Partial<DesktopAPI> = {
      snapshot: async () => initial,
      onSnapshot: notify => {
        const receive = (event: Event) => notify((event as CustomEvent<StateUpdate>).detail);
        window.addEventListener('test-answer', receive);
        return () => window.removeEventListener('test-answer', receive);
      },
      onAnswerShortcut: () => () => {},
    };
    Object.defineProperty(window, 'desktop', { value: desktop });
  }, state);
  await page.goto('/');
  const panel = page.getByRole('region', { name: '参考回答' });
  const reader = panel.getByRole('region', { name: '回答内容' });
  const heading = reader.getByRole('heading').first();
  await expect(heading).toHaveText(answers.at(-1)!.question);
  const push = (item: Answer) => page.evaluate(detail => window.dispatchEvent(new CustomEvent('test-answer', { detail })), {
    changes: { revision: ++state.revision }, session: { id: session.id, title: session.title, answer: item },
  });
  return { reader, heading, push, button: (name: string) => panel.getByRole('button', { name, exact: true }) };
}

test('流式回答从开头阅读，回看或上滚时不被新题打断，回到最新后恢复跟随', async ({ page }) => {
  const long = '关键词 · 例子\n\n' + '回答中的一段话。\n\n'.repeat(80);
  const { reader, heading, push, button } = await open(page, [answer(1, { text: long }), answer(2)]);
  await button('上一题').click();
  await expect(button('回到最新')).toBeVisible();
  await reader.evaluate(node => { node.scrollTop = 90; });
  await push(answer(3, { status: 'streaming' }));
  await push(answer(3));
  await push(answer(4, { status: 'streaming' }));
  await expect(heading).toHaveText('第1题');
  await expect(button('2 条新回答')).toBeVisible();
  expect(await reader.evaluate(node => node.scrollTop)).toBe(90);
  await button('2 条新回答').click();
  await push(answer(4, { status: 'streaming', text: long }));
  await expect(heading).toHaveText('第4题');
  await expect(reader.getByText('回答中的一段话。').first()).toBeInViewport();
  await reader.evaluate(node => { node.scrollTop = node.scrollHeight; });
  await reader.evaluate(node => { node.scrollTop = 75; });
  await expect(button('恢复跟随')).toBeVisible();
  await push(answer(4, { text: long }));
  await push(answer(5));
  await expect(button('1 条新回答')).toBeVisible();
  expect(await reader.evaluate(node => node.scrollTop)).toBe(75);
  await button('下一题').click();
  await expect(heading).toHaveText('第5题');
  await push(answer(6));
  await expect(heading).toHaveText('第6题');
});

test('目录按题干检索并标注回答状态，详情区可查看每题和本场耗时', async ({ page }) => {
  const { heading, button } = await open(page, [
    answer(1, { question: 'Redis 如何防重？', metrics: { firstTokenMs: 123 } }),
    answer(2, { status: 'error', error: '服务暂不可用' }), answer(3, { status: 'streaming' }),
  ]);
  await button('题目目录').click();
  const directory = page.getByRole('dialog', { name: '题目目录' });
  await expect(directory.getByText('失败')).toBeVisible();
  await expect(directory.getByText('生成中')).toBeVisible();
  const search = directory.getByLabel('搜索题目');
  await search.fill('不存在');
  await expect(directory.getByText('没有匹配的题目')).toBeVisible();
  await search.fill('redis');
  await directory.getByRole('button', { name: /Redis/ }).click();
  await expect(heading).toHaveText('Redis 如何防重？');
  await expect(page.getByText('模型首字 123 ms')).toBeHidden();
  await button('耗时详情').click();
  await expect(page.getByText('模型首字 123 ms')).toBeVisible();
  await button('本场耗时统计').click();
  await expect(page.getByRole('dialog')).toContainText('P95');
  await page.keyboard.press('Escape');
  await button('下一题').click();
  await expect(page.getByText('服务暂不可用')).toBeVisible();
});

test('窄屏长会话淘汰旧题后保留相邻题目和切题入口', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 812 });
  const { heading, button, push } = await open(page, Array.from({ length: ANSWER_LIMIT }, (_, i) => answer(i + 1)));
  await button('题目目录').click();
  await page.getByLabel('搜索题目').fill('第1题');
  await page.getByLabel('搜索题目').press('Enter');
  await expect(heading).toHaveText('第1题');
  await push(answer(ANSWER_LIMIT + 1));
  await expect(heading).toHaveText('第2题');
  await expect(button('上一题')).toBeDisabled();
  await button('1 条新回答').click();
  await expect(heading).toHaveText(`第${ANSWER_LIMIT + 1}题`);
  await expect(button('下一题')).toBeDisabled();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375);
});
