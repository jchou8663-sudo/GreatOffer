import { contextBridge, ipcRenderer } from 'electron';
import type { DesktopAPI, Snapshot } from '../src/shared/types';

const api: DesktopAPI = {
  snapshot: () => ipcRenderer.invoke('state:get'),
  onSnapshot: callback => {
    const listener = (_event: Electron.IpcRendererEvent, value: Snapshot) => callback(value);
    ipcRenderer.on('state:changed', listener);
    return () => ipcRenderer.removeListener('state:changed', listener);
  },
  saveSettings: input => ipcRenderer.invoke('settings:save', input),
  newSession: () => ipcRenderer.invoke('session:new'),
  endSession: () => ipcRenderer.invoke('session:end'),
  openSession: id => ipcRenderer.invoke('session:open', id),
  deleteSession: id => ipcRenderer.invoke('session:delete', id),
  exportSession: () => ipcRenderer.invoke('session:export'),
  importResume: () => ipcRenderer.invoke('resume:import'),
  answer: request => ipcRenderer.invoke('answer:start', request),
  cancelAnswer: () => ipcRenderer.invoke('answer:cancel'),
  startAudio: source => ipcRenderer.invoke('audio:start', source),
  sendAudio: (source, data) => ipcRenderer.send('audio:data', source, data),
  stopAudio: source => ipcRenderer.invoke('audio:stop', source),
  captureScreen: () => ipcRenderer.invoke('screen:capture'),
  toggleOverlay: () => ipcRenderer.invoke('overlay:toggle'),
  showMain: () => ipcRenderer.invoke('window:main'),
  demo: () => ipcRenderer.invoke('session:demo'),
  dismissNotice: () => ipcRenderer.invoke('notice:dismiss'),
  onAnswerShortcut: callback => {
    const listener = () => callback();
    ipcRenderer.on('shortcut:answer', listener);
    return () => ipcRenderer.removeListener('shortcut:answer', listener);
  },
};
contextBridge.exposeInMainWorld('desktop', api);
