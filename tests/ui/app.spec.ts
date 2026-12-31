import { test, expect } from '@playwright/test';
import { emptySnapshot, type DesktopAPI, type SettingsInput } from '../../src/shared/types';

test('preview has honest empty states and a functional demonstration', async ({ page }) => {
  const errors: string[] = []; page.on('pageerror', e => errors.push(e.message));
  await page.goto('/');
  await expect(page.getByRole('heading', { name: '面试练习', exact: true })).toBeVisible();
  await expect(page.getByText('从一段对话开始')).toBeVisible();
  await page.screenshot({ path: 'test-results/workspace-empty.png', fullPage: true });
  await page.getByRole('button', { name: '先看看演示' }).click();
  await expect(page.getByText('预置演示', { exact: true })).toBeVisible();
  await expect(page.getByRole('heading', { name: '如何保证订单接口的幂等性？' })).toBeVisible();
  await expect(page.getByLabel('回答关键词')).toHaveText('幂等键 · 唯一索引 · 缓存');
  await expect(page.getByText('我会让数据库保证同一笔订单只创建一次，再用缓存减少重复查询。')).toBeVisible();
  await expect(page.getByText('我', { exact: true })).toBeVisible();
  await page.screenshot({ path: 'test-results/workspace-demo.png', fullPage: true });
  await page.getByRole('button', { name: '打开导航' }).click();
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
  const provider = page.getByLabel('转写服务', { exact: true });
  const appKey = page.getByLabel('阿里云 AppKey');
  const token = page.getByLabel('阿里云临时 Token');
  await expect(provider).toHaveValue('aliyun');
  await expect(page.getByLabel('转写模型')).toHaveCount(0);
  await expect(page.getByLabel('识别语言')).toHaveCount(0);
  await expect(appKey).toHaveAttribute('type', 'password');
  await expect(token).toHaveAttribute('type', 'password');
  await token.fill('draft-token');
  await page.getByRole('button', { name: '保存全部', exact: true }).click();
  await expect(page.getByRole('alert')).toContainText('首次配置请同时填写阿里云 AppKey');
  await appKey.fill('draft-appkey');
  await provider.selectOption('deepgram');
  const deepgramKey = page.getByLabel('Deepgram API 密钥');
  await expect(deepgramKey).toHaveValue('');
  await deepgramKey.fill('draft-for-deepgram');
  await expect(page.getByLabel('转写模型')).toHaveValue('nova-3');
  const language = page.getByLabel('识别语言');
  await expect(language).toHaveValue('zh-CN');
  await language.selectOption('multi');
  await expect(language).toHaveValue('multi');
  await provider.selectOption('aliyun');
  await expect(appKey).toHaveValue('');
  await expect(token).toHaveValue('');
  await expect(deepgramKey).toHaveCount(0);
  await address.fill('http://untrusted.example/v1');
  await page.getByRole('button', { name: '保存全部', exact: true }).click();
  await expect(page.getByText(/服务地址须使用 HTTPS/)).toBeVisible();
  await page.getByRole('button', { name: '个人背景', exact: true }).click();
  await page.getByRole('button', { name: '放弃修改' }).click();
  await expect(page.getByRole('heading', { name: '让回答与你有关' })).toBeVisible();
  await page.getByLabel(/简历内容/).fill('负责后端订单系统');
  await page.getByRole('button', { name: '保存全部', exact: true }).click();
  await expect(page.getByRole('alert')).toContainText('此功能需要桌面版');
  expect(await page.evaluate(() => Object.keys(localStorage))).toEqual([]);
});

test('阿里云可单独换发 Token，更换项目需重新填 Token，切换服务不复用凭据', async ({ page }) => {
  const initial = emptySnapshot();
  initial.settings.asrKeySet = true;
  await page.addInitScript(state => {
    const saved: SettingsInput[] = [];
    const desktop: Partial<DesktopAPI> = {
      snapshot: async () => state,
      onSnapshot: notify => {
        const start = () => notify({ ...state, captureMode: 'mic', revision: 1 });
        window.addEventListener('start-capture', start);
        return () => window.removeEventListener('start-capture', start);
      },
      onAnswerShortcut: () => () => {},
      saveSettings: async input => { saved.push(input); return state; },
    };
    Object.defineProperty(window, 'desktop', { value: desktop });
    Object.defineProperty(window, 'asrSaves', { value: saved });
  }, initial);
  const saves = () => page.evaluate(() => (window as unknown as { asrSaves: SettingsInput[] }).asrSaves);
  await page.goto('/');
  await page.getByRole('button', { name: /服务与设置/ }).click();
  const save = page.getByRole('button', { name: '保存语音转写配置', exact: true });
  const appKey = page.getByLabel('阿里云 AppKey');
  const token = page.getByLabel('阿里云临时 Token');
  await expect(appKey).toHaveValue('');
  await expect(token).toHaveValue('');
  await token.fill('new-token');
  await save.click();
  await expect(token).toHaveValue('');
  expect((await saves())[0]).toMatchObject({ asrProvider: 'aliyun', asrApiKey: 'new-token' });
  expect((await saves())[0].asrAppKey).toBeUndefined();
  await appKey.fill('new-project');
  await save.click();
  await expect(page.getByRole('alert')).toContainText('请同时填写临时 Token');
  expect(await saves()).toHaveLength(1);
  await token.fill('project-token');
  await save.click();
  await expect(appKey).toHaveValue('');
  await expect(token).toHaveValue('');
  expect((await saves())[1]).toMatchObject({ asrProvider: 'aliyun', asrAppKey: 'new-project', asrApiKey: 'project-token' });
  await page.getByLabel('转写服务', { exact: true }).selectOption('deepgram');
  await expect(page.getByText(/保存后将清除旧服务凭据/)).toBeVisible();
  await save.click();
  expect((await saves())[2]).toMatchObject({ asrProvider: 'deepgram', asrApiKey: '' });
  expect((await saves())[2].asrAppKey).toBeUndefined();
  await page.evaluate(() => window.dispatchEvent(new Event('start-capture')));
  await expect(page.getByLabel('转写服务', { exact: true })).toBeDisabled();
  await expect(page.getByText('请先暂停采集，再切换转写服务。')).toBeVisible();
});

test('375 px layout stays within the viewport across pages', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 812 });
  await page.goto('/');
  await page.getByRole('button', { name: '先看看演示' }).click();
  await page.screenshot({ path: 'test-results/mobile-demo.png', fullPage: true });
  await page.getByRole('button', { name: '打开导航' }).click();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375);
  await page.getByRole('button', { name: /服务与设置/ }).click();
  await expect(page.getByRole('heading', { name: '连接你的 AI 服务' })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375);
});
