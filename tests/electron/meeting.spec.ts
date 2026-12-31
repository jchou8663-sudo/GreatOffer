import { _electron as electron, expect, test, type ElectronApplication } from '@playwright/test';
import { cp, mkdir, readFile, writeFile } from 'node:fs/promises';
import { createServer, type ServerResponse } from 'node:http';
import { once } from 'node:events';
import { WebSocketServer, type WebSocket } from 'ws';

test('阿里云会前自检、模拟麦克风、排队、暂停恢复、截断、选段和重新生成', async ({}, info) => {
  test.skip(process.platform === 'linux' && !process.env.DISPLAY, 'Linux 桌面验证需要虚拟显示');
  const questions: string[] = [];
  let first: ServerResponse | undefined;
  let application: ElectronApplication | undefined;
  let probeContent = '';
  function reply(res: ServerResponse, end = 'stop') {
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    res.end('data: ' + JSON.stringify({ choices: [{ delta: { content: '模拟回答' }, finish_reason: end }] }) + '\n\ndata: [DONE]\n\n');
  }
  const server = createServer(async (req, res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    const question = JSON.parse(body).messages.at(-1).content;
    if (question.includes('连接测试')) { probeContent = body; reply(res); return; }
    questions.push(question);
    if (questions.length === 1) first = res;
    else reply(res, questions.length === 4 ? 'length' : 'stop');
  });
  const ws = new WebSocketServer({ server });
  type Task = { socket: WebSocket; id: string; index: number; frames: number; pending?: string; stopped: boolean };
  const clients: Task[] = [];
  const protocolErrors: string[] = [];
  const messageIds = new Set<string>();
  let frames = 0;
  function emit(task: Task, name: string, payload?: object) {
    task.socket.send(JSON.stringify({
      header: { namespace: 'SpeechTranscriber', name, task_id: task.id, status: 20000000 }, payload,
    }));
  }
  function sentence(task: Task, text: string, final: boolean) {
    emit(task, final ? 'SentenceEnd' : 'TranscriptionResultChanged', {
      index: task.index, result: text, time: 100, words: [{ text, startTime: 0, endTime: 50 }],
    });
    if (final) task.index++;
  }
  // 未确认时只发送中间结果，收到该任务的停止指令后才给出修订过的最终句。
  function send(text: string, confirmed?: string) {
    const task = clients.at(-1)!;
    task.pending = confirmed;
    sentence(task, text, confirmed === undefined);
  }
  ws.on('connection', (client, req) => {
    const url = new URL(req.url!, 'http://127.0.0.1');
    if (url.pathname !== '/ws/v1' || url.searchParams.get('token') !== 'fake-asr') protocolErrors.push('转写地址或 Token 错误');
    const task: Task = { socket: client, id: '', index: 1, frames: 0, stopped: false };
    clients.push(task);
    client.on('message', (data, binary) => {
      if (binary) {
        if (!task.id || task.stopped) protocolErrors.push('在任务有效期外发送音频');
        if (data instanceof Buffer && data.length === 3200) { task.frames++; frames++; }
        return;
      }
      const { header, payload } = JSON.parse(data.toString());
      if (header?.namespace !== 'SpeechTranscriber' || header.appkey !== 'fake-app') {
        protocolErrors.push('转写指令或 AppKey 错误'); client.close(); return;
      }
      if (!/^[0-9a-f]{32}$/i.test(header.message_id) || messageIds.has(header.message_id)) protocolErrors.push('消息 ID 非法或重复');
      messageIds.add(header.message_id);
      if (header.name === 'StartTranscription') {
        if (!/^[0-9a-f]{32}$/i.test(header.task_id) || clients.some(t => t.id === header.task_id)) protocolErrors.push('任务 ID 非法或重复');
        if (payload?.sample_rate !== 16000 || payload.format !== 'pcm' || !payload.enable_intermediate_result || !payload.enable_words) {
          protocolErrors.push('音频或转写参数错误');
        }
        task.id = header.task_id;
        emit(task, 'TranscriptionStarted');
      } else if (header.name === 'StopTranscription') {
        if (!task.id || task.id !== header.task_id || task.stopped) protocolErrors.push('停止任务 ID 错误或重复停止');
        task.stopped = true;
        if (task.pending) sentence(task, task.pending, true);
        emit(task, 'TranscriptionCompleted');
      } else protocolErrors.push('未知转写指令');
    });
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  try {
    const address = '127.0.0.1:' + (server.address() as { port: number }).port;
    // 只改测试用副本的转写地址；正式应用没有环境变量能把转写密钥转发到测试端口。
    const root = info.outputPath('fixture');
    await mkdir(root, { recursive: true });
    for (const file of ['dist', 'dist-electron', 'package.json']) await cp(file, root + '/' + file, { recursive: true });
    const main = root + '/dist-electron/main.cjs';
    const source = await readFile(main, 'utf8');
    const target = 'wss://nls-gateway-cn-shanghai.aliyuncs.com/ws/v1';
    expect(source).toContain(target);
    await writeFile(main, source.replaceAll(target, 'ws://' + address + '/ws/v1')
      .replaceAll('wss://api.deepgram.com/v1/listen', 'ws://' + address + '/unexpected-provider'));
    const args = ['--password-store=basic', '--disable-gpu', '--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', root];
    if (process.env.INTERVIEW_TEST_NO_SANDBOX === '1') args.unshift('--no-sandbox');
    const env = { ...process.env, INTERVIEW_TEST_USER_DATA: info.outputPath('profile') } as Record<string, string>;
    delete env.ELECTRON_RUN_AS_NODE;
    delete env.ELECTRON_RENDERER_URL;
    const app = application = await electron.launch({ args, env });
    const page = await app.firstWindow();
    const button = (name: string) => page.getByRole('button', { name, exact: true });
    const snapshot = () => page.evaluate(() => window.desktop!.snapshot());
    const errors: string[] = [];
    page.on('pageerror', e => errors.push(e.message));
    await expect(button('开始采集')).toBeEnabled();
    expect((await snapshot()).settings.asrProvider).toBe('aliyun');
    await page.evaluate(async root => window.desktop!.saveSettings({
      ...(await window.desktop!.snapshot()).settings, llmApiKey: 'fake-llm',
      asrProvider: 'aliyun', asrAppKey: 'fake-app', asrApiKey: 'fake-asr',
      autoAnswer: true, baseUrl: 'http://' + root + '/v1', resume: '仅会话可见', jobDescription: '仅岗位可见',
    }), address);
    expect(JSON.stringify((await snapshot()).settings)).not.toMatch(/fake-asr|fake-app/);
    await page.getByLabel('采集模式').selectOption('mic');
    await button('会前自检').click();
    await button('检测语音转写').click();
    await expect(page.getByRole('dialog')).toContainText(/握手 \d+ ms/);
    await button('检测回答模型').click();
    await expect(page.getByRole('dialog')).toContainText(/首字 \d+ ms/);
    expect(probeContent).not.toContain('仅会话可见');
    expect(probeContent).not.toContain('仅岗位可见');
    expect((await snapshot()).session).toBeNull();
    expect(frames).toBe(0);
    expect(clients).toHaveLength(1);
    expect(clients[0].stopped).toBe(true);
    await button('关闭自检').click();
    await button('开始采集').click();
    await expect.poll(() => frames).toBeGreaterThan(0);
    await button('采集设置').click();
    const shortcut = page.getByLabel('本次采集全局 Ctrl+Enter');
    await expect(shortcut).not.toBeChecked();
    await shortcut.click();
    await expect(shortcut).toBeChecked();
    await page.keyboard.press('Escape');
    await expect.poll(async () => (await snapshot()).answerShortcut).toBe(true);
    const prompts = ['如何防重？', '如何监控？', '如何报警？'];
    prompts.forEach(text => send(text));
    await expect(page.getByLabel('待答问题', { exact: true })).toContainText('待答 · 2');
    await expect.poll(() => questions).toEqual([prompts[0]]);
    await button('悬浮窗').click();
    await expect.poll(() => app.windows().length).toBe(2);
    const overlay = app.windows().find(win => win !== page)!;
    await overlay.getByRole('button', { name: '暂停采集' }).click();
    await expect(overlay.getByRole('button', { name: '暂停采集' })).toHaveCount(0);
    await overlay.getByRole('button', { name: '隐藏悬浮窗' }).click();
    await expect(button('开始采集')).toBeEnabled();
    expect((await snapshot()).answerShortcut).toBe(false);
    expect(await app.evaluate(({ globalShortcut }) => globalShortcut.isRegistered('CommandOrControl+Enter'))).toBe(false);
    reply(first!);
    await expect.poll(async () => (await snapshot()).session?.answers.at(-1)?.status).toBe('complete');
    expect(questions).toHaveLength(1);
    await button('开始采集').click();
    await expect.poll(() => questions).toEqual(prompts);
    await expect(page.getByRole('heading', { name: prompts[2] })).toBeVisible();
    await button('暂停采集').click();
    await expect(button('开始采集')).toBeEnabled();
    await button('开始采集').click();
    await expect.poll(async () => (await snapshot()).asr.mic).toBe('listening');
    const beforeCut = clients.length;
    send('如何保证', '如何保证幂等？');
    await expect(page.getByText('如何保证', { exact: true })).toBeVisible();
    await page.getByRole('button', { name: /立即回答/ }).click();
    await expect(page.getByRole('alert')).toContainText('已截断');
    expect(questions[3]).toBe('如何保证幂等？');
    await expect.poll(() => clients.length).toBe(beforeCut + 1);
    await expect.poll(() => clients.at(-1)!.frames).toBeGreaterThan(0);
    await button('重新生成').click();
    await expect.poll(() => questions[4]).toBe(questions[3]);
    await button('选段提问').click();
    await page.getByLabel('选择第 2 段').check();
    await page.getByLabel('选择第 1 段').check();
    await page.getByRole('button', { name: /回答选中的 2 段/ }).click();
    await expect.poll(() => questions[5]).toBe(prompts.slice(0, 2).join('\n'));
    await button('耗时详情').click();
    await expect(page.getByLabel('参考回答')).toContainText(/首字 \d+ ms/);
    await expect.poll(async () => (await snapshot()).session!.answers.length).toBe(6);
    const result = (await snapshot()).session!;
    expect(result.answers[0].metrics?.endToFirstMs).toBeGreaterThanOrEqual(0);
    expect(result.answers[3].status).toBe('truncated');
    expect(result.answers[4].status).toBe('complete');
    await button('本场耗时统计').click();
    await expect(page.getByRole('dialog')).toContainText('P95');
    await expect(page.getByRole('dialog')).toContainText('手动到首字');
    await button('关闭耗时统计').click();
    await page.screenshot({ path: 'test-results/meeting-v02.png' });
    const count = clients.length;
    clients.at(-1)!.socket.terminate();
    await expect.poll(() => clients.length).toBe(count + 1);
    await expect.poll(async () => (await snapshot()).asr.mic).toBe('listening');
    // 在真实采集状态下模拟快捷键 IPC，先验证工作台截断，再验证携带截图时被拒绝。
    await button('采集设置').click();
    await shortcut.click();
    await expect(shortcut).toBeChecked();
    await page.keyboard.press('Escape');
    await expect.poll(async () => (await snapshot()).answerShortcut).toBe(true);
    // 悬浮窗隐藏后仍在窗口列表中，显式向工作台投递，与主进程的全局快捷键保持一致。
    const fire = () => app.evaluate(({ BrowserWindow }, url) => {
      const main = BrowserWindow.getAllWindows().find(win => win.webContents.getURL() === url);
      if (!main) throw new Error('未找到工作台窗口');
      main.webContents.send('shortcut:answer');
    }, page.url());
    send('下一轮压测怎么做', '下一轮压测怎么做');
    await expect(page.getByText('下一轮压测怎么做', { exact: true })).toBeVisible();
    await fire();
    await expect.poll(() => questions[6]).toBe('下一轮压测怎么做');
    await expect.poll(async () => (await snapshot()).session?.answers.at(-1)?.status).toBe('complete');
    await expect.poll(() => clients.length).toBe(count + 2);
    await expect.poll(() => clients.at(-1)!.frames).toBeGreaterThan(0);
    await app.evaluate(({ desktopCapturer, nativeImage, screen }) => {
      desktopCapturer.getSources = async () => [{
        id: 'screen:0:0', display_id: String(screen.getPrimaryDisplay().id), name: '模拟屏幕',
        appIcon: nativeImage.createEmpty(), thumbnail: nativeImage.createFromBitmap(Buffer.alloc(16, 255), { width: 2, height: 2 }),
      }];
    });
    await button('截图提问').click();
    await expect(page.getByAltText('待发送的主屏幕截图')).toBeVisible();
    await fire();
    await expect(page.getByRole('alert')).toContainText('请核对截图');
    expect(questions).toHaveLength(7);
    page.once('dialog', dialog => { void dialog.dismiss(); });
    await button('结束并保存').click();
    await expect(page.getByAltText('待发送的主屏幕截图')).toBeVisible();
    page.once('dialog', dialog => { void dialog.accept(); });
    await button('结束并保存').click();
    await expect(page.getByText('已结束', { exact: true })).toBeVisible();
    expect(clients.at(-1)!.stopped).toBe(true);
    expect(protocolErrors).toEqual([]);
    expect(errors).toEqual([]);
  } finally {
    await application?.close().catch(() => {});
    ws.clients.forEach(socket => socket.terminate());
    ws.close();
    server.closeAllConnections();
    server.close();
  }
});
