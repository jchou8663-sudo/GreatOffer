export type AudioSource = 'system' | 'mic';
export type CaptureMode = 'system' | 'dual' | 'mic';
export type ConnectionStatus = 'idle' | 'connecting' | 'listening' | 'error';
export interface ProfileRef {
  profileId: string;
  profileName: string;
}
export interface InterviewProfile extends ProfileRef {
  resume: string;
  jobDescription: string;
  answerLanguage: 'zh' | 'en';
  answerLength: 'short' | 'standard' | 'detailed';
  answerFocus: 'balanced' | 'technical' | 'engineering' | 'leadership' | 'business';
  customPrompt: string;
}
export type ProfileChange =
  | { type: 'create'; profile: Omit<InterviewProfile, 'profileId'> }
  | { type: 'select' | 'delete'; profileId: string };
export const DEFAULT_PROFILE: InterviewProfile = {
  profileId: 'default', profileName: '默认方案', resume: '', jobDescription: '',
  answerLanguage: 'zh', answerLength: 'standard', answerFocus: 'balanced', customPrompt: '',
};
export interface Settings extends InterviewProfile {
  shortcuts?: import('./shortcuts').Shortcuts;
  baseUrl: string;
  model: string;
  asrProvider: 'aliyun' | 'deepgram';
  // 只有 Deepgram 在请求中传模型和语言。阿里云通过 AppKey 选择项目。
  asrModel: string;
  asrLanguage: string;
  autoAnswer: boolean;
  llmKeySet: boolean;
  asrKeySet: boolean;
}
export type SettingsInput = Omit<Settings, 'llmKeySet' | 'asrKeySet'> & {
  llmApiKey?: string; asrApiKey?: string; asrAppKey?: string;
};
export type Preferences = Partial<Pick<Settings, 'answerLanguage' | 'autoAnswer' | 'asrLanguage' | 'shortcuts'>>;
export interface Transcript { external?: boolean; id: string; text: string; source: AudioSource; at: number }
export interface Latency {
  manualFirstMs?: number; asrMs?: number; queueMs?: number; firstTokenMs?: number; totalMs?: number; endToFirstMs?: number;
}
export interface Answer {
  metrics?: Latency;
  transcriptIds?: string[];
  id: string; question: string; text: string; at: number;
  status: 'streaming' | 'complete' | 'cancelled' | 'error' | 'truncated';
  error?: string; hasImage?: boolean;
}
export interface InterviewSession {
  id: string; title: string; startedAt: number; endedAt?: number; demo?: boolean;
  profile?: ProfileRef;
  transcripts: Transcript[]; answers: Answer[];
  favoriteIds?: string[];
}
export type SessionReview = Pick<InterviewSession, 'answers' | 'favoriteIds'>;
export interface SessionSummary {
  id: string; title: string; startedAt: number; endedAt?: number; answerCount: number;
  favoriteCount?: number; demo?: boolean; profile?: ProfileRef;
}
export interface PendingQuestion {
  id: string; transcriptId?: string; confirmedAt?: number; question: string; at: number; speechEnd?: number;
  manual?: boolean; pressedAt?: number; transcriptIds?: string[];
  // 纯文字排队时的上下文截止位置。null 表示当时还没有转写。
  contextEnd?: string | null;
}
export const OVERLAY_SHORTCUTS = {
  previous: 'CommandOrControl+Shift+PageUp',
  next: 'CommandOrControl+Shift+PageDown',
  latest: 'CommandOrControl+Shift+End',
} as const;
export type OverlayCommand = keyof typeof OVERLAY_SHORTCUTS;
export interface Snapshot {
  revision: number;
  captureMode: CaptureMode | null;
  audioErrors: Record<AudioSource, string>;
  queue: PendingQuestion[];
  queuePaused: boolean;
  answerShortcut: boolean;
  platform: string; version: string; settings: Settings;
  profiles: ProfileRef[];
  secretStorage: 'encrypted' | 'memory';
  session: InterviewSession | null;
  history: SessionSummary[];
  asr: Record<AudioSource, ConnectionStatus>;
  interim: Record<AudioSource, string>;
  overlayVisible: boolean; shortcutRegistered: boolean; notice: string | null;
  overlayShortcuts: OverlayCommand[] | null;
}
export interface AnswerRequest { question: string; image?: string; sessionId?: string; transcriptIds?: string[]; enqueue?: boolean }
export interface StatePatch {
  changes: Partial<Omit<Snapshot, 'session'>>;
  session?: {
    id: string; title: string; endedAt?: number;
    transcript?: Transcript; answer?: Answer; favoriteIds?: string[];
  };
}
export type StateUpdate = Snapshot | StatePatch;
export const TRANSCRIPT_LIMIT = 3000;
export const ANSWER_LIMIT = 300;
export interface DesktopAPI {
  snapshot(): Promise<Snapshot>;
  onSnapshot(callback: (state: StateUpdate) => void): () => void;
  saveSettings(settings: SettingsInput): Promise<Snapshot>;
  changeProfile(change: ProfileChange, sessionId?: string): Promise<void>;
  savePreferences(patch: Preferences): Promise<void>;
  setCloseGuard(active: boolean): void;
  onCloseRequest(callback: () => void): () => void;
  continueClose(): void;
  setAutoAnswer(enabled: boolean): Promise<void>;
  newSession(): Promise<void>;
  endSession(): Promise<void>;
  openSession(id: string): Promise<void>;
  deleteSession(id: string): Promise<void>;
  reviewAnswers(id: string): Promise<SessionReview>;
  renameSession(id: string, title: string): Promise<void>;
  favoriteAnswer(id: string, answerId: string, favorite: boolean): Promise<string[]>;
  exportSession(): Promise<string | null>;
  importResume(): Promise<string | null>;
  answer(request: AnswerRequest): Promise<void>;
  cutQuestion(sessionId: string, source: AudioSource, enqueue?: boolean): Promise<void>;
  resumeQueue(): Promise<void>;
  removeQueued(id: string): Promise<void>;
  probe(kind: 'asr' | 'llm'): Promise<number>;
  setCaptureMode(mode: CaptureMode | null): Promise<void>;
  cancelAnswer(): Promise<void>;
  startAudio(source: AudioSource): Promise<void>;
  sendAudio(source: AudioSource, data: ArrayBuffer): void;
  pauseSource(source: AudioSource): Promise<void>;
  stopAudio(source: AudioSource): Promise<void>;
  captureScreen(): Promise<string>;
  toggleOverlay(): Promise<void>;
  setOverlayOpacity(value: number): Promise<void>;
  pauseCapture(): Promise<void>;
  onPauseCapture(callback: () => void): () => void;
  demo(): Promise<void>;
  dismissNotice(): Promise<void>;
  showMain(): Promise<void>;
  enableShortcut(enabled: boolean): Promise<void>;
  onAnswerShortcut(callback: () => void): () => void;
  onOverlayShortcut(callback: (command: OverlayCommand) => void): () => void;
}
// 工作台每次只调用一个回答模型。切换预设时同步替换服务地址与模型名。
export const ZHIPU = {
  baseUrl: 'https://open.bigmodel.cn/api/anthropic',
  model: 'glm-5.2', lightModel: 'glm-5.1-air', timeoutMs: 3_000_000,
} as const;
export const DEEPSEEK = {
  baseUrl: 'https://api.deepseek.com', model: 'deepseek-flash',
} as const;
export const DEFAULT_SETTINGS: Settings = {
  ...DEFAULT_PROFILE,
  baseUrl: ZHIPU.baseUrl, model: ZHIPU.model,
  asrProvider: 'aliyun', asrModel: 'nova-3', asrLanguage: 'zh-CN',
  autoAnswer: false, llmKeySet: false, asrKeySet: false,
};
export const emptySnapshot = (): Snapshot => ({
  revision: 0, captureMode: null, audioErrors: { system: '', mic: '' }, queue: [], queuePaused: false, answerShortcut: false,
  platform: 'browser', version: '0.2.0', settings: { ...DEFAULT_SETTINGS }, secretStorage: 'memory',
  profiles: [{ profileId: DEFAULT_PROFILE.profileId, profileName: DEFAULT_PROFILE.profileName }],
  session: null, history: [], asr: { system: 'idle', mic: 'idle' }, interim: { system: '', mic: '' },
  overlayVisible: false, overlayShortcuts: null, shortcutRegistered: false, notice: null,
});
