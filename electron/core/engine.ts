import { randomUUID } from 'node:crypto';
import {
  ANSWER_LIMIT, TRANSCRIPT_LIMIT, emptySnapshot, type Answer, type AnswerRequest, type AudioSource,
  type CaptureMode, type InterviewSession, type PendingQuestion, type Snapshot, type SettingsInput, type Preferences,
  type InterviewProfile, type ProfileChange,
} from '../../src/shared/types';
import { modelEndpoint, profileRefSchema, profileSchema } from '../../src/shared/validation';
import { createDemoSession } from '../../src/shared/demo';
import { createASR, type ASRConnection, type ASRResult } from './asr';
import { QuestionDetector } from './questions';
import { streamAnswer, TruncatedAnswerError } from './llm';
import { Store } from './store';

export class Engine {
  state: Snapshot = emptySnapshot();
  private channels = new Map<AudioSource, ASRConnection>();
  private switchingASR = false;
  private detectors = { system: new QuestionDetector(), mic: new QuestionDetector() };
  private lastTranscript: Partial<Record<AudioSource, { transcriptId: string; confirmedAt: number; speechEnd?: number }>> = {};
  private generation?: AbortController;
  private generationTask?: Promise<void>;
  private saveTimer?: ReturnType<typeof setTimeout>;
  private publishTimer?: ReturnType<typeof setTimeout>;
  private transitioning?: Promise<void>;
  private sessionProfile?: InterviewProfile;
  private metadataEdit?: Promise<InterviewSession>;
  private answerSequence = 0;
  private manualPending = false;
  private cutting?: AudioSource;
  private pausedMode: CaptureMode | null = null;

  constructor(readonly store: Store, private publish: (state: Snapshot) => void, private generate = streamAnswer,
    private asrEndpoint?: string) {}

  async init(platform: string, version: string) {
    await this.store.init();
    this.state.platform = platform;
    this.state.version = version;
    this.state.secretStorage = this.store.codec.available() ? 'encrypted' : 'memory';
    this.state.settings = { ...this.store.settings };
    this.state.profiles = this.store.profiles;
    this.state.history = await this.store.listSessions();
    this.emit();
  }
  emit() { this.state.revision++; this.publish({ ...this.state }); }
  notify(message: string) { this.state.notice = message; this.emit(); }

  async setAutoAnswer(enabled: boolean) {
    await this.savePreferences({ autoAnswer: enabled });
  }
  async savePreferences(patch: Preferences) {
    await this.store.savePreferences(patch);
    this.state.settings = { ...this.store.settings };
    if (patch.autoAnswer === false) this.clearAutomaticQueue();
    this.emit();
  }
  async saveSettings(input: SettingsInput) {
    const oldEndpoint = modelEndpoint(this.state.settings.baseUrl);
    // 避免两路音频因切换服务或重连而流向不同提供商。
    if (this.switchingASR) throw new Error('正在切换转写服务，请稍候');
    const switching = input.asrProvider !== this.state.settings.asrProvider;
    if (switching && (this.state.captureMode || this.channels.size)) throw new Error('请先暂停采集再切换转写服务');
    if (switching) this.switchingASR = true;
    try { await this.store.saveSettings(input); }
    finally { if (switching) this.switchingASR = false; }
    this.state.settings = { ...this.store.settings };
    this.state.profiles = this.store.profiles;
    if (oldEndpoint !== modelEndpoint(input.baseUrl) || !this.store.keys.llm) {
      this.detectors[this.preferred].cancelWait();
      this.state.queue = [];
      this.state.queuePaused = false;
    } else if (!input.autoAnswer) this.clearAutomaticQueue();
    this.emit();
    return this.state;
  }
  private scheduleSave() {
    // 连续讲话时也需要定期落盘，不能被下一段文字不断推迟。
    if (this.saveTimer) return;
    this.saveTimer = setTimeout(() => { void this.persist().catch(() => this.notify('会话保存失败，请检查磁盘空间与目录权限')); }, 500);
  }
  async persist() {
    clearTimeout(this.saveTimer);
    this.saveTimer = undefined;
    // 存盘前等标题与收藏落定，再读取最新转写，避免用旧元数据覆盖刚完成的修改。
    if (this.metadataEdit) await this.metadataEdit.catch(() => {});
    if (this.state.session) {
      await this.store.saveSession(this.state.session);
      this.state.history = await this.store.listSessions();
      this.emit();
    }
  }
  private async transition(action: () => Promise<void>) {
    if (this.transitioning) throw new Error('正在切换会话，请稍候');
    this.transitioning = Promise.resolve(this.metadataEdit).catch(() => {}).then(action);
    try { await this.transitioning; } finally { this.transitioning = undefined; this.pump(); }
  }
  async newSession() {
    await this.transition(async () => {
      await this.finish();
      await this.beginSession();
    });
  }
  private async beginSession() {
    // 本场答题始终使用开场时的简历和风格。历史只保留当时的标识和名称，不再复制简历正文。
    const profile = profileSchema.parse(this.store.settings);
    const session: InterviewSession = {
      id: randomUUID(), title: '新的面试练习', startedAt: Date.now(), transcripts: [], answers: [],
      profile: profileRefSchema.parse(profile),
    };
    await this.store.saveSession(session);
    this.state.history = await this.store.listSessions();
    this.sessionProfile = profile;
    this.state.session = session;
    this.state.notice = null;
    this.emit();
  }
  async changeProfile(change: ProfileChange, sessionId?: string) {
    await this.transition(async () => {
      const active = this.state.session && !this.state.session.endedAt ? this.state.session : null;
      if (active?.id !== sessionId) throw new Error('当前会话已变更，请重新确认切换面试方案');
      const error = this.store.profileChangeError(change);
      if (error) throw new Error(error);
      // 沿用正常结束流程，先取消生成、清空队列、排空音频并落盘，再为新方案开场。
      if (active) await this.finish();
      await this.store.changeProfile(change);
      this.state.settings = { ...this.store.settings };
      this.state.profiles = this.store.profiles;
      if (!active) return this.emit();
      // 方案已经提交。新会话落盘失败时保留已结束的旧会话，不能诱导界面重复创建或删除方案。
      try { await this.beginSession(); }
      catch { this.notify('面试方案已切换，但新练习保存失败。请检查磁盘空间和目录权限后新建练习。'); }
    });
  }
  async endSession() { await this.transition(() => this.finish()); }
  private async finish() {
    this.detectors[this.preferred].cancelWait();
    this.state.captureMode = this.pausedMode = null;
    this.state.queue = [];
    this.state.queuePaused = false;
    await this.cancelAnswer();
    await Promise.all((['system', 'mic'] as const).map(source => this.stopAudio(source)));
    this.state.audioErrors = { system: '', mic: '' };
    if (this.state.session && !this.state.session.endedAt) {
      const session = this.state.session;
      session.endedAt = Date.now();
      try { await this.persist(); }
      catch (error) {
        // 结束标记只有成功落盘后才生效，保留当前会话，允许修复磁盘后重试。
        delete session.endedAt;
        this.emit();
        throw error;
      }
    }
    this.sessionProfile = undefined;
    this.emit();
  }
  async openSession(id: string) {
    if (this.state.session?.id === id) return;
    await this.transition(async () => {
      // 历史损坏时不要提前结束当前会话。
      const session = await this.store.getSession(id);
      await this.finish();
      session.endedAt ??= Date.now();
      session.answers.forEach(a => { if (a.status === 'streaming') a.status = 'cancelled'; });
      this.state.session = session; this.emit();
    });
  }
  async deleteSession(id: string) {
    await this.transition(async () => {
      if (this.state.session?.id === id) { await this.finish(); this.state.session = null; }
      await this.store.deleteSession(id);
      this.state.history = await this.store.listSessions(); this.emit();
    });
  }
  async reviewAnswers(id: string) {
    const { answers, favoriteIds } = this.state.session?.id === id ? this.state.session : await this.store.getSession(id);
    return { answers, favoriteIds };
  }
  private async editMetadata(id: string, edit: (session: InterviewSession) => Partial<Pick<InterviewSession, 'title' | 'favoriteIds'>>) {
    if (this.transitioning || this.metadataEdit) throw new Error('正在更新会话，请稍后重试');
    this.metadataEdit = (async () => {
      const session = this.state.session?.id === id ? this.state.session : await this.store.getSession(id);
      const changes = edit(session);
      await this.store.saveSession({ ...session, ...changes });
      // 保持会话对象身份和新到达的转写、流式片段，旧问题的收藏单独增量同步。
      Object.assign(session, changes);
      this.state.history = await this.store.listSessions();
      this.emit();
      return session;
    })();
    try { return await this.metadataEdit; }
    finally { this.metadataEdit = undefined; }
  }
  async renameSession(id: string, title: string) {
    await this.editMetadata(id, () => ({ title }));
  }
  async favoriteAnswer(id: string, answerId: string, favorite: boolean) {
    const updated = await this.editMetadata(id, session => {
      if (!session.answers.some(a => a.id === answerId)) throw new Error('这道题已不在会话中，请刷新后重试');
      const ids = new Set(session.favoriteIds);
      if (favorite) ids.add(answerId);
      else ids.delete(answerId);
      return { favoriteIds: [...ids] };
    });
    return updated.favoriteIds ?? [];
  }
  async demo() {
    await this.transition(async () => {
      await this.finish();
      this.state.session = createDemoSession();
      await this.persist();
    });
  }

  private active(id?: string) {
    if (this.transitioning) throw new Error('正在切换会话');
    const session = this.state.session;
    if (!session || session.endedAt || session.demo) throw new Error('请先新建会话');
    if (id && session.id !== id) throw new Error('会话已切换，请重新选择问题');
    return session;
  }
  private get preferred(): AudioSource {
    return this.state.captureMode === 'mic' ? 'mic' : 'system';
  }
  setCaptureMode(mode: CaptureMode | null) {
    if (mode) {
      this.active();
      if (this.switchingASR) throw new Error('正在切换转写服务，请稍候');
      if (this.state.captureMode && mode !== this.state.captureMode) throw new Error('切换模式前请先暂停采集');
      if (this.pausedMode !== mode) this.clearAutomaticQueue();
      this.pausedMode = mode;
    }
    if (!mode) this.detectors[this.preferred].cancelWait();
    this.state.captureMode = mode;
    this.emit();
  }
  private receive(source: AudioSource, result: ASRResult) {
    const session = this.state.session;
    if (!session || session.endedAt) return;
    const at = Date.now();
    const text = result.final ? result.text.trim() : '';
    this.state.interim[source] = result.final ? '' : result.text;
    if (text) {
      const id = randomUUID();
      // 单麦克风可能同时收录双方，不能将面试官发言当作候选人的经历。
      const external = source === 'mic' && this.pausedMode === 'mic';
      session.transcripts.push({ id, text, source, at, external });
      if (session.transcripts.length > TRANSCRIPT_LIMIT) session.transcripts.shift();
      this.lastTranscript[source] = { transcriptId: id, confirmedAt: at, speechEnd: result.speechEnd };
      this.scheduleSave();
    }
    const detector = this.detectors[source];
    if (!result.final && result.text.trim()) detector.cancelWait();
    const auto = source === this.preferred && this.canAuto();
    const question = detector.push(text, this.cutting !== source && result.speechFinal, at, auto ? delayed => {
      if (this.state.session !== session || source !== this.preferred || !this.canAuto()) return;
      this.enqueue(source, delayed);
      this.emit();
    } : undefined);
    if (question && auto) this.enqueue(source, question);
    this.emit();
  }
  private enqueue(source: AudioSource, question: string) {
    if (!this.store.keys.llm) { this.state.notice = '请先配置回答模型密钥'; return; }
    this.detectors[source].cut();
    const item = { id: randomUUID(), question, at: Date.now(), ...this.lastTranscript[source] };
    this.state.queue = [...this.state.queue, item];
    this.pump();
  }
  async startAudio(source: AudioSource) {
    this.active();
    const mode = this.state.captureMode;
    if (!mode || (mode !== 'dual' && source !== mode)) throw new Error('请先选择对应的采集模式');
    if (this.channels.has(source)) throw new Error('该音频源已经在采集');
    const channel = createASR(this.store.settings, this.store.keys, result => {
      if (this.channels.get(source) === channel) this.receive(source, result);
    }, message => {
      if (this.channels.get(source) !== channel) return;
      this.detectors[source].cancelWait();
      this.state.asr[source] = 'error'; this.state.interim[source] = '';
      this.state.audioErrors[source] = message; this.emit();
    }, this.asrEndpoint);
    this.channels.set(source, channel);
    this.state.audioErrors[source] = '';
    this.state.asr[source] = 'connecting'; this.emit();
    try {
      await channel.start();
      if (this.channels.get(source) === channel && this.state.asr[source] === 'connecting') {
        this.state.asr[source] = 'listening';
        this.pump();
      }
    } catch (error) {
      if (this.channels.get(source) === channel) {
        this.channels.delete(source);
        this.state.asr[source] = 'error';
        this.state.audioErrors[source] = friendlyError(error);
      }
      await channel.stop(); throw error;
    } finally { this.emit(); }
  }
  sendAudio(source: AudioSource, data: ArrayBuffer) { this.channels.get(source)?.send(data); }
  pauseSource(source: AudioSource) {
    this.detectors[source].cancelWait();
    this.state.asr[source] = 'idle';
    this.emit();
  }
  async stopAudio(source: AudioSource) {
    const channel = this.channels.get(source);
    this.detectors[source].cancelWait();
    this.state.asr[source] = 'idle';
    // 先停止自动派发，仍接收服务端排空的最终片段。
    await channel?.stop();
    if (this.channels.get(source) !== channel) return;
    this.channels.delete(source);
    this.detectors[source].reset();
    delete this.lastTranscript[source];
    this.state.interim[source] = '';
    this.emit();
  }

  private canAuto() {
    return !this.transitioning && this.state.settings.autoAnswer && !!this.state.captureMode &&
      this.state.asr[this.preferred] === 'listening';
  }
  private clearAutomaticQueue() {
    this.detectors[this.preferred].cancelWait();
    this.state.queue = this.state.queue.filter(item => item.manual);
    if (!this.state.queue.length) this.state.queuePaused = false;
  }
  private pump() {
    const session = this.state.session;
    if (this.generation || this.manualPending || this.state.queuePaused || this.transitioning || !session || session.endedAt || !this.store.keys.llm) return;
    // 采集暂停或提问通道掉线只冻结自动题，已明确提交的文字和选段仍按顺序回答。
    const auto = this.canAuto();
    const item = this.state.queue.find(q => q.manual || auto);
    if (!item) return;
    this.state.queue = this.state.queue.filter(q => q.id !== item.id);
    this.launch(session, { question: item.question, transcriptIds: item.transcriptIds }, item, item.pressedAt);
  }
  resumeQueue() {
    this.state.queuePaused = false;
    this.pump();
    this.emit();
  }
  removeQueued(id: string) {
    this.state.queue = this.state.queue.filter(item => item.id !== id);
    if (!this.state.queue.length) this.state.queuePaused = false;
    this.emit();
  }
  async cutQuestion(sessionId: string, source: AudioSource, enqueue = false) {
    const pressed = Date.now();
    this.active(sessionId);
    if (!this.store.keys.llm) throw new Error('请先在设置中填写模型 API 密钥');
    if (!this.state.captureMode || this.preferred !== source || this.state.asr[source] !== 'listening') {
      throw new Error('提问音频未连接，请选取已有转写或输入问题');
    }
    // 临时文字可被识别服务修订。先请求确认，超时或会话变化时不拿上一题替代。
    if (this.cutting) throw new Error('正在确认当前转写');
    if (this.state.interim[source].trim()) {
      const channel = this.channels.get(source);
      if (!channel) throw new Error('提问通道已断开');
      this.cutting = source;
      try { await channel.finalize(); }
      catch (error) {
        // 本句未得到确认，重复点击时也不能取出此前尚未手动发送的旧题。
        if (this.channels.get(source) === channel) this.detectors[source].reset();
        throw error;
      } finally { this.cutting = undefined; }
      this.active(sessionId);
      if (!this.state.captureMode || this.channels.get(source) !== channel || this.state.asr[source] !== 'listening') {
        throw new Error('采集已暂停，未发送当前问题');
      }
    }
    const question = this.detectors[source].cut();
    if (!question) throw new Error('还没有确认的转写，请稍候或手动输入');
    this.state.queue = this.state.queue.filter(item => item.manual || item.question !== question);
    if (!this.state.queue.length) this.state.queuePaused = false;
    await this.answer({ question, sessionId, enqueue }, this.lastTranscript[source], pressed);
  }
  async answer(request: AnswerRequest, timing?: Pick<PendingQuestion, 'speechEnd' | 'confirmedAt' | 'transcriptId'>, pressed = Date.now()) {
    const session = this.active(request.sessionId);
    if (!this.store.keys.llm) throw new Error('请先在设置中填写模型 API 密钥');
    const busy = !!this.generation || this.manualPending;
    if (request.image && (busy || request.enqueue)) throw new Error('截图不能排队，请在回答结束后点击发送');
    if (request.transcriptIds) {
      const ids = new Set(request.transcriptIds);
      const parts = session.transcripts.filter(t => ids.has(t.id));
      if (parts.length !== ids.size || !parts.length) throw new Error('选中的转写已失效，请重新选择');
      const question = parts.map(t => t.text).join('\n');
      if (question.length > 8000) throw new Error('选段超过 8000 字符，请缩短后提问');
      for (const source of ['system', 'mic'] as const) {
        const last = this.lastTranscript[source];
        if (last && ids.has(last.transcriptId)) this.detectors[source].cut();
      }
      // 手动选中待答题的末段后，由本次请求接管，避免稍后自动重复发送。
      this.state.queue = this.state.queue.filter(item => !item.transcriptId || !ids.has(item.transcriptId));
      if (!this.state.queue.length) this.state.queuePaused = false;
      request = { ...request, question, transcriptIds: parts.map(t => t.id) };
    }
    const at = Date.now();
    // 以主进程收到请求时的真实状态为准，避免点击后刚好开始的自动回答被中断。
    if (request.enqueue && busy) {
      const item: PendingQuestion = {
        id: randomUUID(), manual: true, pressedAt: pressed, at, ...timing,
        question: request.question, transcriptIds: request.transcriptIds,
        contextEnd: timing?.transcriptId ?? request.transcriptIds?.at(-1) ?? session.transcripts.at(-1)?.id ?? null,
      };
      this.state.queue = [...this.state.queue, item];
      this.emit();
      return;
    }
    const sequence = ++this.answerSequence;
    this.manualPending = true;
    this.generation?.abort();
    await this.generationTask;
    if (sequence !== this.answerSequence) return;
    this.manualPending = false;
    if (this.state.session !== session || session.endedAt || this.transitioning) return;
    this.launch(session, request, { at, ...timing }, pressed);
  }
  private launch(session: InterviewSession, request: AnswerRequest, timing: Pick<PendingQuestion, 'at' | 'speechEnd' | 'confirmedAt' | 'transcriptId' | 'contextEnd'>, pressed?: number) {
    const controller = this.generation = new AbortController();
    const start = Date.now();
    const metrics: NonNullable<Answer['metrics']> = { queueMs: Math.max(0, start - timing.at) };
    if (timing.speechEnd !== undefined && timing.confirmedAt !== undefined) metrics.asrMs = Math.max(0, timing.confirmedAt - timing.speechEnd);
    const answer: Answer = { id: randomUUID(), question: request.question || '分析截图中的问题', text: '', at: start,
      transcriptIds: request.transcriptIds ?? (timing.transcriptId ? [timing.transcriptId] : undefined),
      status: 'streaming', hasImage: !!request.image, metrics };
    session.answers.push(answer);
    if (session.answers.length > ANSWER_LIMIT) {
      const removed = session.answers.shift();
      if (removed && session.favoriteIds?.includes(removed.id)) session.favoriteIds = session.favoriteIds.filter(id => id !== removed.id);
    }
    if (session.title === '新的面试练习') session.title = answer.question.slice(0, 36);
    this.emit(); this.scheduleSave();
    this.generationTask = (async () => {
      try {
        // 延后回答的问题只看截至该题的对话，避免下一题的提示改变上一题的语义。
        const lastId = timing.contextEnd === undefined ? timing.transcriptId : timing.contextEnd;
        const end = lastId === undefined ? undefined : session.transcripts.findIndex(t => t.id === lastId) + 1;
        const context = end === undefined ? session : { ...session, transcripts: session.transcripts.slice(Math.max(0, end - 35), end) };
        await this.generate({ ...this.state.settings, ...this.sessionProfile }, this.store.keys.llm, context, request, controller.signal, chunk => {
          if (controller.signal.aborted || !chunk) return;
          if (metrics.firstTokenMs === undefined && chunk.trim()) {
            const first = Date.now();
            metrics.firstTokenMs = Math.max(0, first - start);
            if (pressed !== undefined) metrics.manualFirstMs = Math.max(0, first - pressed);
            if (timing.speechEnd !== undefined) metrics.endToFirstMs = Math.max(0, first - timing.speechEnd);
          }
          answer.text += chunk;
          if (!this.publishTimer) this.publishTimer = setTimeout(() => { this.publishTimer = undefined; this.emit(); }, 40);
        });
        answer.status = controller.signal.aborted ? 'cancelled' : 'complete';
      } catch (error) {
        answer.status = controller.signal.aborted ? 'cancelled' : error instanceof TruncatedAnswerError ? 'truncated' : 'error';
        if (!controller.signal.aborted) answer.error = friendlyError(error);
      } finally {
        metrics.totalMs = Math.max(0, Date.now() - start);
        clearTimeout(this.publishTimer); this.publishTimer = undefined;
        if (this.generation === controller) this.generation = undefined;
        this.emit(); this.scheduleSave();
        // 避免模型同步报错时嵌套启动下一次请求，覆盖仍在赋值的 generationTask。
        queueMicrotask(() => this.pump());
      }
    })();
  }
  async cancelAnswer() {
    if (this.state.queue.length) this.state.queuePaused = true;
    this.answerSequence++;
    this.manualPending = false;
    this.generation?.abort();
    await this.generationTask;
  }
  async shutdown() {
    // 退出与结束/切换可能同时到达。先等已开始的转换落盘，再收尾仍存活的会话。
    await this.transitioning?.catch(() => {});
    await this.endSession();
    await this.store.flush();
  }
}

export function friendlyError(error: unknown): string {
  if (error instanceof Error) {
    if (error.name === 'TimeoutError') return '模型响应超时，请重试';
    if (/fetch failed|network|ECONN|ENOTFOUND/i.test(error.message)) return '网络连接失败，请检查服务地址、网络或代理';
    return error.message.slice(0, 300);
  }
  return '操作未完成，请重试';
}
