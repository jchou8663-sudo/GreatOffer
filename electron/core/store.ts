import { mkdir, readFile, rename, writeFile, readdir, unlink } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import {
  DEFAULT_SETTINGS, type Settings, type SettingsInput, type Preferences, type InterviewSession, type SessionSummary,
  type InterviewProfile, type ProfileChange, type ProfileRef,
} from '../../src/shared/types';
import { idSchema, modelEndpoint, preferencesSchema, profileChangeSchema, profileRefSchema, profileSchema, settingsSchema } from '../../src/shared/validation';
import { profileNameError } from '../../src/shared/profiles';

export interface SecretCodec { available(): boolean; encrypt(text: string): string; decrypt(text: string): string }

function summary(session: InterviewSession): SessionSummary {
  const { id, title, startedAt, endedAt, demo, profile } = session;
  return { id, title, startedAt, endedAt, demo, profile, answerCount: session.answers.length, favoriteCount: session.favoriteIds?.length };
}

export class Store {
  settings: Settings = { ...DEFAULT_SETTINGS };
  // 沿用旧版 settings 中的当前简历和语言。其他方案单独存放，同一份简历只有一个写入位置。
  private otherProfiles: InterviewProfile[] = [];
  get profiles(): ProfileRef[] {
    return [this.settings, ...this.otherProfiles].map(({ profileId, profileName }) => ({ profileId, profileName }))
      .sort((a, b) => a.profileName.localeCompare(b.profileName, 'zh-CN'));
  }
  keys = { llm: '', asr: '', asrAppKey: '' };
  private writes: Promise<unknown> = Promise.resolve();
  private summaries = new Map<string, SessionSummary>();
  constructor(readonly directory: string, readonly codec: SecretCodec) {}

  async init() {
    await mkdir(path.join(this.directory, 'sessions'), { recursive: true, mode: 0o700 });
    try {
      const data = JSON.parse(await readFile(path.join(this.directory, 'settings.json'), 'utf8'));
      // 旧版只有 Deepgram。即使系统凭据库暂时不可用，也不能将旧密文归到新的默认服务。
      const legacyAsr = (data.schemaVersion == null || data.schemaVersion === 1 || data.schemaVersion === 2)
        && typeof data.secrets?.asr === 'string' && !!data.secrets.asr.trim();
      const parsed = settingsSchema.parse({
        ...DEFAULT_SETTINGS, asrProvider: legacyAsr ? 'deepgram' : DEFAULT_SETTINGS.asrProvider, ...data.settings,
      });
      const { llmApiKey: _llm, asrApiKey: _asr, asrAppKey: _app, ...settings } = parsed;
      this.settings = { ...settings, llmKeySet: false, asrKeySet: false };
      this.otherProfiles = profileSchema.array().parse(data.otherProfiles ?? []);
      const profiles = this.profiles;
      if (new Set(profiles.map(p => p.profileId)).size !== profiles.length ||
          new Set(profiles.map(p => p.profileName)).size !== profiles.length) throw new Error('面试方案重复');
      this.keys = { llm: '', asr: '', asrAppKey: '' };
      if (this.codec.available()) {
        // 首版在无密钥时写入空串，系统凭据库不能解密空数据。
        const decrypt = (value: unknown) => typeof value === 'string' && value.trim() ? this.codec.decrypt(value) : '';
        if (data.schemaVersion === 3) {
          const bindingText = decrypt(data.secrets?.boundAsr);
          if (bindingText) {
            const binding = JSON.parse(bindingText);
            if (binding?.provider === settings.asrProvider && typeof binding.key === 'string' && binding.key) {
              if (settings.asrProvider === 'deepgram') this.keys.asr = binding.key;
              else if (typeof binding.appKey === 'string' && binding.appKey) {
                this.keys.asr = binding.key;
                this.keys.asrAppKey = binding.appKey;
              }
            }
          }
        } else if (legacyAsr && settings.asrProvider === 'deepgram') {
          this.keys.asr = decrypt(data.secrets.asr);
        }
        if (data.schemaVersion === 2 || data.schemaVersion === 3) {
          const bindingText = decrypt(data.secrets?.boundLlm);
          if (bindingText) {
            const binding = JSON.parse(bindingText);
            if (binding?.endpoint === modelEndpoint(settings.baseUrl) && typeof binding.key === 'string') this.keys.llm = binding.key;
          }
        } else if ((data.schemaVersion == null || data.schemaVersion === 1) && data.settings?.baseUrl) {
          // 旧格式仅能依据文件内原地址恢复，下一次保存时升级为加密绑定。
          this.keys.llm = decrypt(data.secrets?.llm);
        }
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw new Error('无法读取本地设置或解密密钥，请检查数据目录与系统凭据存储');
    }
    this.syncKeyFlags();
    await this.indexSessions();
  }

  private syncKeyFlags() {
    this.settings.llmKeySet = !!this.keys.llm;
    this.settings.asrKeySet = !!this.keys.asr && (this.settings.asrProvider === 'deepgram' || !!this.keys.asrAppKey);
  }
  private async currentConfig() {
    try { return JSON.parse(await readFile(path.join(this.directory, 'settings.json'), 'utf8')); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      return { schemaVersion: 3, settings: settingsSchema.parse(this.settings), secrets: {} };
    }
  }
  async savePreferences(input: Preferences) {
    const patch = preferencesSchema.parse(input);
    await this.enqueue(async () => {
      const data = await this.currentConfig();
      data.settings = { ...data.settings, ...patch };
      await this.atomic('settings.json', JSON.stringify(data, null, 2));
      this.settings = { ...this.settings, ...patch };
    });
  }
  async saveSettings(input: SettingsInput) {
    const { llmApiKey, asrApiKey, asrAppKey, ...plain } = settingsSchema.parse(input);
    const invalid = await this.enqueue(async () => {
      if (plain.profileId !== this.settings.profileId) return new Error('面试方案已切换，请重新编辑');
      const nameError = profileNameError(plain.profileName, plain.profileId, this.otherProfiles);
      if (nameError) return new Error(nameError);
      // 在写队列内判断地址，防止连续保存时以过期的服务地址复用密钥。
      const endpoint = modelEndpoint(plain.baseUrl);
      const retained = endpoint === modelEndpoint(this.settings.baseUrl) ? this.keys.llm : '';
      const provider = plain.asrProvider;
      const previous = provider === this.settings.asrProvider ? this.keys : undefined;
      const asr = asrApiKey ?? previous?.asr ?? '';
      // Token 可单独轮换。变更项目时必须同时给出 Token；显式清空 Token 则移除整组凭据。
      const appKey = provider === 'aliyun' && asr ? asrAppKey || previous?.asrAppKey || '' : '';
      if (provider === 'aliyun' && asrApiKey !== '') {
        if (asrAppKey && !asrApiKey) return new Error('填写阿里云 AppKey 时请同时填写 Token');
        if (asr && !appKey) return new Error('请同时填写阿里云 AppKey 和 Token');
      }
      const nextKeys = { llm: llmApiKey ?? retained, asr, asrAppKey: appKey };
      let schemaVersion = 3;
      let secrets;
      if (this.codec.available()) {
        secrets = {
          boundLlm: nextKeys.llm ? this.codec.encrypt(JSON.stringify({ endpoint, key: nextKeys.llm })) : undefined,
          boundAsr: asr ? this.codec.encrypt(JSON.stringify({ provider, key: asr, appKey })) : undefined,
        };
      } else {
        // 凭据库暂时不可用时保留未修改服务的原始密文和格式，避免保存另一组配置时误删。
        const data = await this.currentConfig();
        schemaVersion = data.schemaVersion ?? 1;
        secrets = { ...data.secrets };
        if (llmApiKey !== undefined || endpoint !== modelEndpoint(this.settings.baseUrl)) {
          delete secrets.boundLlm;
          delete secrets.llm;
        }
        if (asrApiKey !== undefined || !previous) {
          delete secrets.boundAsr;
          delete secrets.asr;
        }
      }
      await this.atomic('settings.json', JSON.stringify({ schemaVersion, settings: plain, otherProfiles: this.otherProfiles, secrets }, null, 2));
      this.settings = { ...plain, llmKeySet: false, asrKeySet: false };
      this.keys = nextKeys;
      this.syncKeyFlags();
    });
    // 校验不通过时没有发起磁盘写入，不能让退出时的 flush 报告持久化失败。
    if (invalid) throw invalid;
  }

  profileChangeError(change: ProfileChange) {
    if (change.type === 'create') {
      return profileNameError(change.profile.profileName, '', [this.settings, ...this.otherProfiles]);
    } else if (change.type === 'select') {
      if (!this.otherProfiles.some(p => p.profileId === change.profileId)) return '请选择其他已保存的面试方案';
    } else {
      if (change.profileId !== this.settings.profileId) return '当前面试方案已变更，请重新确认删除';
      if (!this.otherProfiles.length) return '至少需要保留一个面试方案';
    }
  }
  async changeProfile(input: ProfileChange) {
    const change = profileChangeSchema.parse(input);
    const invalid = await this.enqueue(async () => {
      const message = this.profileChangeError(change);
      if (message) return new Error(message);
      const current = profileSchema.parse(this.settings);
      const next = change.type === 'create' ? { ...change.profile, profileId: randomUUID() }
        : change.type === 'select' ? this.otherProfiles.find(p => p.profileId === change.profileId)!
        : this.otherProfiles[0];
      const remaining = this.otherProfiles.filter(p => p.profileId !== next.profileId);
      // 删除当前方案时回到上一次使用的方案。
      if (change.type !== 'delete') remaining.unshift(current);
      // 一次原子写入交换两个方案。原样保留服务绑定密文，包括凭据库暂不可用的情况。
      const data = await this.currentConfig();
      data.settings = { ...data.settings, ...next };
      data.otherProfiles = remaining;
      await this.atomic('settings.json', JSON.stringify(data, null, 2));
      this.settings = { ...this.settings, ...next };
      this.otherProfiles = remaining;
    });
    if (invalid) throw invalid;
  }

  private enqueue<T>(action: () => Promise<T>) {
    const write = this.writes.catch(() => {}).then(action);
    this.writes = write;
    return write;
  }
  private async atomic(file: string, body: string) {
    const target = path.join(this.directory, file);
    const temp = `${target}.tmp`;
    await writeFile(temp, body, { mode: 0o600 });
    await rename(temp, target);
  }
  async saveSession(session: InterviewSession) {
    const id = idSchema.parse(session.id);
    // 生成内容可能继续增长。摘要和文件必须取自同一时刻，写入成功后再更新索引。
    const item = summary(session);
    const body = JSON.stringify(session);
    await this.enqueue(async () => {
      await this.atomic(`sessions/${id}.json`, body);
      this.summaries.set(id, item);
    });
  }
  async getSession(id: string): Promise<InterviewSession> {
    const data: InterviewSession = JSON.parse(await readFile(path.join(this.directory, 'sessions', `${idSchema.parse(id)}.json`), 'utf8'));
    if (data?.id !== id || typeof data.title !== 'string' || !Number.isFinite(data.startedAt) ||
        (data.endedAt != null && !Number.isFinite(data.endedAt)) ||
        !Array.isArray(data.transcripts) || !data.transcripts.every(t => typeof t?.text === 'string') ||
        !Array.isArray(data.answers) || !data.answers.every(a => typeof a?.text === 'string' && typeof a.question === 'string')) {
      throw new Error('会话文件格式不正确');
    }
    if (data.favoriteIds !== undefined) {
      const ids = new Set(Array.isArray(data.favoriteIds) ? data.favoriteIds : []);
      data.favoriteIds = data.answers.filter(a => ids.has(a.id)).map(a => a.id);
    }
    if (data.profile !== undefined) data.profile = profileRefSchema.parse(data.profile);
    return data;
  }
  private async indexSessions() {
    this.summaries.clear();
    const files = (await readdir(path.join(this.directory, 'sessions'))).filter(x => /^[\da-f-]{36}\.json$/i.test(x));
    // 仅启动时分批扫描，单条记录损坏不影响其他记录。正文按需从文件读取。
    for (let i = 0; i < files.length; i += 8) {
      await Promise.all(files.slice(i, i + 8).map(async file => {
        try {
          const item = summary(await this.getSession(file.slice(0, -5)));
          this.summaries.set(item.id, item);
        } catch { /* 忽略损坏或已被删除的文件，保留原文件供恢复。 */ }
      }));
    }
  }
  async listSessions(): Promise<SessionSummary[]> {
    return Array.from(this.summaries.values(), item => ({ ...item })).sort((a, b) => b.startedAt - a.startedAt);
  }
  async deleteSession(id: string) {
    idSchema.parse(id);
    await this.enqueue(async () => {
      try { await unlink(path.join(this.directory, 'sessions', `${id}.json`)); }
      catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
      this.summaries.delete(id);
    });
  }
  async flush() { await this.writes; }
}

export function exportMarkdown(session: InterviewSession): string {
  const lines = [`# ${session.title}`, '', `开始时间：${new Date(session.startedAt).toLocaleString('zh-CN')}`,
    ...(session.profile ? ['', `面试方案：${session.profile.profileName}`] : []),
    session.demo ? '\n> 演示会话，内容为预置示例。' : '', '', '## 对话转写', ''];
  for (const t of session.transcripts) lines.push(`**${t.external ? '外部麦克风' : t.source === 'mic' ? '我' : '对方'} · ${new Date(t.at).toLocaleTimeString('zh-CN')}**`, '', t.text, '');
  lines.push('## 参考回答', '');
  for (const a of session.answers) {
    lines.push(`### ${a.question}`, '', a.hasImage ? '（包含截图问题；截图未保存到会话文件）' : '', a.text || '（未生成内容）', '', `状态：${a.status}${a.error ? `，${a.error}` : ''}`, '');
    if (a.metrics) {
      const m = a.metrics;
      const stages = [['转写', m.asrMs], ['排队', m.queueMs], ['模型首字', m.firstTokenMs], ['生成总耗时', m.totalMs], ['手动到首字', m.manualFirstMs], ['词尾到首字', m.endToFirstMs]] as const;
      const times = stages.filter(([, value]) => Number.isFinite(value)).map(([name, value]) => `${name} ${value} ms`);
      if (times.length) lines.push(times.join(' · '), '');
    }
  }
  return lines.join('\n');
}
