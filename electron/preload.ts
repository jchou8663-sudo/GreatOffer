import { contextBridge, ipcRenderer } from 'electron';
import type { DesktopAPI, OverlayCommand, StateUpdate } from '../src/shared/types';

const api: DesktopAPI = {
  snapshot: () => ipcRenderer.invoke('state:get'),
  onSnapshot: callback => {
    const listener = (_event: Electron.IpcRendererEvent, value: StateUpdate) => callback(value);
    ipcRenderer.on('state:changed', listener);
    return () => ipcRenderer.removeListener('state:changed', listener);
  },
  saveSettings: input => ipcRenderer.invoke('settings:save', input),
  changeProfile: (change, sessionId) => ipcRenderer.invoke('profile:change', { change, sessionId }),
  savePreferences: patch => ipcRenderer.invoke('settings:preferences', patch),
  setCloseGuard: active => ipcRenderer.send('window:guard', active),
  onCloseRequest: callback => {
    const listener = () => callback();
    ipcRenderer.on('window:request-close', listener);
    return () => ipcRenderer.removeListener('window:request-close', listener);
  },
  continueClose: () => ipcRenderer.send('window:continue-close'),
  setAutoAnswer: enabled => ipcRenderer.invoke('settings:auto-answer', enabled),
  newSession: () => ipcRenderer.invoke('session:new'),
  endSession: () => ipcRenderer.invoke('session:end'),
  openSession: id => ipcRenderer.invoke('session:open', id),
  deleteSession: id => ipcRenderer.invoke('session:delete', id),
  reviewAnswers: id => ipcRenderer.invoke('session:review', id),
  renameSession: (id, title) => ipcRenderer.invoke('session:rename', { id, title }),
  favoriteAnswer: (id, answerId, favorite) => ipcRenderer.invoke('session:favorite', { id, answerId, favorite }),
  exportSession: () => ipcRenderer.invoke('session:export'),
  importResume: () => ipcRenderer.invoke('resume:import'),
  answer: request => ipcRenderer.invoke('answer:start', request),
  cutQuestion: (sessionId, source, enqueue) => ipcRenderer.invoke('answer:cut', { sessionId, source, enqueue }),
  resumeQueue: () => ipcRenderer.invoke('answer:resume'),
  removeQueued: id => ipcRenderer.invoke('answer:remove', id),
  probe: kind => ipcRenderer.invoke('service:probe', kind),
  setCaptureMode: mode => ipcRenderer.invoke('audio:mode', mode),
  cancelAnswer: () => ipcRenderer.invoke('answer:cancel'),
  startAudio: source => ipcRenderer.invoke('audio:start', source),
  sendAudio: (source, data) => ipcRenderer.send('audio:data', source, data),
  pauseSource: source => ipcRenderer.invoke('audio:pause', source),
  stopAudio: source => ipcRenderer.invoke('audio:stop', source),
  captureScreen: () => ipcRenderer.invoke('screen:capture'),
  toggleOverlay: () => ipcRenderer.invoke('overlay:toggle'),
  setOverlayOpacity: value => ipcRenderer.invoke('overlay:opacity', value),
  pauseCapture: () => ipcRenderer.invoke('overlay:pause'),
  onPauseCapture: callback => {
    const listener = () => callback();
    ipcRenderer.on('capture:pause', listener);
    return () => ipcRenderer.removeListener('capture:pause', listener);
  },
  showMain: () => ipcRenderer.invoke('window:main'),
  demo: () => ipcRenderer.invoke('session:demo'),
  dismissNotice: () => ipcRenderer.invoke('notice:dismiss'),
  enableShortcut: enabled => ipcRenderer.invoke('shortcut:enable', enabled),
  onAnswerShortcut: callback => {
    const listener = () => callback();
    ipcRenderer.on('shortcut:answer', listener);
    return () => ipcRenderer.removeListener('shortcut:answer', listener);
  },
  onOverlayShortcut: callback => {
    const listener = (_event: Electron.IpcRendererEvent, command: OverlayCommand) => callback(command);
    ipcRenderer.on('shortcut:overlay', listener);
    return () => ipcRenderer.removeListener('shortcut:overlay', listener);
  },
};
contextBridge.exposeInMainWorld('desktop', api);
