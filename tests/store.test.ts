import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { exportMarkdown, Store } from '../electron/core/store';
import { DEFAULT_PROFILE, DEFAULT_SETTINGS, type InterviewSession } from '../src/shared/types';
import { answerSchema, endpointSchema, profileChangeSchema } from '../src/shared/validation';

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
const config = { ...DEFAULT_SETTINGS, baseUrl: 'https://model.example/v1', asrProvider: 'deepgram' as const };

describe('面试方案', () => {
  const { profileId, ...blank } = DEFAULT_PROFILE;
  const create = { type: 'create', profile: {
    ...blank, profileName: '软件工程师', resume: '软件简历', jobDescription: '软件岗位',
    answerLength: 'short', answerFocus: 'engineering', customPrompt: '只谈软件',
  } } as const;
  const file = () => path.join(directory, 'settings.json');

  it('旧版背景成为默认方案，凭据库离线时切换再重启仍保留各方案与共享密钥', async () => {
    const secrets = { boundLlm: codec.encrypt(JSON.stringify({ endpoint: config.baseUrl, key: 'model-key' })),
      boundAsr: codec.encrypt(JSON.stringify({ provider: 'deepgram', key: 'voice-key' })) };
    const old = { baseUrl: config.baseUrl, asrProvider: 'deepgram', resume: '原简历', jobDescription: '原岗位', answerLanguage: 'en' };
    await writeFile(file(), JSON.stringify({ schemaVersion: 3, settings: old, secrets }));
    const locked = await open(false);
    expect(locked.settings).toMatchObject({ ...old, profileId, profileName: '默认方案' });
    await locked.changeProfile(create);
    expect(locked.settings).toMatchObject(create.profile);
    const second = locked.settings.profileId;
    expect(second).not.toBe(profileId);
    expect(JSON.parse(await readFile(file(), 'utf8')).secrets).toEqual(secrets);
    const store = await open();
    expect(store.settings).toMatchObject({ ...create.profile, profileId: second, llmKeySet: true, asrKeySet: true });
    expect(store.keys).toMatchObject({ llm: 'model-key', asr: 'voice-key' });
    await store.saveSettings({ ...store.settings, model: 'common', profileName: '工程面' });
    await store.changeProfile({ type: 'select', profileId });
    expect(store.settings).toMatchObject({ ...old, model: 'common', customPrompt: '', answerFocus: 'balanced' });
    await store.savePreferences({ answerLanguage: 'zh', autoAnswer: true });
    await store.changeProfile({ type: 'select', profileId: second });
    await store.savePreferences({ answerLanguage: 'en' });
    const reopened = await open();
    expect(reopened.settings).toMatchObject({ ...create.profile, profileName: '工程面', answerLanguage: 'en', autoAnswer: true });
    expect(reopened.keys).toEqual(store.keys);
    await reopened.changeProfile({ type: 'delete', profileId: second });
    expect(reopened.settings).toMatchObject({ ...old, answerLanguage: 'zh', model: 'common', autoAnswer: true });
    expect((await open()).profiles).toEqual([{ profileId, profileName: '默认方案' }]);
    expect(await readFile(file(), 'utf8')).not.toMatch(/软件简历|软件岗位|只谈软件|model-key|voice-key/);
  });

  it('拒绝重复名称、过期表单、非法字段和删除最后一份，写入失败不会提前切换', async () => {
    const store = await open();
    const original = store.settings;
    await expect(store.changeProfile({ type: 'delete', profileId })).rejects.toThrow('至少');
    for (const patch of [{ profileName: '  ' }, { llmApiKey: 'wrong' }, { customPrompt: 'a'.repeat(4001) }, { answerFocus: 'bad' }]) {
      expect(profileChangeSchema.safeParse({ type: 'create', profile: { ...create.profile, ...patch } }).success).toBe(false);
    }
    await store.changeProfile(create);
    await expect(store.changeProfile(create)).rejects.toThrow('已存在');
    await expect(store.saveSettings({ ...store.settings, profileName: ' 默认方案 ' })).rejects.toThrow('已存在');
    await expect(store.saveSettings(original)).rejects.toThrow('已切换');
    await expect(store.changeProfile({ type: 'delete', profileId })).rejects.toThrow('重新确认');
    await expect(store.flush()).resolves.toBeUndefined();
    await mkdir(file() + '.tmp');
    await expect(store.changeProfile({ type: 'select', profileId })).rejects.toThrow();
    expect(store.settings).toMatchObject(create.profile);
    expect((await open()).settings).toEqual(store.settings);
  });
});

describe('模型密钥与服务地址', () => {
  it('读取旧版配置与空密文，再保存时将密钥与地址一并保护', async () => {
    const file = path.join(directory, 'settings.json');
    await writeFile(file, JSON.stringify({ schemaVersion: 1, settings: config, secrets: { llm: codec.encrypt('old-key'), asr: '' } }));
    const store = await open();
    expect(store.keys).toEqual({ llm: 'old-key', asr: '', asrAppKey: '' });
    await store.saveSettings({ ...config, baseUrl: 'https://MODEL.example:443/v1///', asrApiKey: 'voice-key' });
    expect((await open()).keys).toEqual({ llm: 'old-key', asr: 'voice-key', asrAppKey: '' });
    const text = await readFile(file, 'utf8');
    expect(text).not.toMatch(/old-key|voice-key/);
    const data = JSON.parse(text);
    data.settings.baseUrl = 'https://different.example/v1';
    await writeFile(file, JSON.stringify(data));
    expect((await open()).keys).toEqual({ llm: '', asr: 'voice-key', asrAppKey: '' });
  });

  it.each(['https://other.example/v1', 'https://model.example/v2', 'https://model.example:8443/v1'])('新地址 %s 不复用旧密钥', async baseUrl => {
    const store = await open();
    await store.saveSettings({ ...config, llmApiKey: 'original', asrApiKey: 'voice' });
    await store.saveSettings({ ...config, baseUrl });
    expect(store.settings.llmKeySet).toBe(false);
    expect((await open()).keys).toEqual({ llm: '', asr: 'voice', asrAppKey: '' });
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

describe('转写服务凭据', () => {
  const aliyun = { ...DEFAULT_SETTINGS, asrAppKey: 'private-app', asrApiKey: 'temporary-token' };
  const file = () => path.join(directory, 'settings.json');

  it('首次需完整凭据，单独更新 Token 保留 AppKey，清空 Token 同时移除两项', async () => {
    const store = await open();
    expect(store.settings).toMatchObject({ asrProvider: 'aliyun', asrKeySet: false });
    await expect(store.saveSettings({ ...DEFAULT_SETTINGS, asrApiKey: 'token' })).rejects.toThrow(/AppKey/);
    await expect(store.saveSettings({ ...DEFAULT_SETTINGS, asrAppKey: 'app' })).rejects.toThrow(/Token/);
    await expect(store.flush()).resolves.toBeUndefined();
    await store.saveSettings(aliyun);
    expect(store.settings.asrKeySet).toBe(true);
    expect(store.settings).not.toHaveProperty('asrApiKey');
    expect(store.settings).not.toHaveProperty('asrAppKey');
    expect(await readFile(file(), 'utf8')).not.toMatch(/private-app|temporary-token/);
    const reopened = await open();
    expect(reopened.keys).toMatchObject({ asrAppKey: 'private-app', asr: 'temporary-token' });
    expect(reopened.settings.asrKeySet).toBe(true);
    expect(JSON.stringify(reopened.settings)).not.toMatch(/private-app|temporary-token/);
    await expect(reopened.saveSettings({ ...DEFAULT_SETTINGS, asrAppKey: 'other-app' })).rejects.toThrow(/Token/);
    expect(reopened.keys.asrAppKey).toBe('private-app');
    await reopened.saveSettings({ ...DEFAULT_SETTINGS, asrApiKey: 'replacement' });
    await reopened.saveSettings({ ...DEFAULT_SETTINGS, resume: '更新简历' });
    expect((await open()).keys).toMatchObject({ asrAppKey: 'private-app', asr: 'replacement' });
    await reopened.saveSettings({ ...DEFAULT_SETTINGS, asrApiKey: '' });
    expect(reopened.settings.asrKeySet).toBe(false);
    expect((await open()).keys).toMatchObject({ asrAppKey: '', asr: '' });
  });

  it.each([1, 2])('v%d 有旧密钥时沿用 Deepgram，否则默认阿里云', async schemaVersion => {
    const { asrProvider: _provider, ...settings } = config;
    const secrets = schemaVersion === 1
      ? { llm: codec.encrypt('model-key') }
      : { boundLlm: codec.encrypt(JSON.stringify({ endpoint: settings.baseUrl, key: 'model-key' })) };
    const legacy = (asr: string) => JSON.stringify({ schemaVersion, settings, secrets: { ...secrets, asr } });
    await writeFile(file(), legacy(''));
    expect((await open()).settings).toMatchObject({ asrProvider: 'aliyun', asrKeySet: false });
    await writeFile(file(), legacy(codec.encrypt('legacy-voice')));
    expect((await open(false)).settings).toMatchObject({ asrProvider: 'deepgram', asrKeySet: false });
    const store = await open();
    expect(store.settings).toMatchObject({ asrProvider: 'deepgram', asrKeySet: true });
    await store.saveSettings(store.settings);
    expect((await open()).keys).toEqual({ asr: 'legacy-voice', llm: 'model-key', asrAppKey: '' });
    const upgraded = JSON.parse(await readFile(file(), 'utf8'));
    expect(upgraded.secrets.asr).toBeUndefined();
    expect(upgraded.secrets.boundAsr).toBeTruthy();
  });

  it('服务绑定存于密文中，改写明文提供商不能复用阿里云 Token', async () => {
    const store = await open();
    await store.saveSettings(aliyun);
    const data = JSON.parse(await readFile(file(), 'utf8'));
    data.settings.asrProvider = 'deepgram';
    await writeFile(file(), JSON.stringify(data));
    const reopened = await open();
    expect(reopened.settings.asrKeySet).toBe(false);
    expect(reopened.keys).toMatchObject({ asr: '', asrAppKey: '' });
  });

  it('切换自动回答只改开关，系统凭据库暂时不可用时保留原密文', async () => {
    const store = await open();
    await store.saveSettings({ ...aliyun, llmApiKey: 'model-key', resume: '工作经历' });
    const before = JSON.parse(await readFile(file(), 'utf8'));
    const locked = await open(false);
    await locked.savePreferences({ autoAnswer: true });
    expect(locked.keys.llm).toBe('');
    expect(JSON.parse(await readFile(file(), 'utf8'))).toEqual({
      ...before, settings: { ...before.settings, autoAnswer: true },
    });
    const reopened = await open();
    expect(reopened.keys).toEqual(store.keys);
    expect(reopened.settings).toEqual({ ...store.settings, autoAnswer: true });
  });

  it('自动保存只接收普通偏好，拒绝密钥和服务配置，连续写入不覆盖其他字段', async () => {
    const store = await open();
    await store.saveSettings({ ...aliyun, llmApiKey: 'model-key' });
    const before = await readFile(file(), 'utf8');
    for (const extra of [{ llmApiKey: 'new' }, { asrApiKey: 'draft' }, { resume: 'draft' }, { baseUrl: config.baseUrl }]) {
      await expect(store.savePreferences({ answerLanguage: 'en', ...extra })).rejects.toThrow();
    }
    expect(await readFile(file(), 'utf8')).toBe(before);
    await Promise.all([store.savePreferences({ answerLanguage: 'en' }), store.savePreferences({ asrLanguage: 'multi' })]);
    const reopened = await open();
    expect(reopened.settings).toMatchObject({ answerLanguage: 'en', asrLanguage: 'multi' });
    expect(reopened.keys).toEqual(store.keys);
    expect(JSON.parse(await readFile(file(), 'utf8')).secrets).toEqual(JSON.parse(before).secrets);
  });

  it('凭据库不可用时，保存背景或更改另一服务不会误删未触及的密文', async () => {
    const store = await open();
    await store.saveSettings({ ...aliyun, llmApiKey: 'model-key' });
    const locked = await open(false);
    await locked.saveSettings({ ...locked.settings, resume: '新简历' });
    expect((await open()).keys).toEqual(store.keys);
    await locked.saveSettings({ ...locked.settings, llmApiKey: 'temporary-model-key' });
    expect((await open()).keys).toEqual({ ...store.keys, llm: '' });
    expect(await readFile(file(), 'utf8')).not.toContain('temporary-model-key');
  });

  it.each([true, false])('切换服务时清除原凭据，不跨服务复用，系统凭据可用=%s', async encrypted => {
    const store = await open(encrypted);
    await store.saveSettings(aliyun);
    expect(store.settings.asrKeySet).toBe(true);
    expect(await readFile(file(), 'utf8')).not.toMatch(/private-app|temporary-token/);
    expect((await open(encrypted)).settings.asrKeySet).toBe(encrypted);
    await store.saveSettings(config);
    expect(store.keys).toMatchObject({ asr: '', asrAppKey: '' });
    await store.saveSettings({ ...config, asrApiKey: 'deepgram-key' });
    await store.saveSettings(DEFAULT_SETTINGS);
    expect(store.settings.asrKeySet).toBe(false);
    expect(store.keys).toMatchObject({ asr: '', asrAppKey: '' });
    expect((await open()).settings.asrKeySet).toBe(false);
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
