import { createDemoSession } from './shared/demo';
import { emptySnapshot, type DesktopAPI, type Snapshot } from './shared/types';

// Browser preview deliberately has no credentials, network providers or disk persistence.
let preview = emptySnapshot();
const listeners = new Set<(snapshot: Snapshot) => void>();
const emit = () => listeners.forEach(callback => callback({ ...preview }));
const desktopOnly = async (): Promise<never> => { throw new Error('此功能需要桌面版。请运行 npm run dev 启动 Electron。'); };
const browserAPI: DesktopAPI = {
  snapshot: async () => preview,
  setCloseGuard: () => {}, onCloseRequest: () => () => {}, continueClose: () => {},
  savePreferences: async patch => {
    preview = { ...preview, settings: { ...preview.settings, ...patch } };
    emit();
  },
  onSnapshot: callback => { listeners.add(callback); return () => listeners.delete(callback); },
  demo: async () => {
    const session = createDemoSession();
    preview = { ...preview, session, history: [{ id: session.id, title: session.title, startedAt: session.startedAt, endedAt: session.endedAt, answerCount: 1, demo: true }] };
    emit();
  },
  saveSettings: desktopOnly, changeProfile: desktopOnly, setAutoAnswer: desktopOnly, newSession: desktopOnly, endSession: desktopOnly, openSession: async () => {}, deleteSession: desktopOnly,
  reviewAnswers: desktopOnly, renameSession: desktopOnly, favoriteAnswer: desktopOnly,
  exportSession: desktopOnly, importResume: desktopOnly, answer: desktopOnly, cutQuestion: desktopOnly, removeQueued: desktopOnly, resumeQueue: desktopOnly, probe: desktopOnly,
  setCaptureMode: async mode => { if (mode) await desktopOnly(); }, cancelAnswer: async () => {},
  startAudio: desktopOnly, pauseSource: async () => {}, stopAudio: async () => {}, sendAudio: () => {}, captureScreen: desktopOnly,
  setOverlayOpacity: desktopOnly, pauseCapture: desktopOnly, onPauseCapture: () => () => {},
  toggleOverlay: desktopOnly, showMain: async () => {}, dismissNotice: async () => {}, enableShortcut: desktopOnly, onAnswerShortcut: () => () => {},
  onOverlayShortcut: () => () => {},
};
export const api = window.desktop ?? browserAPI;
export const isDesktop = !!window.desktop;
