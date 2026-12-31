import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { exportMarkdown, Store } from '../electron/core/store';
import { DEFAULT_SETTINGS, type InterviewSession } from '../src/shared/types';
import { answerSchema, endpointSchema } from '../src/shared/validation';

let directory: string;
const codec = {
  available: () => true,
  encrypt: (value: string) => Buffer.from(value).toString('base64'),
  decrypt(value: string) {
    if (!value) throw new Error('空密文');
    return Buffer.from(value, 'base64').toString();
  },
};
beforeEach(async () => { directory = await mkdtemp(path.join(tmpdir(), 'workbench-store-')); });
afterEach(async () => { await rm(directory, { recursive: true, force: true }); });
async function open(encrypted = true) {
  const store = new Store(directory, { ...codec, available: () => encrypted });
  await store.init();
  return store;
}
const config = { ...DEFAULT_SETTINGS, baseUrl: 'https://model.example/v1' };

describe('模型密钥与服务地址', () => {
  it('读取旧版配置与空密文，再保存时将密钥与地址一并保护', async () => {
    const file = path.join(directory, 'settings.json');
    await writeFile(file, JSON.stringify({ schemaVersion: 1, settings: config, secrets: { llm: codec.encrypt('old-key'), asr: '' } }));
    const store = await open();
    expect(store.keys).toEqual({ llm: 'old-key', asr: '' });
    await store.saveSettings({ ...config, baseUrl: 'https://MODEL.example:443/v1///', asrApiKey: 'voice-key' });
    expect((await open()).keys).toEqual({ llm: 'old-key', asr: 'voice-key' });
    const text = await readFile(file, 'utf8');
    expect(text).not.toMatch(/old-key|voice-key/);
    const data = JSON.parse(text);
    data.settings.baseUrl = 'https://different.example/v1';
    await writeFile(file, JSON.stringify(data));
    expect((await open()).keys).toEqual({ llm: '', asr: 'voice-key' });
  });

  it.each(['https://other.example/v1', 'https://model.example/v2', 'https://model.example:8443/v1'])('新地址 %s 不复用旧密钥', async baseUrl => {
    const store = await open();
    await store.saveSettings({ ...config, llmApiKey: 'original', asrApiKey: 'voice' });
    await store.saveSettings({ ...config, baseUrl });
    expect(store.settings.llmKeySet).toBe(false);
    expect((await open()).keys).toEqual({ llm: '', asr: 'voice' });
    await store.saveSettings(config);
    expect(store.keys.llm).toBe('');
  });

  it('连续保存按写入顺序继承同一地址的新密钥，内存模式也隔离地址', async () => {
    const store = await open(false);
    const another = { ...config, baseUrl: 'https://model.example/v3' };
    await store.saveSettings({ ...config, llmApiKey: 'first' });
    await Promise.all([store.saveSettings({ ...another, llmApiKey: 'second' }), store.saveSettings(another)]);
    expect(store.keys.llm).toBe('second');
    await store.saveSettings(config);
    expect(store.keys.llm).toBe('');
    expect((await open()).keys.llm).toBe('');
  });

  it('校验无效地址时返回字段错误', () => {
    for (const value of ['https://', 'not a URL', 'https://host/v1?', 'https://host/v1#']) {
      expect(endpointSchema.safeParse(value).success).toBe(false);
    }
  });
});

const sample = (startedAt: number): InterviewSession => ({
  id: randomUUID(), title: '面试练习', startedAt, transcripts: [], answers: [],
});

describe('会话摘要与导出', () => {
  it('启动时跳过受损记录，后续保存和列举不重复读取历史正文', async () => {
    const original = await open();
    const old = sample(1), current = sample(2);
    await original.saveSession(old);
    await original.saveSession(current);
    const broken = sample(3);
    await writeFile(path.join(directory, 'sessions', `${broken.id}.json`), JSON.stringify({ ...broken, transcripts: [null] }));
    await writeFile(path.join(directory, 'sessions', `${randomUUID()}.json`), '{');
    const store = await open();
    const read = vi.spyOn(store, 'getSession');
    const list = await store.listSessions();
    expect(list.map(item => item.id)).toEqual([current.id, old.id]);
    list[1].title = '外部修改';
    const saving = store.saveSession(current);
    current.answers.push({ id: randomUUID(), at: 4, status: 'complete', question: '问题', text: '回答' });
    await saving;
    expect((await store.listSessions())[0].answerCount).toBe(0);
    await store.saveSession({ ...current, title: '新标题' });
    expect(await store.listSessions()).toMatchObject([{ title: '新标题', answerCount: 1 }, { title: old.title }]);
    await store.deleteSession(old.id);
    expect(await store.listSessions()).toHaveLength(1);
    expect(read).not.toHaveBeenCalled();
    await expect((await open()).listSessions()).resolves.toMatchObject([{ title: '新标题' }]);
  });

  it('失败的写入不会提前更新索引，后续删除与写入仍严格排队', async () => {
    const store = await open();
    const item = sample(1);
    await store.saveSession(item);
    const blocker = path.join(directory, 'sessions', `${item.id}.json.tmp`);
    await mkdir(blocker);
    await expect(store.saveSession({ ...item, title: '未写入' })).rejects.toThrow();
    expect((await store.listSessions())[0].title).toBe(item.title);
    await rm(blocker, { recursive: true });
    await Promise.all([store.saveSession(item), store.deleteSession(item.id), store.saveSession({ ...item, title: '最新' })]);
    await store.flush();
    expect((await store.getSession(item.id)).title).toBe('最新');
    expect((await store.listSessions())[0].title).toBe('最新');
  });

  it('导出截断回答与实际采集的耗时，保留零值', () => {
    const item = sample(1);
    item.answers.push({ id: randomUUID(), question: '问题', at: 2, status: 'truncated', text: '部分回答', metrics: { queueMs: 0, firstTokenMs: 180 } });
    const markdown = exportMarkdown(item);
    expect(markdown).toContain('truncated');
    expect(markdown).toContain('排队 0 ms · 模型首字 180 ms');
    expect(markdown).not.toContain('undefined');
  });

  it('允许纯选段请求，拒绝非法标识、空选段和超限请求', () => {
    const input = { sessionId: randomUUID(), question: '', transcriptIds: [randomUUID()] };
    expect(answerSchema.safeParse(input).success).toBe(true);
    for (const transcriptIds of [[], ['bad'], Array.from({ length: 101 }, () => randomUUID())]) {
      expect(answerSchema.safeParse({ ...input, transcriptIds }).success).toBe(false);
    }
    expect(answerSchema.safeParse({ ...input, sessionId: 'bad' }).success).toBe(false);
  });
});
