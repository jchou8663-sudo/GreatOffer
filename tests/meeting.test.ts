import { afterEach, expect, it, vi } from 'vitest';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { WebSocketServer, type WebSocket } from 'ws';
import { Engine } from '../electron/core/engine';
import { exportMarkdown, Store } from '../electron/core/store';
import { TruncatedAnswerError, type streamAnswer } from '../electron/core/llm';
import { applyUpdate, createPublisher } from '../src/shared/updates';
import { DEFAULT_PROFILE, DEFAULT_SETTINGS, emptySnapshot, type Settings } from '../src/shared/types';

const cleanup: Array<() => Promise<unknown>> = [];
afterEach(async () => {
  vi.restoreAllMocks();
  for (const task of cleanup.splice(0).reverse()) await task();
});

async function setup(generate: typeof streamAnswer = async (_cfg, _key, _session, request, _signal, put) => put(request.question)) {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'meeting-check-'));
  cleanup.push(() => rm(dir, { recursive: true, force: true }));
  const store = new Store(dir, { available: () => false, encrypt: s => s, decrypt: s => s });
  const server = new WebSocketServer({ host: '127.0.0.1', port: 0 });
  await once(server, 'listening');
  cleanup.push(() => new Promise<void>(resolve => { server.clients.forEach(ws => ws.terminate()); server.close(() => resolve()); }));
  const sockets: WebSocket[] = [];
  server.on('connection', socket => {
    sockets.push(socket);
    socket.on('message', (data, binary) => {
      if (!binary && JSON.parse(data.toString()).type === 'CloseStream') socket.close();
    });
  });
  let ui = emptySnapshot();
  let patchBytes = 0;
  const publish = createPublisher(update => {
    if ('changes' in update && !update.changes.history) patchBytes = Math.max(patchBytes, JSON.stringify(update).length);
    ui = applyUpdate(ui, structuredClone(update));
  });
  const engine = new Engine(store, publish, generate, 'ws://127.0.0.1:' + (server.address() as { port: number }).port);
  await engine.init('win32', 'test');
  cleanup.push(() => engine.shutdown());
  await engine.saveSettings({ ...DEFAULT_SETTINGS, asrProvider: 'deepgram', llmApiKey: 'test', asrApiKey: 'test', autoAnswer: true });
  await engine.newSession();
  engine.setCaptureMode('dual');
  await engine.startAudio('system');
  await engine.startAudio('mic');
  const session = engine.state.session!;
  function send(text: string, chan = 0, end = true) {
    sockets[chan].send(JSON.stringify({ type: 'Results', channel: { alternatives: [{ transcript: text }] }, is_final: true, speech_final: end }));
  }
  return { session, engine, sockets, send, ui: () => ui, patchBytes: () => patchBytes };
}

function slowFirst() {
  const requests: string[] = [];
  let release!: () => void;
  const wait = new Promise<void>(resolve => { release = resolve; });
  const generate: typeof streamAnswer = async (_cfg, _key, _session, request, signal, put) => {
    requests.push(request.question);
    if (requests.length === 1) {
      signal.addEventListener('abort', release, { once: true });
      await wait;
    }
    put('回答');
  };
  return { requests, generate, release };
}

it('开场后固定方案，切换须匹配当前会话，取消生成与待答并隔离两场内容', async () => {
  const { generate, requests } = slowFirst();
  const used: Settings[] = [];
  const { engine, session, send, ui } = await setup(async (...args) => {
    used.push(args[0]);
    await generate(...args);
  });
  await engine.saveSettings({ ...engine.state.settings, profileName: '已改名', resume: '下一场的资料' });
  await engine.savePreferences({ answerLanguage: 'en' });
  send('如何排查内存泄漏？');
  send('如何复现故障？');
  await vi.waitFor(() => expect(ui().queue).toHaveLength(1));
  expect(used[0]).toMatchObject(DEFAULT_PROFILE);
  await engine.answer({ question: '手工待答', enqueue: true });
  const { profileId, ...blank } = DEFAULT_PROFILE;
  const other = { ...blank, profileName: '新岗位', resume: '新简历', customPrompt: '新提示词' };
  const create = { type: 'create', profile: other } as const;
  await expect(engine.changeProfile(create)).rejects.toThrow('当前会话已变更');
  await expect(engine.changeProfile({ type: 'select', profileId }, session.id)).rejects.toThrow('其他已保存');
  expect(ui().queue).toHaveLength(2);
  expect(ui().captureMode).toBe('dual');
  await engine.changeProfile(create, session.id);
  const next = ui().session!;
  expect(next.id).not.toBe(session.id);
  expect(next).toMatchObject({ profile: { profileName: '新岗位' }, transcripts: [], answers: [] });
  expect(ui().queue).toEqual([]);
  expect(ui().captureMode).toBeNull();
  expect(JSON.stringify(ui().profiles)).not.toMatch(/新简历|下一场的资料|新提示词/);
  const old = await engine.store.getSession(session.id);
  expect(old.endedAt).toBeDefined();
  expect(old.answers[0].status).toBe('cancelled');
  expect(old.profile).toEqual({ profileId, profileName: '默认方案' });
  expect(exportMarkdown(old)).toContain('面试方案：默认方案');
  expect(JSON.stringify(old)).not.toMatch(/resume|下一场的资料|customPrompt/);
  await expect(engine.answer({ question: '过期', sessionId: session.id })).rejects.toThrow('会话已切换');
  await engine.answer({ question: '新问题', sessionId: next.id });
  expect(used[1]).toMatchObject(other);
  expect(requests).toEqual(['如何排查内存泄漏？', '新问题']);
  await engine.endSession();
  await engine.changeProfile({ type: 'delete', profileId: next.profile!.profileId });
  expect(ui().settings).toMatchObject({ profileName: '已改名', resume: '下一场的资料', answerLanguage: 'en' });
  expect(ui().history.find(s => s.id === next.id)?.profile).toEqual(next.profile);
  await engine.openSession(session.id);
  expect(ui().session?.profile).toEqual(old.profile);
  expect(ui().settings.profileName).toBe('已改名');
});

it('切换时旧会话保存失败保留旧方案，新会话保存失败不重放已提交的方案', async () => {
  const { engine, session, ui } = await setup();
  const { profileId, ...blank } = DEFAULT_PROFILE;
  const change = { type: 'create', profile: { ...blank, profileName: '新方案' } } as const;
  const write = engine.store.saveSession.bind(engine.store);
  const save = vi.spyOn(engine.store, 'saveSession');
  save.mockRejectedValueOnce(new Error('磁盘已满'));
  await expect(engine.changeProfile(change, session.id)).rejects.toThrow('磁盘已满');
  expect(ui().session?.endedAt).toBeUndefined();
  expect(ui().settings.profileId).toBe(profileId);
  save.mockImplementationOnce(write).mockRejectedValueOnce(new Error('磁盘已满'));
  await engine.changeProfile(change, session.id);
  expect(ui().session?.id).toBe(session.id);
  expect(ui().session?.endedAt).toBeDefined();
  expect(ui().settings.profileName).toBe('新方案');
  expect(ui().notice).toContain('新练习保存失败');
  await engine.newSession();
  expect(ui().session?.profile?.profileName).toBe('新方案');
  expect(ui().profiles).toHaveLength(2);
});

it('连续追问按顺序保留，暂停后不再派发，恢复后从原通道继续', async () => {
  const { generate, release, requests } = slowFirst();
  const { engine, send, session, ui } = await setup(generate);
  const qs = ['如何防重？', '如何监控？', '如何报警？'];
  qs.forEach(q => send(q));
  await vi.waitFor(() => expect(ui().queue.map(q => q.question)).toEqual(qs.slice(1)));
  engine.setCaptureMode(null);
  await engine.stopAudio('system');
  await engine.stopAudio('mic');
  release();
  await vi.waitFor(() => expect(session.answers[0].status).toBe('complete'));
  expect(requests).toEqual([qs[0]]);
  engine.setCaptureMode('dual');
  await engine.startAudio('mic');
  expect(requests).toHaveLength(1);
  await engine.startAudio('system');
  await vi.waitFor(() => expect(requests).toEqual(qs));
  expect(ui().session).toEqual(session);
  expect(session.answers[1].metrics?.queueMs).toBeGreaterThan(0);
});

it('系统声断开时不自动切换为麦克风，也不会截取上次问题', async () => {
  const { session, send, sockets, engine } = await setup();
  send('什么是奇异点？');
  await vi.waitFor(() => expect(session.answers).toHaveLength(1));
  sockets[0].terminate();
  await vi.waitFor(() => expect(engine.state.asr.system).toBe('error'));
  await engine.stopAudio('system');
  send('我负责系统设计。', 1);
  send('那怎么做？', 1);
  await vi.waitFor(() => expect(session.transcripts).toHaveLength(3));
  expect(session.answers).toHaveLength(1);
  for (const source of ['mic', 'system'] as const) await expect(engine.cutQuestion(session.id, source)).rejects.toThrow('未连接');
  await engine.startAudio('system');
  await expect(engine.cutQuestion(session.id, 'system')).rejects.toThrow('还没有');
});

it('手动选段按原始顺序拼接，接管排队的题目且不重发', async () => {
  const { generate, requests } = slowFirst();
  const { session, send, engine } = await setup(generate);
  send('如何测试？');
  send('网络断开时，', 0, false);
  send('如何恢复？');
  send('如何记录？');
  await vi.waitFor(() => expect(engine.state.queue).toHaveLength(2));
  const ids = session.transcripts.slice(1, 3).map(t => t.id).reverse();
  await engine.answer({ sessionId: session.id, question: '', transcriptIds: ids });
  await vi.waitFor(() => expect(requests).toEqual(['如何测试？', '网络断开时，\n如何恢复？', '如何记录？']));
  await engine.newSession();
  await expect(engine.answer({ sessionId: session.id, question: '旧草稿' })).rejects.toThrow('会话已切换');
  await expect(engine.answer({ question: '', transcriptIds: ids })).rejects.toThrow('失效');
});

it('取消后保留未回答的追问，可单独移除，需显式继续', async () => {
  const { generate, requests } = slowFirst();
  const { engine, send } = await setup(generate);
  ['如何定位？', '如何复现？', '如何验证？'].forEach(q => send(q));
  await vi.waitFor(() => expect(engine.state.queue).toHaveLength(2));
  await engine.cancelAnswer();
  expect(requests).toHaveLength(1);
  expect(engine.state.queuePaused).toBe(true);
  engine.removeQueued(engine.state.queue[0].id);
  engine.resumeQueue();
  expect(requests).toEqual(['如何定位？', '如何验证？']);
});

it('手动选段接管待答题并排队，不打断当前回答，按转写顺序关联选中片段', async () => {
  const { generate, release, requests } = slowFirst();
  const { session, engine, send, ui } = await setup(generate);
  send('如何测试？');
  send('网络断开时，', 0, false);
  send('如何恢复？');
  await pending(() => ui().queue.length === 1);
  const ids = session.transcripts.slice(1).map(t => t.id);
  await engine.answer({ question: '', transcriptIds: [...ids].reverse(), enqueue: true });
  expect(ui().queue).toMatchObject([{ manual: true, question: '网络断开时，\n如何恢复？' }]);
  expect(session.answers[0].status).toBe('streaming');
  expect(requests).toEqual(['如何测试？']);
  release();
  await pending(() => session.answers[1]?.status === 'complete');
  expect(requests).toEqual(['如何测试？', '网络断开时，\n如何恢复？']);
  expect(ui().session?.answers.map(a => a.transcriptIds)).toEqual([[session.transcripts[0].id], ids]);
  expect(session.answers[0].status).toBe('complete');
  expect(session.answers[1].metrics?.manualFirstMs).toBeDefined();
});

it('暂停采集只冻结自动题，手动文字仍可排队且不包含提交后的转写', async () => {
  const { generate, release, requests } = slowFirst();
  const contexts: string[][] = [];
  const { session, engine, send, ui } = await setup(async (...args) => {
    contexts.push(args[2].transcripts.map(t => t.text));
    await generate(...args);
  });
  await engine.answer({ question: '第一题', enqueue: true });
  send('如何分库？');
  await pending(() => ui().queue.length === 1);
  engine.setCaptureMode(null);
  await engine.answer({ question: '第二题', enqueue: true });
  send('我在介绍另一个项目。', 1);
  await pending(() => session.transcripts.length === 2);
  await engine.stopAudio('system');
  await engine.stopAudio('mic');
  release();
  await pending(() => session.answers[1]?.status === 'complete');
  expect(contexts[1]).toEqual(['如何分库？']);
  expect(requests).toEqual(['第一题', '第二题']);
  expect(ui().queue.map(q => q.question)).toEqual(['如何分库？']);
  engine.setCaptureMode('dual');
  await engine.startAudio('system');
  await pending(() => requests.length === 3);
  expect(requests[2]).toBe('如何分库？');
});

it('关闭自动回答保留凭据和手动队列，手动截断可排队，停止后须显式继续', async () => {
  const { generate, requests } = slowFirst();
  const { session, engine, send, ui } = await setup(generate);
  const previous = { ...engine.state.settings };
  const keys = { ...engine.store.keys };
  await engine.answer({ question: '第一题', enqueue: true });
  send('如何分库？');
  await pending(() => ui().queue.length === 1);
  await engine.answer({ question: '手动文字', enqueue: true });
  await engine.setAutoAnswer(false);
  expect(ui().settings).toEqual({ ...previous, autoAnswer: false });
  expect(engine.store.keys).toEqual(keys);
  expect(ui().queue.map(q => q.question)).toEqual(['手动文字']);
  send('如何计算分片？', 0, false);
  await pending(() => session.transcripts.length === 2);
  await engine.cutQuestion(session.id, 'system', true);
  expect(ui().queue.map(q => q.question)).toEqual(['手动文字', '如何计算分片？']);
  await engine.cancelAnswer();
  expect(ui().queuePaused).toBe(true);
  expect(requests).toEqual(['第一题']);
  engine.resumeQueue();
  await pending(() => session.answers[2]?.status === 'complete');
  expect(requests).toEqual(['第一题', '手动文字', '如何计算分片？']);
  expect(ui().session?.answers[2].transcriptIds).toEqual([session.transcripts[1].id]);
});

it('未开启采集时支持连续手动提问，截图不排队也不覆盖当前回答', async () => {
  const { generate, requests, release } = slowFirst();
  const { engine, ui } = await setup(generate);
  await engine.newSession();
  await engine.setAutoAnswer(false);
  await Promise.all(['第一题', '第二题'].map(question => engine.answer({ question, enqueue: true })));
  const image = 'data:image/jpeg;base64,YQ==';
  await expect(engine.answer({ question: '截图', image })).rejects.toThrow('截图不能排队');
  await expect(engine.answer({ question: '截图', image, enqueue: true })).rejects.toThrow('截图不能排队');
  expect(ui().queue.map(q => q.question)).toEqual(['第二题']);
  expect(JSON.stringify(ui())).not.toContain(image);
  expect(requests).toEqual(['第一题']);
  release();
  await pending(() => ui().session?.answers[1]?.status === 'complete');
  expect(requests).toEqual(['第一题', '第二题']);
  expect(ui().session?.answers[0].status).toBe('complete');
});

it('收藏旧题与重命名保留流式更新，另一个会话可以原地回看与取消收藏', async () => {
  const { engine, session, send, ui } = await setup();
  send('如何选择数据库？');
  send('如何设计表结构？');
  await pending(() => session.answers[1]?.status === 'complete');
  const answerId = session.answers[0].id;
  await engine.favoriteAnswer(session.id, answerId, true);
  expect(ui().session?.favoriteIds).toEqual([answerId]);
  expect(ui().session?.answers).toEqual(session.answers);
  expect(ui().history[0].favoriteCount).toBe(1);

  const save = engine.store.saveSession.bind(engine.store);
  let resume!: () => void;
  const hold = new Promise<void>(resolve => { resume = resolve; });
  vi.spyOn(engine.store, 'saveSession').mockImplementationOnce(async value => {
    await hold;
    return save(value);
  });
  const rename = engine.renameSession(session.id, '数据库面试');
  try {
    send('如何设计索引？');
    await pending(() => session.answers[2]?.status === 'complete');
  } finally { resume(); }
  await Promise.all([rename, engine.persist()]);
  expect(ui().session).toEqual(session);
  expect(session.title).toBe('数据库面试');
  expect(await engine.store.getSession(session.id)).toEqual(session);

  await engine.newSession();
  const current = engine.state.session!;
  expect((await engine.reviewAnswers(session.id)).favoriteIds).toEqual([answerId]);
  await engine.favoriteAnswer(session.id, answerId, false);
  await engine.renameSession(session.id, '数据库复盘');
  expect(engine.state.session).toBe(current);
  expect(current.endedAt).toBeUndefined();
  expect(await engine.store.getSession(session.id)).toMatchObject({ title: '数据库复盘', favoriteIds: [] });
  expect(ui().history.find(s => s.id === session.id)?.favoriteCount).toBe(0);
});

it('会话编辑失败不修改标题或收藏，也不会阻止后续保存', async () => {
  const { engine, session, ui } = await setup();
  const original = session.title;
  vi.spyOn(engine.store, 'saveSession').mockRejectedValueOnce(new Error('无法写入'));
  await expect(engine.renameSession(session.id, '未写入')).rejects.toThrow('无法写入');
  await expect(engine.favoriteAnswer(session.id, '不存在的题目', true)).rejects.toThrow('不在会话');
  await engine.persist();
  expect(ui().session?.title).toBe(original);
  expect(ui().session?.favoriteIds).toBeUndefined();
  expect((await engine.store.getSession(session.id)).title).toBe(original);
});

it('模型截断保留已有文字，结束保存失败可以重试', async () => {
  const { engine, session, ui } = await setup(async (_c, _k, _s, _r, _a, put) => {
    put('未完的内容');
    throw new TruncatedAnswerError();
  });
  await engine.answer({ question: '解释一下' });
  expect(ui().session?.answers[0]).toMatchObject({ status: 'truncated', text: '未完的内容' });
  vi.spyOn(engine.store, 'saveSession').mockRejectedValueOnce(new Error('磁盘空间不足'));
  await expect(engine.endSession()).rejects.toThrow('磁盘空间不足');
  expect(ui().session?.endedAt).toBeUndefined();
  await engine.endSession();
  expect((await engine.store.getSession(session.id)).endedAt).toBeDefined();
});

it('模拟 60 分钟双路会话，1200 段转写和 60 题，增量接收和最终落盘一致', async () => {
  const { engine, session, sockets, ui, patchBytes } = await setup();
  // 推进业务事件的时间戳，网络、IPC 更新函数与文件读写照常执行，未等待真实一小时。
  const start = Date.now();
  const now = vi.spyOn(Date, 'now');
  for (let minute = 0; minute < 60; minute++) {
    for (let i = 0; i < 20; i++) {
      now.mockReturnValue(start + (minute * 60 + i * 3) * 1000);
      const text = i === 0 ? '如何处理第' + (minute + 1) + '个故障？' : '我负责排查接口和记录运行数据。';
      // 直接投递到本机客户端 message，保留真实 ASR 解析、引擎和状态更新逻辑。
      const frame = JSON.stringify({ type: 'Results', channel: { alternatives: [{ transcript: text }] }, is_final: true, speech_final: true });
      sockets[i % 2].send(frame);
    }
    await pending(() => ui().session?.transcripts.length === (minute + 1) * 20);
  }
  now.mockReturnValue(start + 3600000);
  await engine.endSession();
  now.mockRestore();
  expect(session.endedAt! - start).toBe(3600000);
  expect(session.answers).toHaveLength(60);
  expect(session.answers.every(a => a.status === 'complete')).toBe(true);
  expect(ui().session).toEqual(session);
  expect((await engine.store.getSession(session.id)).transcripts).toEqual(session.transcripts);
  expect(patchBytes()).toBeLessThan(3000);
});

async function pending(done: () => boolean) {
  for (let n = 0; n < 500 && !done(); n++) await new Promise(resolve => setTimeout(resolve, 2));
  expect(done()).toBe(true);
}

it('选段早于停顿时不重复自动发题，闲聊后截断也不重用上题', async () => {
  const { session, send, engine, sockets } = await setup();
  send('如何设计缓存？', 0, false);
  await vi.waitFor(() => expect(session.transcripts).toHaveLength(1));
  await engine.answer({ sessionId: session.id, question: '', transcriptIds: [session.transcripts[0].id] });
  sockets[0].send(JSON.stringify({ type: 'UtteranceEnd' }));
  send('好的');
  await vi.waitFor(() => expect(session.transcripts).toHaveLength(2));
  await expect(engine.cutQuestion(session.id, 'system')).rejects.toThrow('还没有');
  expect(session.answers).toHaveLength(1);
  engine.pauseSource('system');
  send('如何处理超时？');
  await vi.waitFor(() => expect(session.transcripts).toHaveLength(3));
  expect(session.answers).toHaveLength(1);
  await Promise.all([engine.endSession(), engine.shutdown()]);
  expect((await engine.store.getSession(session.id)).transcripts).toHaveLength(3);
});

it('手动等待不算转写耗时，自动已处理的题不能再被空提问触发', async () => {
  const { session, sockets, engine, send } = await setup();
  send('如何实现事务？');
  await vi.waitFor(() => expect(session.answers).toHaveLength(1));
  await expect(engine.cutQuestion(session.id, 'system')).rejects.toThrow('还没有');
  const now = vi.spyOn(Date, 'now').mockReturnValue(10000);
  engine.sendAudio('system', new ArrayBuffer(32000));
  sockets[0].send(JSON.stringify({
    type: 'Results', is_final: true, speech_final: false,
    channel: { alternatives: [{ transcript: '下一步如何优化', words: [{ end: 0.4 }] }] },
  }));
  await pending(() => session.transcripts.length === 2);
  now.mockReturnValue(16000);
  await engine.cutQuestion(session.id, 'system');
  now.mockRestore();
  expect(session.answers[1].metrics).toMatchObject({ asrMs: 600, endToFirstMs: 6600, queueMs: 0 });
});
