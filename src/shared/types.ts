export type AudioSource = 'system' | 'mic';
export type ConnectionStatus = 'idle' | 'connecting' | 'listening' | 'error';
export interface Settings {
  baseUrl: string;
  model: string;
  asrModel: string;
  asrLanguage: string;
  answerLanguage: 'zh' | 'en';
  autoAnswer: boolean;
  resume: string;
  jobDescription: string;
  llmKeySet: boolean;
  asrKeySet: boolean;
}
export type SettingsInput = Omit<Settings, 'llmKeySet' | 'asrKeySet'> & { llmApiKey?: string; asrApiKey?: string };
export interface Transcript { id: string; text: string; source: AudioSource; at: number }
export interface Answer {
  id: string; question: string; text: string; at: number;
  status: 'streaming' | 'complete' | 'cancelled' | 'error';
  error?: string; hasImage?: boolean;
}
export interface InterviewSession {
  id: string; title: string; startedAt: number; endedAt?: number; demo?: boolean;
  transcripts: Transcript[]; answers: Answer[];
}
export interface SessionSummary { id: string; title: string; startedAt: number; endedAt?: number; answerCount: number; demo?: boolean }
export interface Snapshot {
  platform: string; version: string; settings: Settings;
  secretStorage: 'encrypted' | 'memory';
  session: InterviewSession | null;
  history: SessionSummary[];
  asr: Record<AudioSource, ConnectionStatus>;
  interim: Record<AudioSource, string>;
  overlayVisible: boolean; shortcutRegistered: boolean; notice: string | null;
}
export interface AnswerRequest { question: string; image?: string }
export interface DesktopAPI {
  snapshot(): Promise<Snapshot>;
  onSnapshot(callback: (state: Snapshot) => void): () => void;
  saveSettings(settings: SettingsInput): Promise<Snapshot>;
  newSession(): Promise<void>;
  endSession(): Promise<void>;
  openSession(id: string): Promise<void>;
  deleteSession(id: string): Promise<void>;
  exportSession(): Promise<string | null>;
  importResume(): Promise<string | null>;
  answer(request: AnswerRequest): Promise<void>;
  cancelAnswer(): Promise<void>;
  startAudio(source: AudioSource): Promise<void>;
  sendAudio(source: AudioSource, data: ArrayBuffer): void;
  stopAudio(source: AudioSource): Promise<void>;
  captureScreen(): Promise<string>;
  toggleOverlay(): Promise<void>;
  demo(): Promise<void>;
  dismissNotice(): Promise<void>;
  showMain(): Promise<void>;
  onAnswerShortcut(callback: () => void): () => void;
}
export const DEFAULT_SETTINGS: Settings = {
  baseUrl: 'https://api.openai.com/v1', model: 'gpt-4.1-mini',
  asrModel: 'nova-3', asrLanguage: 'zh-CN', answerLanguage: 'zh',
  autoAnswer: false, resume: '', jobDescription: '', llmKeySet: false, asrKeySet: false,
};
export const emptySnapshot = (): Snapshot => ({
  platform: 'browser', version: '0.1.0', settings: { ...DEFAULT_SETTINGS }, secretStorage: 'memory',
  session: null, history: [], asr: { system: 'idle', mic: 'idle' }, interim: { system: '', mic: '' },
  overlayVisible: false, shortcutRegistered: false, notice: null,
});
