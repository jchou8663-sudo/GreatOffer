import { expect, test } from '@playwright/test';
import { emptySnapshot, type DesktopAPI, type SessionReview } from '../../src/shared/types';

test('筛选会话、就地回看和收藏题目不切换会话，重命名保留收藏', async ({ page }) => {
  const initial = emptySnapshot();
  initial.history = [
    { id: 'db', title: '数据库练习', startedAt: Date.parse('2026-12-20T10:00'), endedAt: Date.parse('2026-12-20T11:00'), answerCount: 2 },
    { id: 'os', title: '系统设计', startedAt: Date.parse('2026-12-19T10:00'), endedAt: Date.parse('2026-12-19T11:00'), answerCount: 1 },
  ];
  await page.addInitScript(state => {
    const review: SessionReview = {
      answers: [
        { id: 'db1', question: '主键如何选择？', status: 'complete', text: '可以使用递增主键。', at: 1 },
        { id: 'db2', question: '如何设计索引？', status: 'complete', text: '先确定查询条件。', at: 2 },
      ],
    };
    let emit = () => {};
    const desktop: Partial<DesktopAPI> = {
      snapshot: async () => structuredClone(state),
      onSnapshot: notify => {
        emit = () => { state.revision++; notify(structuredClone(state)); };
        return () => { emit = () => {}; };
      },
      onAnswerShortcut: () => () => {},
      reviewAnswers: async id => {
        if (id !== 'db') throw new Error('加载了未展开的会话');
        return structuredClone(review);
      },
      favoriteAnswer: async (id, answerId, favorite) => {
        review.favoriteIds = favorite ? [answerId] : [];
        state.history.find(item => item.id === id)!.favoriteCount = review.favoriteIds.length;
        emit();
        return review.favoriteIds;
      },
      renameSession: async (id, title) => {
        state.history.find(item => item.id === id)!.title = title;
        emit();
      },
    };
    Object.defineProperty(window, 'desktop', { value: desktop });
  }, initial);
  await page.goto('/');
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  await button('会话记录').click();
  const search = page.getByLabel('搜索会话标题');
  await search.fill('系统');
  await expect(page.getByRole('heading', { name: '数据库练习' })).toBeHidden();
  await search.clear();
  const date = page.getByLabel('按练习日期筛选');
  // 按浏览器本地日期筛选，不假设测试机所在时区。
  const localDay = await page.evaluate(at => {
    const local = new Date(at);
    return [local.getFullYear(), String(local.getMonth() + 1).padStart(2, '0'), String(local.getDate()).padStart(2, '0')].join('-');
  }, initial.history[0].startedAt);
  await date.fill(localDay);
  await expect(page.getByRole('heading', { name: '系统设计' })).toBeHidden();
  await date.clear();
  await button('展开题目 数据库练习').click();
  await page.getByLabel('搜索本场题目').fill('索引');
  await expect(button('主键如何选择？')).toBeHidden();
  await button('如何设计索引？').click();
  await expect(page.getByText('先确定查询条件。')).toBeVisible();
  await button('收藏 如何设计索引？').click();
  await button('只看收藏').click();
  await expect(page.getByRole('heading', { name: '系统设计' })).toBeHidden();
  await button('重命名会话 数据库练习').click();
  await page.getByLabel('会话标题', { exact: true }).fill('  索引复盘  ');
  await button('保存').click();
  await expect(page.getByRole('heading', { name: '索引复盘' })).toBeVisible();
  await page.setViewportSize({ width: 375, height: 812 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375);
  await button('取消收藏 如何设计索引？').click();
  await expect(page.getByRole('heading', { name: '没有匹配的会话' })).toBeVisible();
  await button('清除筛选').click();
  await expect(page.getByRole('heading', { name: '系统设计' })).toBeVisible();
  expect(await page.evaluate(() => JSON.stringify(localStorage))).not.toContain('索引');
});
