import { mkdir, readFile, rename, writeFile, readdir, unlink } from 'node:fs/promises';
import path from 'node:path';
import { DEFAULT_SETTINGS, type Settings, type SettingsInput, type InterviewSession, type SessionSummary } from '../../src/shared/types';
import { idSchema, settingsSchema } from '../../src/shared/validation';

export interface SecretCodec { available(): boolean; encrypt(text: string): string; decrypt(text: string): string }
export class Store {
  settings: Settings = { ...DEFAULT_SETTINGS };
  keys = { llm: '', asr: '' };
  private writes: Promise<unknown> = Promise.resolve();
  constructor(readonly directory: string, readonly codec: SecretCodec) {}

  async init() {
    await mkdir(path.join(this.directory, 'sessions'), { recursive: true, mode: 0o700 });
    try {
      const data = JSON.parse(await readFile(path.join(this.directory, 'settings.json'), 'utf8'));
      const parsed = settingsSchema.parse({ ...DEFAULT_SETTINGS, ...data.settings });
      const { llmApiKey: _llm, asrApiKey: _asr, ...settings } = parsed;
      this.settings = { ...settings, llmKeySet: false, asrKeySet: false };
      if (this.codec.available()) {
        for (const kind of ['llm', 'asr'] as const) {
          if (typeof data.secrets?.[kind] === 'string') this.keys[kind] = this.codec.decrypt(data.secrets[kind]);
        }
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw new Error('无法读取本地设置或解密密钥，请检查数据目录与系统凭据存储');
    }
    this.syncKeyFlags();
  }

  private syncKeyFlags() { this.settings.llmKeySet = !!this.keys.llm; this.settings.asrKeySet = !!this.keys.asr; }
  async saveSettings(input: SettingsInput) {
    const { llmApiKey, asrApiKey, ...plain } = settingsSchema.parse(input);
    const nextKeys = { llm: llmApiKey ?? this.keys.llm, asr: asrApiKey ?? this.keys.asr };
    const secrets = this.codec.available() ? {
      llm: nextKeys.llm ? this.codec.encrypt(nextKeys.llm) : '',
      asr: nextKeys.asr ? this.codec.encrypt(nextKeys.asr) : '',
    } : {};
    await this.atomic('settings.json', { schemaVersion: 1, settings: plain, secrets });
    this.settings = { ...plain, llmKeySet: false, asrKeySet: false };
    this.keys = nextKeys;
    this.syncKeyFlags();
  }

  private atomic(file: string, data: unknown) {
    const body = JSON.stringify(data, null, 2);
    const write = this.writes.catch(() => {}).then(async () => {
      const target = path.join(this.directory, file);
      const temp = `${target}.tmp`;
      await writeFile(temp, body, { mode: 0o600 });
      await rename(temp, target);
    });
    this.writes = write;
    return write;
  }
  async saveSession(session: InterviewSession) { await this.atomic(`sessions/${idSchema.parse(session.id)}.json`, session); }
  async getSession(id: string): Promise<InterviewSession> {
    const data = JSON.parse(await readFile(path.join(this.directory, 'sessions', `${idSchema.parse(id)}.json`), 'utf8'));
    if (data.id !== id || !Array.isArray(data.transcripts) || !Array.isArray(data.answers)) throw new Error('会话文件格式不正确');
    return data;
  }
  async listSessions(): Promise<SessionSummary[]> {
    const files = await readdir(path.join(this.directory, 'sessions'));
    const results = await Promise.all(files.filter(x => /^[\da-f-]{36}\.json$/.test(x)).map(async file => {
      try {
        const s = await this.getSession(file.slice(0, -5));
        return { id: s.id, title: s.title, startedAt: s.startedAt, endedAt: s.endedAt, answerCount: s.answers.length, demo: s.demo };
      } catch { return null; }
    }));
    return results.filter((x): x is NonNullable<typeof x> => !!x).sort((a, b) => b.startedAt - a.startedAt);
  }
  async deleteSession(id: string) {
    await this.writes.catch(() => {});
    await unlink(path.join(this.directory, 'sessions', `${idSchema.parse(id)}.json`));
  }
  async flush() { await this.writes; }
}

export function exportMarkdown(session: InterviewSession): string {
  const lines = [`# ${session.title}`, '', `开始时间：${new Date(session.startedAt).toLocaleString('zh-CN')}`, session.demo ? '\n> 演示会话，内容为预置示例。' : '', '', '## 对话转写', ''];
  for (const t of session.transcripts) lines.push(`**${t.source === 'mic' ? '我' : '对方'} · ${new Date(t.at).toLocaleTimeString('zh-CN')}**`, '', t.text, '');
  lines.push('## 参考回答', '');
  for (const a of session.answers) lines.push(`### ${a.question}`, '', a.hasImage ? '（包含截图问题；截图未保存到会话文件）' : '', a.text || '（未生成内容）', '', `状态：${a.status}${a.error ? `，${a.error}` : ''}`, '');
  return lines.join('\n');
}
