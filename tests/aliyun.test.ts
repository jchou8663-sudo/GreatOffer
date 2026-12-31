import { afterEach, expect, it, vi } from 'vitest';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { WebSocketServer, type WebSocket } from 'ws';
import { Engine } from '../electron/core/engine';
import { Store } from '../electron/core/store';
import { probeService } from '../electron/core/probes';
import { DEFAULT_SETTINGS } from '../src/shared/types';

type Task = { client: WebSocket; id: string; frames: number[]; stopped: boolean };
const cleanups: (() => Promise<unknown>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

function emit(task: Task, name: string, payload?: object, status = 20000000) {
  task.client.send(JSON.stringify({
    header: { name, task_id: task.id, status, status_text: 'private-token' }, payload,
  }));
}

async function setup() {
  const root = await mkdtemp(path.join(tmpdir(), 'interview-nls-'));
  cleanups.push(() => rm(root, { recursive: true, force: true }));
  const store = new Store(root, { available: () => false, encrypt: s => s, decrypt: s => s });
  const server = new WebSocketServer({ port: 0, host: '127.0.0.1' });
  await once(server, 'listening');
  cleanups.push(() => new Promise<void>(resolve => {
    for (const client of server.clients) client.terminate();
    server.close(() => resolve());
  }));
  const url = 'ws://127.0.0.1:' + (server.address() as { port: number }).port + '/ws/v1';
  const tasks: Task[] = [];
  let autoStart = true;
  let autoStop = true;
  server.on('connection', client => {
    const task: Task = { client, id: '', frames: [], stopped: false };
    client.on('message', (data, binary) => {
      if (binary) { task.frames.push((data as Buffer)[0]); return; }
      const { header } = JSON.parse(data.toString());
      if (header.name === 'StartTranscription') {
        task.id = header.task_id;
        tasks.push(task);
        if (autoStart) emit(task, 'TranscriptionStarted');
      } else if (header.name === 'StopTranscription') {
        task.stopped = true;
        if (autoStop) emit(task, 'TranscriptionCompleted');
      }
    });
  });
  const questions: string[] = [];
  const engine = new Engine(store, () => {}, async (_, _key, _session, request, _signal, put) => {
    questions.push(request.question);
    put('本地回答');
  }, url);
  await engine.init('win32', 'test');
  cleanups.push(async () => { autoStop = true; await engine.shutdown(); });
  await engine.saveSettings({ ...DEFAULT_SETTINGS, asrAppKey: 'private-project', asrApiKey: 'private-token', llmApiKey: 'model', autoAnswer: true });
  await engine.newSession();
  engine.setCaptureMode('dual');
  return { engine, store, url, tasks, questions, session: engine.state.session!,
    holdStart: () => { autoStart = false; }, holdStop: () => { autoStop = false; } };
}

it('阿里云自检必须等到任务就绪，鉴权失败不返回响应中的凭据', async () => {
  const { tasks, store, url, holdStart } = await setup();
  holdStart();
  const check = probeService(store, 'asr', url);
  await vi.waitFor(() => expect(tasks).toHaveLength(1));
  expect(tasks[0].stopped).toBe(false);
  emit(tasks[0], 'TaskFailed', undefined, 40020106);
  await expect(check).rejects.toMatchObject({ message: expect.stringMatching(/AppKey.*40020106/) });
  await expect(check).rejects.not.toThrow('private-token');
  expect(tasks[0].frames).toEqual([]);
});

it('系统声与麦克风各自确认任务，乱序或重复的结果不会串台或重复回答', async () => {
  const { engine, tasks, session, questions } = await setup();
  await engine.startAudio('system');
  await engine.startAudio('mic');
  await expect(engine.saveSettings({ ...DEFAULT_SETTINGS, asrProvider: 'deepgram' })).rejects.toThrow('暂停采集');
  const [system, mic] = tasks;
  emit({ ...system, id: mic.id }, 'SentenceEnd', { index: 1, result: '错发的题目是什么？' });
  emit(mic, 'SentenceEnd', { index: 1, result: '你问的是数据库吗？' });
  emit(system, 'SentenceEnd', { index: 1, result: '如何优化查询？', time: 200, status: 0 });
  emit(system, 'SentenceEnd', { index: 1, result: '如何优化查询？' });
  emit(system, 'TranscriptionResultChanged', { index: 1, result: '过期中间结果' });
  await vi.waitFor(() => expect(session.transcripts).toHaveLength(2));
  expect(questions).toEqual(['如何优化查询？']);
  expect(session.answers[0].metrics?.asrMs).toBeUndefined();
  expect(engine.state.interim.system).toBe('');
  system.client.terminate();
  await vi.waitFor(() => expect(engine.state.asr.system).toBe('error'));
  emit(mic, 'SentenceEnd', { index: 2, result: '需要我举例吗？' });
  await vi.waitFor(() => expect(session.transcripts).toHaveLength(3));
  expect(questions).toHaveLength(1);
  expect(engine.state.asr.mic).toBe('listening');
});

it('续说的临时转写阻止半题发出，等到修订后的定稿仅自动提问一次', async () => {
  const { engine, tasks, questions, session } = await setup();
  await engine.startAudio('system');
  const system = tasks[0];
  emit(system, 'SentenceEnd', { index: 1, result: '如何查看。' });
  emit(system, 'TranscriptionResultChanged', { index: 2, result: '错误的临时文字' });
  await vi.waitFor(() => expect(engine.state.interim.system).toBe('错误的临时文字'));
  await new Promise(resolve => setTimeout(resolve, 1100));
  expect(questions).toEqual([]);
  emit(system, 'SentenceEnd', { index: 2, result: 'ROS 节点是否存活' });
  await vi.waitFor(() => expect(questions).toEqual(['如何查看ROS 节点是否存活']));
  expect(session.transcripts.map(t => t.text)).toEqual(['如何查看。', 'ROS 节点是否存活']);
  await expect(engine.cutQuestion(session.id, 'system')).rejects.toThrow('还没有');
});

it('超时只发一次，麦克风不影响系统声计时，选段和暂停会取消待定请求', async () => {
  const { engine, tasks, questions, session } = await setup();
  await engine.startAudio('system');
  await engine.startAudio('mic');
  const [system, mic] = tasks;
  emit(system, 'SentenceEnd', { index: 1, result: '如何排查' });
  emit(mic, 'TranscriptionResultChanged', { index: 1, result: '候选人正在说话' });
  await vi.waitFor(() => expect(questions).toEqual(['如何排查']), { timeout: 2000 });
  await expect(engine.cutQuestion(session.id, 'system')).rejects.toThrow('还没有');
  emit(system, 'SentenceEnd', { index: 2, result: '如何定位' });
  await vi.waitFor(() => expect(session.transcripts).toHaveLength(2));
  await engine.answer({ sessionId: session.id, question: '', transcriptIds: [session.transcripts[1].id] });
  emit(system, 'SentenceEnd', { index: 3, result: '如何验证' });
  await vi.waitFor(() => expect(session.transcripts).toHaveLength(3));
  engine.setCaptureMode(null);
  await engine.stopAudio('system');
  engine.setCaptureMode('dual');
  await engine.startAudio('system');
  await new Promise(resolve => setTimeout(resolve, 1100));
  expect(questions).toEqual(['如何排查', '如何定位']);
});

it('手动断句使用修订结果，下一段 PCM 仅在新任务确认后按序发送一次', async () => {
  const { engine, tasks, session, questions, holdStart, holdStop } = await setup();
  await engine.startAudio('system');
  const send = (value: number) => engine.sendAudio('system', new Uint8Array(3200).fill(value).buffer);
  const task = tasks[0];
  send(1);
  emit(task, 'TranscriptionResultChanged', { index: 1, result: '如何设计' });
  await vi.waitFor(() => expect(engine.state.interim.system).toBe('如何设计'));
  holdStart(); holdStop();
  const cut = engine.cutQuestion(session.id, 'system');
  await vi.waitFor(() => expect(task.stopped).toBe(true));
  send(2);
  emit(task, 'SentenceEnd', { index: 1, result: '如何设计索引？', words: [{ endTime: 90 }] });
  emit(task, 'TranscriptionCompleted');
  await cut;
  await vi.waitFor(() => expect(tasks).toHaveLength(2));
  send(3);
  expect(task.frames).toEqual([1]);
  expect(tasks[1].frames).toEqual([]);
  emit(tasks[1], 'TranscriptionStarted');
  await vi.waitFor(() => expect(tasks[1].frames).toEqual([2, 3]));
  expect(questions).toEqual(['如何设计索引？']);
  expect(session.answers[0].metrics?.asrMs).toBeGreaterThanOrEqual(10);
  emit(tasks[1], 'SentenceEnd', { index: 1, result: '为什么要加锁？' });
  await vi.waitFor(() => expect(questions).toHaveLength(2));
});

it('停止后缺少本句最终识别时不能拿上一题补发，仍能继续采集', async () => {
  const { engine, tasks, session, questions } = await setup();
  await engine.saveSettings({ ...engine.state.settings, autoAnswer: false });
  await engine.startAudio('system');
  emit(tasks[0], 'SentenceEnd', { index: 1, result: '上一题是什么？' });
  emit(tasks[0], 'TranscriptionResultChanged', { index: 2, result: '这次想问' });
  await vi.waitFor(() => expect(engine.state.interim.system).toBe('这次想问'));
  await expect(engine.cutQuestion(session.id, 'system')).rejects.toThrow('尚未确认');
  await expect(engine.cutQuestion(session.id, 'system')).rejects.toThrow('还没有');
  expect(questions).toEqual([]);
  await vi.waitFor(() => expect(tasks).toHaveLength(2));
  emit(tasks[1], 'SentenceEnd', { index: 1, result: '如何处理新问题？' });
  await vi.waitFor(() => expect(session.transcripts).toHaveLength(2));
  await engine.cutQuestion(session.id, 'system');
  expect(questions).toEqual(['如何处理新问题？']);
});

it('截断期间暂停保留尾句，不会发送请求或复活采集', async () => {
  const { engine, tasks, session, questions, holdStop } = await setup();
  await engine.startAudio('system');
  emit(tasks[0], 'TranscriptionResultChanged', { index: 1, result: '如何避免' });
  await vi.waitFor(() => expect(engine.state.interim.system).toBe('如何避免'));
  holdStop();
  const cut = engine.cutQuestion(session.id, 'system');
  await vi.waitFor(() => expect(tasks[0].stopped).toBe(true));
  engine.setCaptureMode(null);
  const stop = engine.stopAudio('system');
  emit(tasks[0], 'SentenceEnd', { index: 1, result: '如何避免误发？' });
  emit(tasks[0], 'TranscriptionCompleted');
  await expect(cut).rejects.toThrow('暂停');
  await stop;
  expect(questions).toEqual([]);
  expect(session.transcripts[0].text).toBe('如何避免误发？');
  expect(tasks).toHaveLength(1);
  expect(engine.state.asr.system).toBe('idle');
});
