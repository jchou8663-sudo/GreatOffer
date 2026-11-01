import { app, BrowserWindow, desktopCapturer, dialog, globalShortcut, ipcMain, safeStorage, screen, session as electronSession, type IpcMainInvokeEvent } from 'electron';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { writeFile } from 'node:fs/promises';
import { Engine, friendlyError } from './core/engine';
import { Store, exportMarkdown } from './core/store';
import { answerSchema, idSchema, settingsSchema, sourceSchema } from '../src/shared/validation';
import { readResume } from './import-resume';

app.setPath('userData', path.join(app.getPath('appData'), 'interview-assistant'));
if (!app.isPackaged && process.env.INTERVIEW_TEST_USER_DATA) app.setPath('userData', process.env.INTERVIEW_TEST_USER_DATA);
const rendererFile = path.join(__dirname, '../dist/index.html');
const developmentUrl = !app.isPackaged ? process.env.ELECTRON_RENDERER_URL : undefined;
let mainWindow: BrowserWindow | null = null;
let overlayWindow: BrowserWindow | null = null;
let engine: Engine;
let quitting = false;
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
  mainWindow.on('closed', () => { mainWindow = null; app.quit(); });
  mainWindow.webContents.on('render-process-gone', () => { void engine.endSession(); });
  mainWindow.webContents.on('did-start-loading', () => {
    if (engine.state.session && !engine.state.session.endedAt) void engine.endSession();
  });
  loadWindow(mainWindow);
}
function toggleOverlay() {
  if (!overlayWindow) {
    const { x, y, width } = screen.getPrimaryDisplay().workArea;
    overlayWindow = new BrowserWindow({
      width: 480, height: 620, minWidth: 340, minHeight: 320, x: x + width - 510, y: y + 70,
      frame: false, alwaysOnTop: true, backgroundColor: '#1d1d1a', title: '面试工作台 · 参考回答',
      webPreferences: { preload: path.join(__dirname, 'preload.cjs'), contextIsolation: true, nodeIntegration: false, sandbox: true },
    });
    overlayWindow.on('closed', () => { overlayWindow = null; engine.state.overlayVisible = false; engine.emit(); });
    loadWindow(overlayWindow, true);
  } else if (overlayWindow.isVisible()) overlayWindow.hide();
  else overlayWindow.show();
  engine.state.overlayVisible = overlayWindow?.isVisible() ?? false;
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
  handle('session:new', () => engine.newSession());
  handle('session:end', () => engine.endSession());
  handle('session:open', id => engine.openSession(idSchema.parse(id)));
  handle('session:delete', id => engine.deleteSession(idSchema.parse(id)));
  handle('session:demo', () => engine.demo());
  handle('answer:start', request => engine.answer(answerSchema.parse(request)));
  handle('answer:cancel', () => engine.cancelAnswer());
  handle('audio:start', source => engine.startAudio(sourceSchema.parse(source)));
  handle('audio:stop', source => engine.stopAudio(sourceSchema.parse(source)));
  ipcMain.on('audio:data', (event, source, data) => {
    if (!isTrusted(event) || event.sender !== mainWindow?.webContents) return;
    const parsed = sourceSchema.safeParse(source);
    if (parsed.success && data instanceof ArrayBuffer && data.byteLength > 0 && data.byteLength <= 64000 && data.byteLength % 2 === 0) engine.sendAudio(parsed.data, data);
  });
  handle('overlay:toggle', toggleOverlay);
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
  engine = new Engine(new Store(app.getPath('userData'), codec), state => {
    for (const win of [mainWindow, overlayWindow]) if (win && !win.isDestroyed()) win.webContents.send('state:changed', state);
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
  engine.state.shortcutRegistered = globalShortcut.register('CommandOrControl+Shift+Space', toggleOverlay);
  globalShortcut.register('CommandOrControl+Enter', () => mainWindow?.webContents.send('shortcut:answer'));
}).catch(error => { dialog.showErrorBox('启动失败', friendlyError(error)); app.exit(1); });

app.on('before-quit', event => {
  if (!quitting && engine) {
    event.preventDefault(); quitting = true;
    globalShortcut.unregisterAll();
    void engine.shutdown().catch(error => dialog.showErrorBox('保存失败', friendlyError(error))).finally(() => app.quit());
  }
});
app.on('window-all-closed', () => app.quit());
