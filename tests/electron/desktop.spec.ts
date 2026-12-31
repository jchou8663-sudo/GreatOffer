import { test, expect, _electron as electron } from '@playwright/test';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { createServer, type ServerResponse } from 'node:http';
import { once } from 'node:events';
import { pdfFixture } from '../pdf-fixture';
import { OVERLAY_SHORTCUTS } from '../../src/shared/types';

test('desktop IPC, streaming answer, overlay, capture, export and restart', async () => {
  test.skip(process.platform === 'linux' && !process.env.DISPLAY, 'Linux 桌面测试需要 DISPLAY 或 xvfb-run');
  const directory = await mkdtemp(path.join(os.tmpdir(), 'interview-desktop-'));
  const requests: any[] = [];
  const keywords = '业务唯一键 · 去重 · 唯一约束';
  const opening = '我会先定义业务唯一键。';
  const closing = '数据库唯一约束是最终防线。';
  const frame = (content: string) => `data: ${JSON.stringify({ choices: [{ delta: { content } }] })}\n\n`;
  const done = 'data: [DONE]\n\n';
  let first: ServerResponse | undefined;
  const server = createServer(async (req, res) => {
    let text = ''; for await (const chunk of req) text += chunk;
    requests.push(JSON.parse(text));
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    // 两个窗口都确认上一个阶段后，测试才发送下一段。第二题保留无关键词的响应。
    if (requests.length === 1) {
      first = res;
      res.write(frame(keywords));
    } else res.end(frame(closing) + done);
  });
  server.listen(0, '127.0.0.1'); await once(server, 'listening');
  const port = (server.address() as { port: number }).port;
  const env: Record<string, string> = Object.fromEntries(Object.entries(process.env).filter((entry): entry is [string, string] => typeof entry[1] === 'string'));
  env.INTERVIEW_TEST_USER_DATA = directory;
  delete env.ELECTRON_RUN_AS_NODE;
  const args = [path.resolve(process.env.INTERVIEW_PACKAGED_ASAR || '.')];
  if (process.env.INTERVIEW_TEST_NO_SANDBOX === '1') args.unshift('--no-sandbox');
  // Test-only: avoid prompting the host's keyring. Production uses its normal OS vault.
  args.unshift('--password-store=basic', '--disable-gpu', '--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream');
  let app = await electron.launch({ args, env });
  try {
    let page = await app.firstWindow();
    const rendererErrors: string[] = []; page.on('pageerror', error => rendererErrors.push(error.message));
    await expect(page.getByText('桌面版', { exact: true })).toBeVisible();
    expect(await page.evaluate(() => typeof (window as any).require)).toBe('undefined');
    expect(await page.evaluate(() => typeof (window as any).process)).toBe('undefined');
    const audio = await page.evaluate(async () => {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const context = new AudioContext({ sampleRate: 16000 });
      try {
        await context.audioWorklet.addModule(new URL('./audio-worklet.js', location.href).href);
        const source = context.createMediaStreamSource(stream);
        const node = new AudioWorkletNode(context, 'pcm-capture');
        const result = new Promise<{ byteLength: number; sampleRate: number }>((resolve, reject) => {
          const timer = setTimeout(() => reject(new Error('No worklet PCM frame')), 5000);
          node.port.onmessage = event => {
            if (event.data.data) { clearTimeout(timer); resolve({ byteLength: event.data.data.byteLength, sampleRate: context.sampleRate }); }
          };
        });
        source.connect(node); node.connect(context.destination); await context.resume();
        return await result;
      } finally { stream.getTracks().forEach(track => track.stop()); await context.close(); }
    });
    expect(audio).toEqual({ byteLength: 3200, sampleRate: 16000 });
    await page.getByRole('button', { name: /服务与设置/ }).click();
    await page.getByLabel('API 服务地址').fill(`http://127.0.0.1:${port}/v1`);
    await page.getByLabel('模型名称', { exact: true }).fill('local-test-model');
    await page.getByLabel('API 密钥', { exact: true }).fill('test-only-no-external-service');
    await page.getByLabel('显示或隐藏悬浮窗').selectOption('CommandOrControl+Alt+J');
    await page.getByRole('button', { name: '保存回答模型配置', exact: true }).click();
    await expect(page.getByRole('button', { name: '保存全部', exact: true })).toHaveCount(0);
    const toggleKeys = () => app.evaluate(({ globalShortcut }) =>
      ['CommandOrControl+Shift+Space', 'CommandOrControl+Alt+J'].map(key => globalShortcut.isRegistered(key)));
    expect(await toggleKeys()).toEqual([false, true]);
    await page.getByRole('button', { name: '个人背景', exact: true }).click();
    const pdfFile = path.join(directory, 'resume.pdf'); await writeFile(pdfFile, pdfFixture());
    await app.evaluate(({ dialog }, file) => { dialog.showOpenDialog = (async () => ({ canceled: false, filePaths: [file] })) as any; }, pdfFile);
    await page.getByRole('button', { name: '导入文件', exact: true }).click();
    await expect(page.getByLabel(/简历内容/)).toHaveValue(/Resume order service/);
    const resumeFile = path.join(directory, 'resume.txt'); await writeFile(resumeFile, '我负责订单服务与幂等设计');
    await app.evaluate(({ dialog }, file) => { dialog.showOpenDialog = (async () => ({ canceled: false, filePaths: [file] })) as any; }, resumeFile);
    await page.getByRole('button', { name: '导入文件', exact: true }).click();
    await expect(page.getByLabel(/简历内容/)).toHaveValue('我负责订单服务与幂等设计');
    await page.getByRole('button', { name: '保存全部', exact: true }).click();
    await expect(page.getByRole('button', { name: '保存全部', exact: true })).toHaveCount(0);
    await page.getByRole('button', { name: '练习工作台', exact: true }).click();
    await page.getByLabel('输入面试问题').fill('如何实现幂等性？');
    await page.getByRole('button', { name: /生成回答/ }).click();
    await page.getByRole('button', { name: '悬浮窗', exact: true }).click();
    await expect.poll(() => app.windows().length).toBe(2);
    const overlay = app.windows().find(window => window !== page)!;
    for (const view of [page, overlay]) {
      await expect(view.getByLabel('回答关键词')).toHaveText(keywords);
      await expect(view.getByLabel('回答关键词')).toBeVisible();
      await expect(view.getByText(opening)).toHaveCount(0);
    }
    await page.screenshot({ path: 'test-results/desktop-keywords.png' });
    first!.write(frame('\n\n' + opening));
    for (const view of [page, overlay]) {
      await expect(view.getByText(opening, { exact: true })).toBeVisible();
      await expect(view.getByLabel('回答关键词')).toHaveText(keywords);
    }
    first!.end(frame('\n\n' + closing) + done);
    await expect(page.getByRole('button', { name: /生成回答/ })).toBeVisible();
    for (const view of [page, overlay]) {
      await expect(view.getByText(closing, { exact: true })).toBeVisible();
      await expect(view.getByText(keywords)).toHaveCount(1);
    }
    expect(requests).toHaveLength(1);
    expect(requests[0].messages[1].content).toContain('我负责订单服务');
    const registered = () => app.evaluate(({ globalShortcut }, keys) =>
      keys.filter(key => globalShortcut.isRegistered(key)), Object.values(OVERLAY_SHORTCUTS));
    expect(await registered()).toEqual([]);
    await overlay.screenshot({ path: 'test-results/desktop-overlay.png' });
    await overlay.getByRole('button', { name: '隐藏悬浮窗' }).click();
    await page.getByRole('button', { name: '截图提问', exact: true }).click();
    await expect(page.getByAltText('待发送的主屏幕截图')).toBeVisible();
    await page.getByLabel('输入面试问题').fill('分析截图');
    await page.getByRole('button', { name: '发送截图并回答' }).click();
    await expect.poll(() => requests.length).toBe(2);
    await expect.poll(() => page.evaluate(async () => (await window.desktop!.snapshot()).session?.answers.at(-1)?.status)).toBe('complete');
    await expect(page.getByText(closing, { exact: true })).toBeVisible();
    await expect(page.getByLabel('回答关键词')).toHaveCount(0);
    expect(requests[1].messages.at(-1).content[1].image_url.url).toMatch(/^data:image\/jpeg;base64,/);
    expect(await registered()).toEqual([]);
    await page.getByRole('button', { name: '悬浮窗', exact: true }).click();
    await expect.poll(registered).toEqual(Object.values(OVERLAY_SHORTCUTS));
    const sendCommand = (command: keyof typeof OVERLAY_SHORTCUTS) => app.evaluate(({ BrowserWindow }, command) => {
      const win = BrowserWindow.getAllWindows().find(w => w.webContents.getURL().endsWith('#/overlay'))!;
      win.webContents.send('shortcut:overlay', command);
    }, command);
    await sendCommand('previous');
    await expect(overlay.getByLabel('回答关键词')).toHaveText(keywords);
    await expect(page.getByRole('heading', { name: '分析截图' })).toBeVisible();
    await sendCommand('latest');
    await expect(overlay.getByRole('heading', { name: '分析截图' })).toBeVisible();
    await overlay.getByRole('button', { name: '隐藏悬浮窗' }).click();
    await expect.poll(registered).toEqual([]);
    expect(requests).toHaveLength(2);
    const exportFile = path.join(directory, 'export.md');
    await app.evaluate(({ dialog }, file) => { dialog.showSaveDialog = (async () => ({ canceled: false, filePath: file })) as any; }, exportFile);
    await page.getByRole('button', { name: '打开导航' }).click();
    await page.getByRole('button', { name: '导出当前会话' }).click();
    await expect(page.getByRole('button', { name: '打开导航' })).toBeVisible();
    await expect(page.getByText('会话已导出', { exact: true })).toBeVisible();
    const exported = await readFile(exportFile, 'utf8');
    expect(exported).toContain([keywords, opening, closing].join('\n\n'));
    expect(exported).not.toContain('base64');
    await page.screenshot({ path: 'test-results/desktop-workspace.png' });
    await page.getByRole('button', { name: '结束并保存', exact: true }).click();
    await expect(page.getByText('已结束', { exact: true })).toBeVisible();
    expect(rendererErrors).toEqual([]);
    await app.close();
    const disk = await readFile(path.join(directory, 'settings.json'), 'utf8'); expect(disk).not.toContain('test-only-no-external-service');
    app = await electron.launch({ args, env }); page = await app.firstWindow();
    expect(await toggleKeys()).toEqual([false, true]);
    await page.getByRole('button', { name: '会话记录', exact: true }).click();
    await expect(page.getByRole('heading', { name: '如何实现幂等性？', exact: true })).toBeVisible();
    await page.getByRole('heading', { name: '如何实现幂等性？', exact: true }).click();
    await page.getByRole('button', { name: '题目目录' }).click();
    await page.getByRole('dialog').getByRole('button', { name: /如何实现幂等性/ }).click();
    await expect(page.getByLabel('回答关键词')).toHaveText(keywords);
    await expect(page.getByText(opening, { exact: true })).toBeVisible();
    await page.getByRole('button', { name: '打开导航' }).click();
    await page.getByRole('button', { name: '会话记录', exact: true }).click();
    await page.getByRole('button', { name: /删除会话 如何实现幂等性/ }).click();
    await page.getByRole('button', { name: '确认删除', exact: true }).click();
    await expect(page.getByRole('heading', { name: '还没有会话记录' })).toBeVisible();
  } finally {
    await app.close().catch(() => {});
    await new Promise<void>(resolve => { server.closeAllConnections(); server.close(() => resolve()); });
    await rm(directory, { recursive: true, force: true });
  }
});

test('设置未保存时关闭窗口和退出应用会先确认，取消可继续编辑，保存后再退出', async () => {
  test.skip(process.platform === 'linux' && !process.env.DISPLAY, '需要 DISPLAY 或 xvfb-run');
  const directory = await mkdtemp(path.join(os.tmpdir(), 'interview-settings-'));
  const args = ['--password-store=basic', '--disable-gpu', path.resolve(process.env.INTERVIEW_PACKAGED_ASAR || '.')];
  if (process.env.INTERVIEW_TEST_NO_SANDBOX === '1') args.unshift('--no-sandbox');
  const env: Record<string, string> = Object.fromEntries(Object.entries(process.env).filter((entry): entry is [string, string] => typeof entry[1] === 'string'));
  env.INTERVIEW_TEST_USER_DATA = directory;
  delete env.ELECTRON_RUN_AS_NODE;
  const instance = await electron.launch({ args, env });
  try {
    const page = await instance.firstWindow();
    const button = (name: string) => page.getByRole('button', { name, exact: true });
    await page.getByRole('button', { name: /服务与设置/ }).click();
    const model = page.getByLabel('模型名称', { exact: true });
    const secret = page.getByLabel('API 密钥', { exact: true });
    await model.fill('unsaved-model');
    await secret.fill('test-only-draft');
    await page.getByLabel('回答语言').selectOption('en');
    await expect(page.getByText('回答语言已自动保存', { exact: true })).toBeVisible();
    const readSettings = () => readFile(path.join(directory, 'settings.json'), 'utf8');
    const before = await readSettings();
    expect(before).not.toMatch(/unsaved-model|test-only-draft/);
    expect(JSON.parse(before).settings.answerLanguage).toBe('en');
    expect((await page.evaluate(() => window.desktop!.snapshot())).settings.llmKeySet).toBe(false);
    await instance.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].close());
    const prompt = page.getByRole('dialog');
    await expect(prompt).toContainText('回答模型 API 密钥');
    await expect(prompt).not.toContainText('test-only-draft');
    await page.screenshot({ path: 'test-results/settings-close.png' });
    await button('取消').click();
    await expect(secret).toHaveValue('test-only-draft');
    await instance.evaluate(({ app }) => app.quit());
    await expect(prompt).toBeVisible();
    await button('取消').click();
    await expect(model).toHaveValue('unsaved-model');
    await model.fill('saved-on-quit');
    await instance.evaluate(({ app }) => app.quit());
    await expect(prompt).toBeVisible();
    const closed = instance.waitForEvent('close');
    await button('保存并继续').click();
    await closed;
    const after = await readSettings();
    expect(JSON.parse(after).settings).toMatchObject({ model: 'saved-on-quit', answerLanguage: 'en' });
    expect(after).not.toContain('test-only-draft');
  } finally {
    if (instance.windows().length) {
      await instance.evaluate(({ app }) => app.exit(0)).catch(() => {});
      await instance.close().catch(() => {});
    }
    await rm(directory, { recursive: true, force: true });
  }
});
