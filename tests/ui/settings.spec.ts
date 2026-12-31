import { expect, test, type Page } from '@playwright/test';
import { emptySnapshot, type DesktopAPI, type PendingQuestion, type SettingsInput } from '../../src/shared/types';

async function setup(page: Page, configured = true, queue: PendingQuestion[] = []) {
  const initial = emptySnapshot();
  initial.platform = 'win32';
  initial.settings = { ...initial.settings, resume: '原简历', jobDescription: '原岗位', asrKeySet: configured, llmKeySet: configured };
  if (queue.length) {
    initial.settings.autoAnswer = true;
    initial.session = { id: 'session', title: '待答', startedAt: Date.now(), transcripts: [], answers: [] };
    initial.queue = queue;
    initial.queuePaused = true;
  }
  // 模拟保存后发布的快照。测试连接只记录服务种类，不读取本机凭据，不发网络请求。
  await page.addInitScript(state => {
    const probes: string[] = [];
    const saves: SettingsInput[] = [];
    let notify = () => {};
    const desktop: Partial<DesktopAPI> = {
      snapshot: async () => structuredClone(state),
      onSnapshot: callback => {
        notify = () => { state.revision++; callback(structuredClone(state)); };
        return () => { notify = () => {}; };
      },
      onAnswerShortcut: () => () => {},
      importResume: async () => '导入的简历',
      saveSettings: async input => {
        saves.push(input);
        const { llmApiKey, asrApiKey, asrAppKey, ...settings } = input;
        state.settings = { ...settings,
          llmKeySet: llmApiKey === undefined ? state.settings.llmKeySet : !!llmApiKey,
          asrKeySet: asrApiKey === undefined ? state.settings.asrKeySet : !!asrApiKey,
        };
        notify();
        return structuredClone(state);
      },
      probe: async kind => {
        probes.push(kind);
        if (kind === 'llm' && state.settings.model === 'invalid-model') throw new Error('模型名称不正确');
        return kind === 'llm' ? 230 : 36;
      },
    };
    Object.defineProperty(window, 'desktop', { value: desktop });
    Object.defineProperty(window, 'settingsCalls', { value: { probes, saves } });
  }, initial);
  const calls = () => page.evaluate(() =>
    (window as unknown as { settingsCalls: { probes: string[]; saves: SettingsInput[] } }).settingsCalls);
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  const settings = () => page.getByRole('button', { name: /服务与设置/ }).click();
  await page.goto('/');
  return { calls, button, settings };
}

test('个人背景仅在内存暂存，保存另一页不带入草稿和未保存的服务密钥', async ({ page }) => {
  const { settings, button, calls } = await setup(page);
  await button('个人背景').click();
  await button('导入文件').click();
  const job = page.getByLabel('岗位描述与练习目标');
  await job.fill('新岗位');
  await expect(page.getByText(/草稿尚未保存/)).toBeVisible();
  await settings();
  await page.getByLabel('模型名称', { exact: true }).fill('new-model');
  await button('保存设置').click();
  await expect(button('已保存')).toBeVisible();
  expect((await calls()).saves[0]).toMatchObject({ resume: '原简历', jobDescription: '原岗位', model: 'new-model' });
  await page.getByLabel('API 密钥', { exact: true }).fill('unsaved-key');
  await page.getByRole('button', { name: /个人背景.*未保存/ }).click();
  await expect(page.getByLabel(/简历内容/)).toHaveValue('导入的简历');
  await expect(job).toHaveValue('新岗位');
  await button('保存设置').click();
  await expect(button('个人背景')).toBeVisible();
  const { saves } = await calls();
  expect(saves).toHaveLength(2);
  expect(saves[1]).toMatchObject({ resume: '导入的简历', jobDescription: '新岗位', model: 'new-model' });
  expect(saves[1].llmApiKey).toBeUndefined();
  expect(saves[1].asrApiKey).toBeUndefined();
  expect(await page.evaluate(() => JSON.stringify(localStorage))).not.toMatch(/导入的简历|新岗位|unsaved-key/);
});

test('独立测试连接只用已保存的设置，替换 Token 后清除相应的自检结果', async ({ page }) => {
  const { settings, button, calls } = await setup(page);
  await button('会前自检').click();
  await button('检测回答模型').click();
  await button('检测语音转写').click();
  await expect(page.getByRole('dialog')).toContainText('握手 36 ms');
  await button('关闭自检').click();
  await settings();
  const model = button('测试回答模型连接');
  const asr = button('测试语音转写连接');
  await expect(page.getByText(/真实请求，可能产生费用/)).toHaveCount(2);
  await page.getByLabel('阿里云临时 Token').fill('replacement');
  await expect(asr).toBeDisabled();
  await expect(page.getByText('请先保存更改，再测试连接。')).toBeVisible();
  await model.click();
  await expect(page.getByText('连接成功 · 首字 230 ms')).toBeVisible();
  await button('保存设置').click();
  await expect(asr).toBeEnabled();
  await asr.click();
  await expect(page.getByText('连接成功 · 握手 36 ms')).toBeVisible();
  await button('练习工作台').click();
  await button('会前自检').click();
  await expect(page.getByRole('dialog')).toContainText('首字 230 ms');
  await expect(page.getByRole('dialog')).not.toContainText('握手 36 ms');
  await button('关闭自检').click();
  await settings();
  await page.getByLabel('模型名称', { exact: true }).fill('invalid-model');
  await expect(model).toBeDisabled();
  await expect(asr).toBeEnabled();
  await button('保存设置').click();
  await model.click();
  await expect(page.getByText('模型名称不正确')).toBeVisible();
  expect((await calls()).probes).toEqual(['llm', 'asr', 'llm', 'asr', 'llm']);
});

test('自检定位模型密钥，保存按钮随表单滚动保持可见，字号立即生效', async ({ page }) => {
  const { calls, button } = await setup(page, false);
  await button('会前自检').click();
  await button('配置回答模型').click();
  await expect(page.getByLabel('API 密钥', { exact: true })).toBeFocused();
  await expect(button('测试回答模型连接')).toBeDisabled();
  await expect(button('测试语音转写连接')).toBeDisabled();
  const slider = page.getByRole('slider', { name: '工作台字号' });
  await slider.scrollIntoViewIfNeeded();
  await slider.press('ArrowRight');
  await expect(slider).toHaveValue('17');
  await expect(button('保存设置')).toBeInViewport();
  expect(await page.evaluate(() => localStorage.getItem('reading-size'))).toBe('17');
  expect(await calls()).toEqual({ probes: [], saves: [] });
  await page.getByLabel('提问', { exact: true }).selectOption('CommandOrControl+Shift+Space');
  await button('保存设置').click();
  await expect(page.getByText(/快捷键不能重复/)).toBeVisible();
  expect((await calls()).saves).toHaveLength(0);
});

test('保存设置只提示真正会清除的待答问题，取消保留草稿', async ({ page }) => {
  const { calls, button, settings } = await setup(page, true, [
    { id: 'auto', question: '自动题', at: 1 },
    { id: 'manual', question: '手动题', at: 2, manual: true },
  ]);
  const messages: string[] = [];
  page.on('dialog', async dialog => { messages.push(dialog.message()); await dialog.dismiss(); });
  await button('打开导航').click();
  await settings();
  await page.getByLabel('回答语言').selectOption('en');
  await button('保存设置').click();
  await expect(button('已保存')).toBeVisible();
  expect(messages).toEqual([]);
  const auto = page.getByLabel('检测到问题时自动生成回答');
  await auto.uncheck();
  await button('保存设置').click();
  expect(messages[0]).toContain('清除 1 个自动待答问题');
  await expect(auto).not.toBeChecked();
  await page.getByLabel('保存时移除现有模型密钥').check();
  await button('保存设置').click();
  expect(messages[1]).toContain('清除 2 个待答问题');
  await page.getByLabel('API 服务地址').fill('https://new.example/v1');
  await button('保存设置').click();
  expect(messages[2]).toContain('更换模型服务地址将清除 2 个待答问题');
  expect((await calls()).saves).toHaveLength(1);
});
