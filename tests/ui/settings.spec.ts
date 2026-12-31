import { expect, test, type Page } from '@playwright/test';
import { emptySnapshot, type DesktopAPI, type PendingQuestion, type SettingsInput, type Preferences } from '../../src/shared/types';

async function setup(page: Page, configured = true, queue: PendingQuestion[] = []) {
  const initial = emptySnapshot();
  initial.platform = 'win32';
  initial.secretStorage = 'encrypted';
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
    const patches: Preferences[] = [];
    let notify = () => {};
    const desktop: Partial<DesktopAPI> = {
      snapshot: async () => structuredClone(state),
      onSnapshot: callback => {
        notify = () => { state.revision++; callback(structuredClone(state)); };
        return () => { notify = () => {}; };
      },
      onAnswerShortcut: () => () => {},
      importResume: async () => '导入的简历',
      savePreferences: async patch => {
        patches.push(patch);
        state.settings = { ...state.settings, ...patch };
        notify();
      },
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
    Object.defineProperty(window, 'settingsCalls', { value: { probes, saves, patches } });
  }, initial);
  const calls = () => page.evaluate(() =>
    (window as unknown as { settingsCalls: { probes: string[]; saves: SettingsInput[]; patches: Preferences[] } }).settingsCalls);
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  const settings = () => page.getByRole('button', { name: /服务与设置/ }).click();
  await page.goto('/');
  return { calls, button, settings };
}

test('个人背景离开前可取消或保存，放弃密钥草稿不会影响背景', async ({ page }) => {
  const { settings, button, calls } = await setup(page);
  await button('个人背景').click();
  await button('导入文件').click();
  const job = page.getByLabel('岗位描述与练习目标');
  await job.fill('新岗位');
  await settings();
  const dialog = page.getByRole('dialog');
  await expect(dialog).toContainText('个人简历');
  await expect(dialog).toContainText('岗位描述与练习目标');
  await expect(dialog).not.toContainText('新岗位');
  await button('取消').click();
  await expect(page.getByLabel(/简历内容/)).toHaveValue('导入的简历');
  await expect(job).toHaveValue('新岗位');
  expect((await calls()).saves).toHaveLength(0);
  await settings();
  await button('保存并继续').click();
  await page.getByLabel('API 密钥', { exact: true }).fill('unsaved-key');
  await button('个人背景').click();
  await expect(dialog).not.toContainText('unsaved-key');
  await button('放弃修改').click();
  await expect(job).toHaveValue('新岗位');
  await job.fill('最终岗位');
  await button('保存全部').click();
  await expect(button('保存全部')).toHaveCount(0);
  await settings();
  await expect(page.getByLabel('API 密钥', { exact: true })).toHaveValue('');
  const { saves } = await calls();
  expect(saves).toHaveLength(2);
  expect(saves[0]).toMatchObject({ resume: '导入的简历', jobDescription: '新岗位' });
  expect(saves[1]).toMatchObject({ resume: '导入的简历', jobDescription: '最终岗位' });
  expect(saves[1].llmApiKey).toBeUndefined();
  expect(saves[1].asrApiKey).toBeUndefined();
  expect(await page.evaluate(() => JSON.stringify(localStorage))).not.toMatch(/导入的简历|新岗位|unsaved-key/);
});

test('普通偏好单独自动保存，模型和转写草稿各自提交，撤销只影响剩余草稿', async ({ page }) => {
  const { settings, button, calls } = await setup(page, false);
  await settings();
  const key = page.getByLabel('API 密钥', { exact: true });
  const token = page.getByLabel('阿里云临时 Token');
  await expect(button('保存全部')).toHaveCount(0);
  await key.fill('fake-model-key');
  await button('显示本次输入').click();
  await expect(key).toHaveAttribute('type', 'text');
  await button('隐藏本次输入').click();
  await token.fill('partial-token');
  await expect(page.getByText('待保存', { exact: true })).toHaveCount(2);
  await expect(token).toBeInViewport({ ratio: 1 });
  await page.screenshot({ path: 'test-results/settings-pending.png' });
  await page.getByLabel('回答语言').selectOption('en');
  await page.getByLabel('检测到问题时自动生成回答').check();
  await page.getByLabel('提问', { exact: true }).selectOption('CommandOrControl+Alt+K');
  await expect(page.getByText('快捷键已自动保存', { exact: true })).toBeVisible();
  const before = await calls();
  expect(before.patches).toEqual([{ answerLanguage: 'en' }, { autoAnswer: true },
    { shortcuts: expect.objectContaining({ answer: 'CommandOrControl+Alt+K' }) }]);
  expect(before.saves).toHaveLength(0);
  await expect(button('保存全部')).toBeInViewport();
  await button('保存回答模型配置').click();
  await expect(key).toHaveValue('');
  await expect(token).toHaveValue('partial-token');
  await expect(page.getByText('待保存', { exact: true })).toHaveCount(1);
  expect((await calls()).saves[0]).toMatchObject({
    llmApiKey: 'fake-model-key', autoAnswer: true, answerLanguage: 'en', resume: '原简历', jobDescription: '原岗位',
  });
  expect((await calls()).saves[0].asrApiKey).toBeUndefined();
  await page.getByLabel('API 服务地址').fill('http://invalid.example');
  await page.getByLabel('阿里云 AppKey').fill('new-app');
  await button('保存语音转写配置').click();
  await expect(token).toHaveValue('');
  await expect(page.getByLabel('API 服务地址')).toHaveValue('http://invalid.example');
  expect((await calls()).saves[1]).toMatchObject({
    asrAppKey: 'new-app', asrApiKey: 'partial-token', baseUrl: 'https://open.bigmodel.cn/api/anthropic',
  });
  await button('撤销修改').click();
  await expect(button('保存全部')).toHaveCount(0);
  await expect(page.getByLabel('API 服务地址')).toHaveValue('https://open.bigmodel.cn/api/anthropic');
  await expect(page.getByLabel('回答语言')).toHaveValue('en');
  await expect(page.getByLabel('提问', { exact: true })).toHaveValue('CommandOrControl+Alt+K');
  expect((await calls()).saves).toHaveLength(2);
});

test('离开前校验失败或写入失败都留在原页，取消新建练习保留输入', async ({ page }) => {
  const { settings, button, calls } = await setup(page, false);
  await settings();
  const token = page.getByLabel('阿里云临时 Token');
  await token.fill('fake-token');
  await page.getByRole('button', { name: /新建练习/ }).click();
  await page.keyboard.press('Escape');
  await expect(token).toHaveValue('fake-token');
  await button('练习工作台').click();
  await button('保存并继续').click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(page.getByLabel('阿里云 AppKey')).toBeFocused();
  expect((await calls()).saves).toHaveLength(0);
  await page.getByLabel('阿里云 AppKey').fill('fake-app');
  await page.evaluate(() => { window.desktop!.saveSettings = async () => { throw new Error('写入失败'); }; });
  await button('练习工作台').click();
  await button('保存并继续').click();
  await expect(page.getByRole('alert')).toContainText('写入失败');
  await expect(token).toHaveValue('fake-token');
  await expect(button('保存全部')).toBeEnabled();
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
  await button('保存语音转写配置').click();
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
  await button('保存回答模型配置').click();
  await model.click();
  await expect(page.getByText('连接失败', { exact: true })).toBeVisible();
  await expect(page.getByText('模型名称不正确')).toBeVisible();
  expect((await calls()).probes).toEqual(['llm', 'asr', 'llm', 'asr', 'llm']);
});

test('自检定位模型密钥，字号立即生效，重复快捷键不会提交', async ({ page }) => {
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
  await expect(button('保存全部')).toHaveCount(0);
  await expect(page.getByText('字号已自动保存', { exact: true })).toBeVisible();
  expect(await page.evaluate(() => localStorage.getItem('reading-size'))).toBe('17');
  expect(await calls()).toEqual({ probes: [], saves: [], patches: [] });
  await page.getByLabel('提问', { exact: true }).selectOption('CommandOrControl+Shift+Space');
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
  await expect(page.getByText('回答语言已自动保存', { exact: true })).toBeVisible();
  expect(messages).toEqual([]);
  const auto = page.getByLabel('检测到问题时自动生成回答');
  await auto.click();
  expect(messages[0]).toContain('清除 1 个自动待答问题');
  await expect(auto).toBeChecked();
  await page.getByLabel('保存时移除现有模型密钥').check();
  await button('保存全部').click();
  expect(messages[1]).toContain('清除 2 个待答问题');
  await page.getByLabel('API 服务地址').fill('https://new.example/v1');
  await button('保存全部').click();
  expect(messages[2]).toContain('更换模型服务地址将清除 2 个待答问题');
  expect((await calls()).saves).toHaveLength(0);
  expect((await calls()).patches).toEqual([{ answerLanguage: 'en' }]);
});

test('离开时等自动保存完成，再按决定一次提交两个服务，保留新识别语言', async ({ page }) => {
  const { settings, button, calls } = await setup(page, false);
  await settings();
  await page.getByLabel('API 密钥', { exact: true }).fill('model-draft');
  await page.getByLabel('转写服务', { exact: true }).selectOption('deepgram');
  await page.getByLabel('Deepgram API 密钥').fill('asr-draft');
  await page.evaluate(() => {
    const commit = window.desktop!.savePreferences;
    window.desktop!.savePreferences = async patch => {
      await new Promise<void>(resolve => window.addEventListener('release-write', () => resolve(), { once: true }));
      await commit(patch);
    };
  });
  await page.getByLabel('识别语言').selectOption('multi');
  await expect(button('保存全部')).toBeDisabled();
  await button('练习工作台').click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await page.evaluate(() => window.dispatchEvent(new Event('release-write')));
  const dialog = page.getByRole('dialog');
  await expect(dialog).toContainText('语音转写凭据');
  await expect(dialog).toContainText('回答模型 API 密钥');
  await expect(dialog).not.toContainText('draft');
  expect((await calls()).patches).toEqual([{ asrLanguage: 'multi' }]);
  expect((await calls()).saves).toHaveLength(0);
  await button('保存并继续').click();
  await expect(page.getByLabel('输入面试问题')).toBeVisible();
  expect((await calls()).saves).toEqual([expect.objectContaining({
    llmApiKey: 'model-draft', asrApiKey: 'asr-draft', asrLanguage: 'multi', asrProvider: 'deepgram',
  })]);
});

test('偏好写入失败恢复原值，保留手动保存项，窄屏可见底栏及弹窗操作', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 812 });
  const { settings, button, calls } = await setup(page, false);
  await settings();
  await page.evaluate(() => { window.desktop!.savePreferences = async () => { throw new Error('偏好保存失败'); }; });
  const key = page.getByLabel('API 密钥', { exact: true });
  await key.fill('pending');
  await page.getByLabel('回答语言').selectOption('en');
  await expect(page.getByRole('alert')).toContainText('偏好保存失败');
  await expect(page.getByLabel('回答语言')).toHaveValue('zh');
  await expect(key).toHaveValue('pending');
  await expect(button('保存全部')).toBeInViewport();
  await button('练习工作台').click();
  await expect(button('保存并继续')).toBeInViewport({ ratio: 1 });
  await expect(button('放弃修改')).toBeInViewport({ ratio: 1 });
  await button('取消').click();
  await expect(key).toHaveValue('pending');
  expect((await calls()).saves).toHaveLength(0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375);
});

test('面试方案草稿可撤销，校验与写入失败保留输入，窄屏下编辑器不溢出', async ({ page }) => {
  const { button, calls } = await setup(page);
  await button('管理方案').click();
  await page.screenshot({ path: 'test-results/profile-overview.png' });
  await button('复制方案').click();
  const name = page.getByLabel('方案名称', { exact: true });
  await expect(name).toBeFocused();
  await expect(page.getByLabel('简历内容')).toHaveValue('原简历');
  await name.fill('  ');
  await button('保存全部').click();
  await expect(page.getByRole('alert')).toContainText('请填写方案名称');
  await button('撤销修改').click();
  await expect(name).toHaveValue('默认方案');
  await page.setViewportSize({ width: 375, height: 812 });
  await button('新建方案').click();
  await expect(page.getByLabel('简历内容')).toHaveValue('');
  await name.fill('机器人软件工程师');
  await page.getByLabel('回答侧重点').selectOption('engineering');
  await page.getByLabel('自定义提示词').fill('仅保留在编辑器的偏好');
  await expect(button('保存全部')).toBeInViewport({ ratio: 1 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375);
  await page.screenshot({ path: 'test-results/profile-mobile.png', fullPage: true });
  await page.evaluate(() => { window.desktop!.changeProfile = async () => { throw new Error('方案写入失败'); }; });
  await button('练习工作台').click();
  await expect(page.getByRole('dialog')).toContainText('自定义提示词');
  await expect(page.getByRole('dialog')).not.toContainText('仅保留在编辑器的偏好');
  await button('保存并继续').click();
  await expect(page.getByRole('alert')).toContainText('方案写入失败');
  await expect(page.getByLabel('自定义提示词')).toHaveValue('仅保留在编辑器的偏好');
  await expect(button('保存全部')).toBeEnabled();
  await button('撤销修改').click();
  await expect(page.getByLabel('简历内容')).toHaveValue('原简历');
  expect(await calls()).toEqual({ saves: [], patches: [], probes: [] });
  expect(await page.evaluate(() => JSON.stringify(localStorage))).not.toContain('仅保留在编辑器');
});
