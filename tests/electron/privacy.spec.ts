import { test, expect, _electron as electron, type ElectronApplication, type Page } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { InterviewSession } from '../../src/shared/types';

function provider() {
  const headers: (string | undefined)[] = [];
  const server = createServer((request, response) => {
    headers.push(request.headers.authorization);
    request.resume();
    response.writeHead(200, { 'Content-Type': 'text/event-stream' });
    if (request.url === '/api/anthropic/v1/messages') {
      response.write('event: content_block_delta\ndata: {"type":"content_block_delta","delta":{"type":"text_delta","text":"智谱模拟回答"}}\n\n');
      response.end('event: message_delta\ndata: {"type":"message_delta","delta":{"stop_reason":"end_turn"}}\n\nevent: message_stop\ndata: {"type":"message_stop"}\n\n');
      return;
    }
    response.end('data: {"choices":[{"delta":{"content":"模拟回答"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n');
  });
  return {
    headers,
    async listen() {
      server.listen(0, '127.0.0.1');
      await once(server, 'listening');
      const address = server.address();
      if (!address || typeof address === 'string') throw new Error('本地测试服务无法启动');
      return `http://127.0.0.1:${address.port}/v1`;
    },
    async close() {
      server.closeAllConnections();
      await new Promise<void>(resolve => server.close(() => resolve()));
    },
  };
}

async function shortcut(app: ElectronApplication, page: Page) {
  // 等待真实 preload 监听器收到快捷键，再读取主进程状态，避免只凭固定睡眠判断请求数。
  await page.evaluate(() => {
    delete document.documentElement.dataset.received;
    const unsubscribe = window.desktop!.onAnswerShortcut(() => {
      document.documentElement.dataset.received = 'yes';
      unsubscribe();
    });
  });
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.send('shortcut:answer'));
  await expect(page.locator('html')).toHaveAttribute('data-received', 'yes');
  return page.evaluate(() => window.desktop!.snapshot());
}

test('更换服务不会转发旧密钥，切换到演示或历史不会发送草稿与截图', async () => {
  test.skip(process.platform === 'linux' && !process.env.DISPLAY, 'Linux 桌面测试需要 DISPLAY 或 xvfb-run');
  const directory = await mkdtemp(path.join(tmpdir(), 'workbench-privacy-'));
  const a = provider(), b = provider();
  let application: ElectronApplication | undefined;
  try {
    const [urlA, urlB] = await Promise.all([a.listen(), b.listen()]);
    // 用带系统转写的旧记录，确保快捷键防护没有因为缺少可发送的内容而误过。
    const history: InterviewSession = {
      id: randomUUID(), title: '历史隐私测试', startedAt: 1, endedAt: 3, answers: [],
      transcripts: [{ id: randomUUID(), source: 'system', text: '为什么要避免误发？', at: 2 }],
    };
    await mkdir(path.join(directory, 'sessions'));
    await writeFile(path.join(directory, 'sessions', `${history.id}.json`), JSON.stringify(history));
    const env: Record<string, string> = Object.fromEntries(Object.entries(process.env).filter((pair): pair is [string, string] => typeof pair[1] === 'string'));
    env.INTERVIEW_TEST_USER_DATA = directory;
    delete env.ELECTRON_RUN_AS_NODE;
    delete env.ELECTRON_RENDERER_URL;
    const args = ['--password-store=basic', '--disable-gpu', path.resolve(process.env.INTERVIEW_PACKAGED_ASAR || '.')];
    if (process.env.INTERVIEW_TEST_NO_SANDBOX === '1') args.unshift('--no-sandbox');
    const app = application = await electron.launch({ args, env });
    const page = await app.firstWindow();
    await expect(page.getByText('桌面版', { exact: true })).toBeVisible();
    await page.evaluate(() => { window.confirm = () => true; });
    // 本验收只检查附件生命周期，截图使用测试像素，避免读到真实桌面。
    await app.evaluate(({ desktopCapturer, nativeImage, screen }) => {
      desktopCapturer.getSources = async () => [{
        id: 'screen:0:0', display_id: String(screen.getPrimaryDisplay().id), name: '模拟主屏幕',
        appIcon: nativeImage.createEmpty(),
        thumbnail: nativeImage.createFromBitmap(Buffer.alloc(16, 255), { width: 2, height: 2 }),
      }];
    });
    const menu = page.getByRole('button', { name: '打开导航' });
    const settings = page.getByRole('button', { name: /服务与设置/ });
    const workspace = page.getByRole('button', { name: '练习工作台', exact: true });
    const address = page.getByLabel('API 服务地址');
    const key = page.getByLabel('API 密钥', { exact: true });
    const question = page.getByLabel('输入面试问题');
    const screenshot = page.getByRole('button', { name: '截图提问', exact: true });
    const attachment = page.getByAltText('待发送的主屏幕截图');
    const snapshot = () => page.evaluate(() => window.desktop!.snapshot());
    async function save() {
      await page.getByRole('button', { name: '保存回答模型配置', exact: true }).click();
      await expect(page.getByRole('button', { name: '保存全部', exact: true })).toHaveCount(0);
    }
    async function draft() {
      await question.fill('仅属于当前会话的草稿');
      await screenshot.click();
      await expect(attachment).toBeVisible();
      await expect(screenshot).toBeEnabled();
    }
    async function checkReadOnlyThenStart() {
      const start = page.getByRole('button', { name: '新建会话提问', exact: true });
      await expect(start).toBeVisible();
      await expect(attachment).toHaveCount(0);
      await expect(question).toHaveCount(0);
      const before = await snapshot();
      expect(before.session?.endedAt).toBeTruthy();
      const after = await shortcut(app, page);
      expect(after.session).toEqual(before.session);
      expect(after.history).toEqual(before.history);
      await start.click();
      await expect(page.getByRole('button', { name: '结束并保存' })).toBeVisible();
      await expect(question).toHaveValue('');
      await expect(attachment).toHaveCount(0);
      expect((await snapshot()).session?.id).not.toBe(before.session?.id);
      expect(a.headers).toEqual(['Bearer test-a']);
      expect(b.headers).toEqual(['Bearer test-b']);
    }

    await settings.click();
    await address.fill(urlA);
    await key.fill('test-a');
    await save();
    await workspace.click();
    await question.fill('会话甲的测试问题');
    await page.getByRole('button', { name: /生成回答/ }).click();
    await expect.poll(async () => (await snapshot()).session?.answers[0]?.status).toBe('complete');
    expect(a.headers).toEqual(['Bearer test-a']);
    const currentId = (await snapshot()).session!.id;
    await menu.click();
    await page.locator('aside').getByRole('button', { name: /会话甲的测试问题/ }).click();
    await expect(screenshot).toBeEnabled();
    const active = (await snapshot()).session!;
    expect(active.id).toBe(currentId);
    expect(active.endedAt).toBeUndefined();

    await menu.click();
    await settings.click();
    await address.fill(urlB);
    await expect(page.getByText(/留空保存将清除旧密钥/)).toBeVisible();
    await expect(key).toHaveValue('');
    await save();
    expect((await snapshot()).settings.llmKeySet).toBe(false);
    await expect(page.evaluate(() => window.desktop!.probe('llm'))).rejects.toThrow(/密钥/);
    expect(b.headers).toEqual([]);
    await key.fill('test-b');
    await save();
    await page.evaluate(() => window.desktop!.probe('llm'));
    expect(b.headers).toEqual(['Bearer test-b']);

    await workspace.click();
    await draft();
    await menu.click();
    await page.getByRole('button', { name: '查看功能演示' }).click();
    await expect.poll(async () => (await snapshot()).session?.demo).toBe(true);
    await checkReadOnlyThenStart();
    await draft();
    await menu.click();
    await page.locator('aside').getByRole('button', { name: /历史隐私测试/ }).click();
    await expect.poll(async () => (await snapshot()).session?.id).toBe(history.id);
    await checkReadOnlyThenStart();

    // 在测试进程中将两个预设的请求限定到本地模拟服务，杜绝测试密钥外发。
    await app.evaluate((_, origin) => {
      const localFetch = globalThis.fetch;
      globalThis.fetch = async (input, init) => {
        const url = new URL(String(input));
        if (url.href === 'https://api.deepseek.com/chat/completions') {
          const body = JSON.parse(String(init?.body));
          if (body.model !== 'deepseek-flash' || body.thinking?.type !== 'disabled') throw new Error('DeepSeek 请求配置错误');
        } else if (url.origin !== 'https://open.bigmodel.cn') throw new Error('意外的模型地址');
        return localFetch(origin + url.pathname, init);
      };
    }, new URL(urlA).origin);
    await menu.click();
    await settings.click();
    await page.getByRole('button', { name: /glm-5\.2/ }).click();
    await expect(page.getByText(/留空保存将清除旧密钥/)).toBeVisible();
    await save();
    expect((await snapshot()).settings).toMatchObject({
      baseUrl: 'https://open.bigmodel.cn/api/anthropic', model: 'glm-5.2', llmKeySet: false,
    });
    await expect(page.evaluate(() => window.desktop!.probe('llm'))).rejects.toThrow(/密钥/);
    await key.fill('test-zhipu');
    await save();
    await workspace.click();
    await question.fill('智谱协议测试');
    await page.getByRole('button', { name: /生成回答/ }).click();
    await expect.poll(async () => (await snapshot()).session?.answers.at(-1)?.status).toBe('complete');
    await expect(page.getByText('智谱模拟回答', { exact: true })).toBeVisible();
    expect(a.headers).toEqual(['Bearer test-a', 'Bearer test-zhipu']);
    expect(b.headers).toEqual(['Bearer test-b']);

    await menu.click();
    await settings.click();
    await key.fill('unsaved-zhipu');
    const flash = page.getByRole('button', { name: 'DeepSeek V4.1 Flash' });
    await flash.click();
    await expect(flash).toHaveAttribute('aria-pressed', 'true');
    await expect(address).toHaveValue('https://api.deepseek.com');
    await expect(page.getByLabel('模型名称', { exact: true })).toHaveValue('deepseek-flash');
    await expect(key).toHaveValue('');
    await expect(page.getByRole('button', { name: '测试回答模型连接' })).toBeDisabled();
    await save();
    expect((await snapshot()).settings.llmKeySet).toBe(false);
    await expect(page.evaluate(() => window.desktop!.probe('llm'))).rejects.toThrow(/密钥/);
    await key.fill('test-deepseek');
    await save();
    await page.getByRole('button', { name: '测试回答模型连接' }).click();
    await expect(page.getByText('连接正常', { exact: true })).toBeVisible();
    await page.screenshot({ path: 'test-results/settings-deepseek.png' });
    await workspace.click();
    await question.fill('DeepSeek 协议测试');
    await page.getByRole('button', { name: /生成回答/ }).click();
    await expect.poll(async () => (await snapshot()).session?.answers.at(-1)?.text).toBe('模拟回答');
    expect(a.headers).toEqual(['Bearer test-a', 'Bearer test-zhipu', 'Bearer test-deepseek', 'Bearer test-deepseek']);
    expect(b.headers).toEqual(['Bearer test-b']);
  } finally {
    await application?.close().catch(() => {});
    await Promise.all([a.close(), b.close()]);
    await rm(directory, { recursive: true, force: true });
  }
});
