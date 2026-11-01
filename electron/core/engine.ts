import { randomUUID } from 'node:crypto';
import { type AnswerRequest, type AudioSource, type Snapshot, type SettingsInput, emptySnapshot } from '../../src/shared/types';
import { createDemoSession } from '../../src/shared/demo';
import { DeepgramConnection } from './asr';
import { isQuestion, streamAnswer } from './llm';
import { Store } from './store';

export class Engine {
  state: Snapshot = emptySnapshot();
  private channels = new Map<AudioSource, DeepgramConnection>();
  private pending = { system: '', mic: '' };
  private generation?: AbortController;
  private generationTask?: Promise<void>;
  private queuedQuestion?: string;
  private saveTimer?: ReturnType<typeof setTimeout>;
  private publishTimer?: ReturnType<typeof setTimeout>;
  private transitioning = false;
  private answerSequence = 0;
  constructor(readonly store: Store, private publish: (state: Snapshot) => void, private generate = streamAnswer) {}

  async init(platform: string, version: string) {
    await this.store.init();
    this.state.platform = platform;
    this.state.version = version;
    this.state.secretStorage = this.store.codec.available() ? 'encrypted' : 'memory';
    this.state.settings = { ...this.store.settings };
    this.state.history = await this.store.listSessions();
    this.emit();
  }
  emit() { this.publish({ ...this.state }); }
  notify(message: string) { this.state.notice = message; this.emit(); }
  async saveSettings(input: SettingsInput) {
    await this.store.saveSettings(input);
    this.state.settings = { ...this.store.settings };
    this.emit();
    return this.state;
  }
  private scheduleSave() {
    clearTimeout(this.saveTimer);
    this.saveTimer = setTimeout(() => { void this.persist().catch(() => this.notify('会话保存失败，请检查磁盘空间与目录权限')); }, 500);
  }
  async persist() {
    clearTimeout(this.saveTimer);
    if (this.state.session) {
      await this.store.saveSession(this.state.session);
      this.state.history = await this.store.listSessions();
      this.emit();
    }
  }
  private async transition(action: () => Promise<void>) {
    if (this.transitioning) throw new Error('正在切换会话，请稍候');
    this.transitioning = true;
    try { await action(); } finally { this.transitioning = false; }
  }
  async newSession() {
    await this.transition(async () => {
      await this.endSession();
      this.state.session = { id: randomUUID(), title: '新的面试练习', startedAt: Date.now(), transcripts: [], answers: [] };
      this.state.notice = null;
      this.pending = { system: '', mic: '' };
      await this.persist(); this.emit();
    });
  }
  async endSession() {
    this.queuedQuestion = undefined;
    await this.cancelAnswer();
    await Promise.all((['system', 'mic'] as const).map(source => this.stopAudio(source)));
    if (this.state.session && !this.state.session.endedAt) this.state.session.endedAt = Date.now();
    await this.persist(); this.emit();
  }
  async openSession(id: string) {
    await this.transition(async () => {
      await this.endSession();
      const session = await this.store.getSession(id);
      session.endedAt ??= Date.now();
      session.answers.forEach(a => { if (a.status === 'streaming') a.status = 'cancelled'; });
      this.state.session = session; this.emit();
    });
  }
  async deleteSession(id: string) {
    await this.transition(async () => {
      if (this.state.session?.id === id) { await this.endSession(); this.state.session = null; }
      await this.store.deleteSession(id);
      this.state.history = await this.store.listSessions(); this.emit();
    });
  }
  async demo() {
    await this.transition(async () => {
      await this.endSession();
      this.state.session = createDemoSession();
      await this.persist(); this.emit();
    });
  }
  async startAudio(source: AudioSource) {
    if (this.transitioning) throw new Error('正在切换会话');
    if (!this.state.session || this.state.session.endedAt) throw new Error('请先新建会话');
    if (!this.store.keys.asr) throw new Error('请先在设置中填写 Deepgram 密钥');
    if (this.channels.has(source)) throw new Error('该音频源已经在采集');
    this.state.asr[source] = 'connecting'; this.emit();
    const channel = new DeepgramConnection(result => {
      if (this.channels.get(source) !== channel) return;
      if (result.final) {
        this.state.interim[source] = '';
        if (result.text.trim() && this.state.session && !this.state.session.endedAt) {
          this.state.session.transcripts.push({ id: randomUUID(), text: result.text.trim(), source, at: Date.now() });
          this.state.session.transcripts = this.state.session.transcripts.slice(-3000);
          this.pending[source] = `${this.pending[source]} ${result.text}`.trim().slice(-8000);
          this.scheduleSave();
        }
      } else this.state.interim[source] = result.text;
      if (result.speechFinal) {
        const question = this.pending[source]; this.pending[source] = '';
        const preferredSource = this.channels.has('system') ? 'system' : 'mic';
        if (this.state.settings.autoAnswer && !this.transitioning && source === preferredSource && isQuestion(question) && this.state.asr[source] === 'listening') {
          if (this.generation) this.queuedQuestion = question;
          else void this.answer({ question }).catch(error => this.notify(error.message));
        }
      }
      this.emit();
    }, message => {
      if (this.channels.get(source) !== channel) return;
      this.state.asr[source] = 'error'; this.state.interim[source] = '';
      this.notify(message);
    });
    this.channels.set(source, channel);
    try {
      await channel.start(this.store.keys.asr, this.state.settings.asrModel, this.state.settings.asrLanguage);
      if (this.channels.get(source) === channel) this.state.asr[source] = 'listening';
    } catch (error) {
      if (this.channels.get(source) === channel) { this.channels.delete(source); this.state.asr[source] = 'error'; }
      await channel.stop(); throw error;
    } finally { this.emit(); }
  }
  sendAudio(source: AudioSource, data: ArrayBuffer) { this.channels.get(source)?.send(data); }
  async stopAudio(source: AudioSource) {
    const channel = this.channels.get(source);
    this.state.asr[source] = 'idle';
    // Keep the channel until CloseStream drains the last finalized transcript.
    await channel?.stop();
    if (this.channels.get(source) === channel) this.channels.delete(source);
    this.state.interim[source] = ''; this.pending[source] = ''; this.emit();
  }
  async answer(request: AnswerRequest) {
    if (this.transitioning) throw new Error('正在切换会话');
    const session = this.state.session;
    if (!session || session.endedAt) throw new Error('请先新建会话再提问');
    if (!this.store.keys.llm) throw new Error('请先在设置中填写模型 API 密钥');
    const sequence = ++this.answerSequence;
    this.queuedQuestion = undefined;
    this.generation?.abort();
    await this.generationTask;
    if (sequence !== this.answerSequence || this.state.session !== session || session.endedAt) return;
    const controller = this.generation = new AbortController();
    const answer = { id: randomUUID(), question: request.question || '分析截图中的问题', text: '', at: Date.now(), status: 'streaming' as const, hasImage: !!request.image };
    session.answers.push(answer);
    session.answers = session.answers.slice(-300);
    if (session.title === '新的面试练习') session.title = answer.question.slice(0, 36);
    this.emit(); this.scheduleSave();
    this.generationTask = (async () => {
      try {
        await this.generate({ ...this.state.settings }, this.store.keys.llm, session, request, controller.signal, chunk => {
          if (controller.signal.aborted) return;
          answer.text += chunk;
          if (!this.publishTimer) this.publishTimer = setTimeout(() => { this.publishTimer = undefined; this.emit(); }, 40);
        });
        Object.assign(answer, { status: controller.signal.aborted ? 'cancelled' : 'complete' });
      } catch (error) {
        const aborted = controller.signal.aborted;
        Object.assign(answer, { status: aborted ? 'cancelled' : 'error', error: aborted ? undefined : friendlyError(error) });
      } finally {
        clearTimeout(this.publishTimer); this.publishTimer = undefined;
        if (this.generation === controller) this.generation = undefined;
        this.emit(); this.scheduleSave();
        const queued = this.queuedQuestion; this.queuedQuestion = undefined;
        if (queued && this.state.settings.autoAnswer && !controller.signal.aborted && !this.transitioning && !session.endedAt) void this.answer({ question: queued }).catch(error => this.notify(error.message));
      }
    })();
  }
  async cancelAnswer() {
    this.answerSequence++;
    this.queuedQuestion = undefined;
    this.generation?.abort();
    await this.generationTask;
  }
  async shutdown() { await this.endSession(); await this.store.flush(); }
}

export function friendlyError(error: unknown): string {
  if (error instanceof Error) {
    if (error.name === 'TimeoutError') return '模型响应超时，请重试';
    if (/fetch failed|network|ECONN|ENOTFOUND/i.test(error.message)) return '网络连接失败，请检查服务地址、网络或代理';
    return error.message.slice(0, 300);
  }
  return '操作未完成，请重试';
}
