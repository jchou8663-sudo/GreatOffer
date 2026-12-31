import { app, BrowserWindow, desktopCapturer, dialog, globalShortcut, ipcMain, safeStorage, screen, session as electronSession, type IpcMainInvokeEvent } from 'electron';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { writeFile } from 'node:fs/promises';
import { z } from 'zod';
import { createPublisher } from '../src/shared/updates';
import { OVERLAY_SHORTCUTS, type OverlayCommand, type Snapshot } from '../src/shared/types';
import { shortcutsFor, type Shortcuts } from '../src/shared/shortcuts';
import { probeService } from './core/probes';
import { Engine, friendlyError } from './core/engine';
import { Store, exportMarkdown } from './core/store';
import { answerSchema, idSchema, profileChangeSchema, settingsSchema, sourceSchema } from '../src/shared/validation';
import { readResume } from './import-resume';

app.setPath('userData', path.join(app.getPath('appData'), 'interview-assistant'));
if (!app.isPackaged && process.env.INTERVIEW_TEST_USER_DATA) app.setPath('userData', process.env.INTERVIEW_TEST_USER_DATA);
const rendererFile = path.join(__dirname, '../dist/index.html');
const developmentUrl = !app.isPackaged ? process.env.ELECTRON_RENDERER_URL : undefined;
let mainWindow: BrowserWindow | null = null;
let overlayWindow: BrowserWindow | null = null;
let engine: Engine;
let quitting = false;
let guardClose = false;
function requestClose() {
  if (!guardClose || quitting || !mainWindow || mainWindow.webContents.isCrashed()) return false;
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show();
  mainWindow.webContents.send('window:request-close');
  return true;
}
const trustedURL = (url: string) => developmentUrl ? new URL(url).origin === new URL(developmentUrl).origin : url.split('#')[0] === pathToFileURL(rendererFile).href;
function isTrusted(event: IpcMainInvokeEvent | Electron.IpcMainEvent) {
  return !!event.senderFrame && event.senderFrame === event.sender.mainFrame &&
    [mainWindow?.webContents.id, overlayWindow?.webContents.id].includes(event.sender.id) && trustedURL(event.senderFrame.url);
}
function loadWindow(win: BrowserWindow, overlay = false) {
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', event => event.preventDefault());
  win.webContents.on('will-attach-webview', event => event.preventDefault());
  if (developmentUrl) void win.loadURL(`${developmentUrl}${overlay ? '/#/overlay' : ''}`);
  else void win.loadFile(rendererFile, overlay ? { hash: '/overlay' } : undefined);
}
function createMainWindow() {
  mainWindow = new BrowserWindow({
    width: 1380, height: 900, minWidth: 850, minHeight: 620,
    backgroundColor: '#171715', title: '面试工作台', autoHideMenuBar: true,
    webPreferences: { preload: path.join(__dirname, 'preload.cjs'), contextIsolation: true, nodeIntegration: false, sandbox: true, backgroundThrottling: false },
  });
  mainWindow.on('close', event => { if (requestClose()) event.preventDefault(); });
  mainWindow.on('closed', () => { mainWindow = null; app.quit(); });
  mainWindow.webContents.on('render-process-gone', () => { void engine.endSession(); });
  mainWindow.webContents.on('did-start-loading', () => {
    guardClose = false;
    if (engine.state.session && !engine.state.session.endedAt) void engine.endSession();
  });
  loadWindow(mainWindow);
}
function syncOverlayVisibility() {
  const visible = !!overlayWindow?.isVisible() && !overlayWindow.isMinimized();
  if (engine.state.overlayVisible === visible) return;
  engine.state.overlayVisible = visible;
  engine.emit();
}

// 只有悬浮窗能翻题时才占用全局按键。null 表示未启用，空数组表示按键都被占用。
function syncOverlayShortcuts(state: Snapshot) {
  const needed = !quitting && state.overlayVisible && (state.session?.answers.length ?? 0) > 1;
  if (needed === (state.overlayShortcuts !== null)) return;
  if (needed) {
    const commands = Object.keys(OVERLAY_SHORTCUTS) as OverlayCommand[];
    state.overlayShortcuts = commands.filter(command => globalShortcut.register(shortcutsFor(state.settings)[command], () => {
      if (engine.state.overlayVisible) overlayWindow?.webContents.send('shortcut:overlay', command);
    }));
  } else {
    for (const command of state.overlayShortcuts ?? []) globalShortcut.unregister(shortcutsFor(state.settings)[command]);
    state.overlayShortcuts = null;
  }
  engine.state.overlayShortcuts = state.overlayShortcuts;
}

function toggleOverlay() {
  if (!overlayWindow) {
    const { x, y, width } = screen.getPrimaryDisplay().workArea;
    overlayWindow = new BrowserWindow({
      width: 480, height: 620, minWidth: 340, minHeight: 320, x: x + width - 510, y: y + 70,
      frame: false, alwaysOnTop: true, backgroundColor: '#1d1d1a', title: '面试工作台 · 参考回答',
      webPreferences: { preload: path.join(__dirname, 'preload.cjs'), contextIsolation: true, nodeIntegration: false, sandbox: true },
    });
    overlayWindow.on('show', syncOverlayVisibility);
    overlayWindow.on('hide', syncOverlayVisibility);
    overlayWindow.on('minimize', syncOverlayVisibility);
    overlayWindow.on('restore', syncOverlayVisibility);
    overlayWindow.on('closed', () => { overlayWindow = null; syncOverlayVisibility(); });
    loadWindow(overlayWindow, true);
  } else if (overlayWindow.isVisible()) overlayWindow.hide();
  else overlayWindow.show();
  syncOverlayVisibility();
}

let installed: Shortcuts | undefined;

// 仅在已保存的绑定发生变化时重注册。更改提问键后必须由用户重新启用全局提问。
function syncBindings(state: Snapshot) {
  const keys = shortcutsFor(state.settings);
  if (quitting || (installed && (Object.keys(keys) as (keyof Shortcuts)[]).every(key => installed![key] === keys[key]))) return;
  if (installed) {
    for (const command of state.overlayShortcuts ?? []) globalShortcut.unregister(installed[command]);
    state.overlayShortcuts = engine.state.overlayShortcuts = null;
    if (state.shortcutRegistered) globalShortcut.unregister(installed.toggle);
    if (state.answerShortcut && installed.answer !== keys.answer) {
      globalShortcut.unregister(installed.answer);
      state.answerShortcut = engine.state.answerShortcut = false;
    }
  }
  installed = keys;
  state.shortcutRegistered = engine.state.shortcutRegistered = globalShortcut.register(keys.toggle, toggleOverlay);
}

function enableShortcut(enabled: boolean) {
  if (enabled === engine.state.answerShortcut) return;
  if (enabled) {
    if (!engine.state.captureMode) throw new Error('请先开始采集');
    const success = globalShortcut.register(shortcutsFor(engine.state.settings).answer, () => {
      if (engine.state.captureMode && engine.state.answerShortcut) mainWindow?.webContents.send('shortcut:answer');
    });
    if (!success) throw new Error('提问快捷键已被占用，请使用工作台按钮');
  } else globalShortcut.unregister(shortcutsFor(engine.state.settings).answer);
  engine.state.answerShortcut = enabled;
  engine.emit();
}

function registerIPC() {
  const handle = (name: string, fn: (value?: any) => unknown) => {
    ipcMain.handle(name, async (event, value) => {
      if (!isTrusted(event)) throw new Error('拒绝来自未知页面的调用');
      try { return await fn(value); } catch (error) {
        if (error && typeof error === 'object' && 'issues' in error) throw new Error('输入格式不正确，请检查字段长度和服务地址');
        throw new Error(friendlyError(error));
      }
    });
  };
  handle('state:get', () => engine.state);
  handle('settings:save', value => engine.saveSettings(settingsSchema.parse(value)));
  handle('profile:change', value => engine.changeProfile(profileChangeSchema.parse(value?.change), idSchema.optional().parse(value?.sessionId)));
  handle('settings:preferences', value => engine.savePreferences(value));
  ipcMain.on('window:guard', (event, active) => {
    if (isTrusted(event) && event.sender === mainWindow?.webContents) guardClose = active === true;
  });
  ipcMain.on('window:continue-close', event => {
    if (!isTrusted(event) || event.sender !== mainWindow?.webContents) return;
    guardClose = false;
    app.quit();
  });
  handle('settings:auto-answer', value => engine.setAutoAnswer(z.boolean().parse(value)));
  handle('session:new', () => engine.newSession());
  handle('session:end', () => engine.endSession());
  handle('session:open', id => engine.openSession(idSchema.parse(id)));
  handle('session:delete', id => engine.deleteSession(idSchema.parse(id)));
  handle('session:review', id => engine.reviewAnswers(idSchema.parse(id)));
  handle('session:rename', value => engine.renameSession(idSchema.parse(value?.id), z.string().trim().min(1).max(120).parse(value?.title)));
  handle('session:favorite', value => engine.favoriteAnswer(idSchema.parse(value?.id), idSchema.parse(value?.answerId), z.boolean().parse(value?.favorite)));
  handle('session:demo', () => engine.demo());
  handle('answer:start', request => {
    const parsed = answerSchema.parse(request);
    if (!parsed.sessionId) throw new Error('请先确认当前会话');
    return engine.answer(parsed);
  });
  handle('answer:cut', value => engine.cutQuestion(idSchema.parse(value?.sessionId), sourceSchema.parse(value?.source),
    z.boolean().optional().parse(value?.enqueue)));
  handle('answer:resume', () => engine.resumeQueue());
  handle('answer:remove', id => engine.removeQueued(idSchema.parse(id)));
  handle('service:probe', value => probeService(engine.store, z.enum(['llm', 'asr']).parse(value)));
  handle('audio:mode', value => engine.setCaptureMode(z.enum(['system', 'dual', 'mic']).nullable().parse(value)));
  handle('shortcut:enable', enabled => enableShortcut(z.boolean().parse(enabled)));
  handle('answer:cancel', () => engine.cancelAnswer());
  handle('audio:start', source => engine.startAudio(sourceSchema.parse(source)));
  handle('audio:pause', source => engine.pauseSource(sourceSchema.parse(source)));
  handle('audio:stop', source => engine.stopAudio(sourceSchema.parse(source)));
  ipcMain.on('audio:data', (event, source, data) => {
    if (!isTrusted(event) || event.sender !== mainWindow?.webContents) return;
    const parsed = sourceSchema.safeParse(source);
    if (parsed.success && data instanceof ArrayBuffer && data.byteLength > 0 && data.byteLength <= 64000 && data.byteLength % 2 === 0) engine.sendAudio(parsed.data, data);
  });
  handle('overlay:toggle', toggleOverlay);
  handle('overlay:opacity', value => {
    if (process.platform === 'linux') throw new Error('当前系统不支持调整窗口透明度');
    overlayWindow?.setOpacity(z.number().min(.45).max(1).parse(value));
  });
  // 采集设备和音频缓冲由工作台持有，悬浮窗复用其完整的暂停流程。
  handle('overlay:pause', () => {
    if (engine.state.captureMode) mainWindow?.webContents.send('capture:pause');
  });
  handle('window:main', () => { mainWindow?.show(); mainWindow?.focus(); });
  handle('notice:dismiss', () => { engine.state.notice = null; engine.emit(); });
  handle('resume:import', async () => {
    const result = await dialog.showOpenDialog(mainWindow!, { title: '导入个人简历', properties: ['openFile'], filters: [{ name: '简历文件', extensions: ['pdf', 'docx', 'txt', 'md'] }] });
    return result.canceled ? null : readResume(result.filePaths[0]);
  });
  handle('session:export', async () => {
    if (!engine.state.session) throw new Error('没有可导出的会话');
    const markdown = exportMarkdown(engine.state.session);
    const result = await dialog.showSaveDialog(mainWindow!, { title: '导出会话', defaultPath: `面试记录-${new Date(engine.state.session.startedAt).toISOString().slice(0, 10)}.md`, filters: [{ name: 'Markdown', extensions: ['md'] }] });
    if (result.canceled || !result.filePath) return null;
    await writeFile(result.filePath, markdown, 'utf8');
    return result.filePath;
  });
  handle('screen:capture', async () => {
    const visible = [mainWindow, overlayWindow].filter((win): win is BrowserWindow => !!win && win.isVisible());
    try {
      visible.forEach(win => win.hide());
      await new Promise(resolve => setTimeout(resolve, 350));
      const sources = await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: { width: 1920, height: 1080 } });
      const primaryId = String(screen.getPrimaryDisplay().id);
      const source = sources.find(x => x.display_id === primaryId) ?? sources[0];
      if (!source || source.thumbnail.isEmpty()) throw new Error('无法获取主屏幕截图，请检查屏幕录制权限');
      return `data:image/jpeg;base64,${source.thumbnail.toJPEG(80).toString('base64')}`;
    } finally { visible.forEach(win => { if (!win.isDestroyed()) win.showInactive(); }); }
  });
}

app.whenReady().then(async () => {
  const codec = {
    available: () => safeStorage.isEncryptionAvailable() && (process.platform !== 'linux' || safeStorage.getSelectedStorageBackend() !== 'basic_text'),
    encrypt: (text: string) => safeStorage.encryptString(text).toString('base64'),
    decrypt: (text: string) => safeStorage.decryptString(Buffer.from(text, 'base64')),
  };
  const publish = createPublisher(update => {
    for (const win of [mainWindow, overlayWindow]) if (win && !win.isDestroyed()) win.webContents.send('state:changed', update);
  });
  engine = new Engine(new Store(app.getPath('userData'), codec), state => {
    syncBindings(state);
    syncOverlayShortcuts(state);
    // 全局提问仅按本次采集显式开启，暂停、结束和切换会话时归还快捷键。
    if (!state.captureMode && state.answerShortcut) {
      globalShortcut.unregister(shortcutsFor(engine.state.settings).answer);
      engine.state.answerShortcut = state.answerShortcut = false;
    }
    publish(state);
  });
  await engine.init(process.platform, app.getVersion());
  registerIPC();
  const ses = electronSession.defaultSession;
  ses.setPermissionCheckHandler((contents, permission, _origin, details) =>
    contents === mainWindow?.webContents && trustedURL(contents.getURL()) &&
    (permission === 'display-capture' || (permission === 'media' && details.mediaType === 'audio')));
  ses.setPermissionRequestHandler((contents, permission, callback, details) => {
    const mediaTypes = ('mediaTypes' in details ? details.mediaTypes : []) ?? [];
    callback(contents === mainWindow?.webContents && trustedURL(contents.getURL()) &&
      (permission === 'display-capture' || (permission === 'media' && mediaTypes.every(type => type === 'audio'))));
  });
  ses.setDisplayMediaRequestHandler(async (request, callback) => {
    if (!request.frame || request.frame !== mainWindow?.webContents.mainFrame || process.platform !== 'win32') { callback(null); return; }
    try {
      const sources = await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: { width: 0, height: 0 } });
      const source = sources.find(x => x.display_id === String(screen.getPrimaryDisplay().id)) ?? sources[0];
      if (source) callback({ video: source, audio: 'loopback' }); else callback(null);
    } catch { callback(null); }
  });
  createMainWindow();

}).catch(error => { dialog.showErrorBox('启动失败', friendlyError(error)); app.exit(1); });

let savedBeforeQuit = false;
app.on('before-quit', event => {
  if (!engine || savedBeforeQuit) return;
  event.preventDefault();
  // 选择取消时不能提前停止会话、音频或快捷键。
  if (quitting || requestClose()) return;
  quitting = true;
  globalShortcut.unregisterAll();
  void (async () => {
    while (true) {
      try { await engine.shutdown(); break; }
      catch (error) {
        const choice = await dialog.showMessageBox({
          type: 'error', message: '会话保存失败', detail: friendlyError(error),
          buttons: ['重试保存', '放弃未保存的内容并退出'], defaultId: 0, cancelId: 0,
        });
        if (choice.response === 1) break;
      }
    }
    savedBeforeQuit = true;
    app.quit();
  })();
});
app.on('window-all-closed', () => app.quit());
