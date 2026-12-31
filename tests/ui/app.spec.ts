import { test, expect } from '@playwright/test';

test('preview has honest empty states and a functional demonstration', async ({ page }) => {
  const errors: string[] = []; page.on('pageerror', e => errors.push(e.message));
  await page.goto('/');
  await expect(page.getByRole('heading', { name: '面试练习', exact: true })).toBeVisible();
  await expect(page.getByText('从一段对话开始')).toBeVisible();
  await page.screenshot({ path: 'test-results/workspace-empty.png', fullPage: true });
  await page.getByRole('button', { name: '先看看演示' }).click();
  await expect(page.getByText('预置演示', { exact: true })).toBeVisible();
  await expect(page.getByRole('heading', { name: '如何保证订单接口的幂等性？' })).toBeVisible();
  await expect(page.getByText('我 · 麦克风', { exact: true })).toBeVisible();
  await page.screenshot({ path: 'test-results/workspace-demo.png', fullPage: true });
  await page.getByRole('button', { name: '会话记录', exact: true }).click();
  await expect(page.getByRole('heading', { name: '演示 · 项目经验与技术追问' })).toBeVisible();
  expect(errors).toEqual([]);
});

test('settings validate endpoints and keep preview credentials off storage', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('button', { name: /服务与设置/ }).click();
  const address = page.getByLabel('API 服务地址');
  const model = page.getByLabel('模型名称', { exact: true });
  const key = page.getByLabel('API 密钥', { exact: true });
  await expect(address).toHaveValue('https://open.bigmodel.cn/api/anthropic');
  await expect(model).toHaveValue('glm-5.2');
  await expect(key).toHaveValue('');
  await page.screenshot({ path: 'test-results/settings-glm.png', fullPage: true });
  await key.fill('draft-for-zhipu');
  await page.getByRole('button', { name: /glm-5\.1-air/ }).click();
  await expect(model).toHaveValue('glm-5.1-air');
  await expect(key).toHaveValue('draft-for-zhipu');
  await address.fill('https://other.example/v1');
  await expect(key).toHaveValue('');
  await expect(page.getByText(/自动追加 \/chat\/completions/)).toBeVisible();
  await key.fill('draft-for-other');
  await page.getByRole('button', { name: /glm-5\.2/ }).click();
  await expect(key).toHaveValue('');
  await expect(address).toHaveValue('https://open.bigmodel.cn/api/anthropic');
  await expect(model).toHaveValue('glm-5.2');
  await expect(page.getByLabel('转写模型')).toHaveValue('nova-3');
  const language = page.getByLabel('识别语言');
  await expect(language).toHaveValue('zh-CN');
  await language.selectOption('multi');
  await expect(language).toHaveValue('multi');
  await address.fill('http://untrusted.example/v1');
  await page.getByRole('button', { name: '保存设置', exact: true }).click();
  await expect(page.getByText(/服务地址须使用 HTTPS/)).toBeVisible();
  await page.getByRole('button', { name: '个人背景', exact: true }).click();
  await expect(page.getByRole('heading', { name: '让回答与你有关' })).toBeVisible();
  await page.getByLabel(/简历内容/).fill('负责后端订单系统');
  await page.getByRole('button', { name: '保存设置', exact: true }).click();
  await expect(page.getByRole('alert')).toContainText('此功能需要桌面版');
  expect(await page.evaluate(() => Object.keys(localStorage))).toEqual([]);
});

test('375 px layout stays within the viewport across pages', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 812 });
  await page.goto('/');
  await page.getByRole('button', { name: '先看看演示' }).click();
  await page.screenshot({ path: 'test-results/mobile-demo.png', fullPage: true });
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375);
  await page.getByRole('button', { name: /服务与设置/ }).click();
  await expect(page.getByRole('heading', { name: '连接你的 AI 服务' })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375);
});
