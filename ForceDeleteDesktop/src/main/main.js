'use strict';

const { app, BrowserWindow, ipcMain, dialog, shell, nativeTheme, Menu, clipboard } = require('electron');
const fs = require('fs');
const path = require('path');

const { Helper } = require('./helper');
const { Logger } = require('./logger');
const { Store } = require('./store');
const { DeleteEngine, parsePathsFromText } = require('./engine');

const APP_TITLE = '强制删除';

app.commandLine.appendSwitch('disable-backgrounding-occluded-windows');
app.commandLine.appendSwitch('disable-renderer-backgrounding');
app.commandLine.appendSwitch('disable-features', 'CalculateNativeWinOcclusion');

let mainWindow = null;
let helper = null;
let engine = null;
let logger = null;
let store = null;
let pendingInitialPaths = [];

function resolveHelperPath() {
  if (app.isPackaged) {
    return path.join(process.resourcesPath, 'helper', 'ForceDeleteHelper.exe');
  }
  return path.join(__dirname, '..', '..', 'helper', 'ForceDeleteHelper.exe');
}

function resolveAppDir() {
  return app.isPackaged ? path.dirname(app.getPath('exe')) : path.resolve(__dirname, '..', '..');
}

function resolveIconPath() {
  const candidates = [
    path.join(__dirname, '..', '..', 'build', 'icon.ico'),
    path.join(process.resourcesPath || '', 'icon.ico'),
  ];
  return candidates.find((p) => fs.existsSync(p));
}

function extractPathsFromArgv(argv) {
  const result = [];
  for (let i = 1; i < argv.length; i++) {
    const arg = argv[i];
    if (!arg || arg.startsWith('-')) continue;
    if (arg === '.' || arg === '..') continue;
    try {
      if (fs.existsSync(arg)) result.push(path.resolve(arg));
    } catch {
      // 忽略无法解析的参数
    }
  }
  return result;
}

function overlayColors(dark) {
  return {
    color: dark ? '#15171b' : '#f3f4f6',
    symbolColor: dark ? '#e6e8eb' : '#1c1f24',
  };
}

function createWindow() {
  const state = store.getWindowState();
  const settings = store.getSettings();
  const dark = settings.theme === 'dark' || (settings.theme === 'system' && nativeTheme.shouldUseDarkColors);
  const colors = overlayColors(dark);

  mainWindow = new BrowserWindow({
    width: state.width || 1080,
    height: state.height || 760,
    x: Number.isFinite(state.x) ? state.x : undefined,
    y: Number.isFinite(state.y) ? state.y : undefined,
    minWidth: 920,
    minHeight: 640,
    show: false,
    backgroundColor: dark ? '#15171b' : '#f3f4f6',
    title: APP_TITLE,
    icon: resolveIconPath(),
    titleBarStyle: 'hidden',
    titleBarOverlay: {
      color: colors.color,
      symbolColor: colors.symbolColor,
      height: 44,
    },
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
      spellcheck: false,
      backgroundThrottling: false,
    },
  });

  if (state.maximized) mainWindow.maximize();

  mainWindow.loadFile(path.join(__dirname, '..', 'renderer', 'index.html'));

  mainWindow.once('ready-to-show', () => {
    mainWindow.show();
    if (pendingInitialPaths.length > 0) {
      mainWindow.webContents.send('app:initial-paths', pendingInitialPaths);
      pendingInitialPaths = [];
    }
    setTimeout(() => {
      maybePromptAdmin().catch(() => {
        // 忽略授权询问失败
      });
    }, 500);
  });

  mainWindow.on('close', () => {
    try {
      const bounds = mainWindow.getNormalBounds();
      store.setWindowState({
        width: bounds.width,
        height: bounds.height,
        x: bounds.x,
        y: bounds.y,
        maximized: mainWindow.isMaximized(),
      });
    } catch {
      // 忽略窗口状态保存失败
    }
  });

  mainWindow.on('closed', () => {
    mainWindow = null;
  });

  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });

  mainWindow.webContents.on('will-navigate', (event, url) => {
    if (!url.startsWith('file://')) {
      event.preventDefault();
      if (/^https?:\/\//i.test(url)) shell.openExternal(url);
    }
  });
}

function sendEngineEvent(event) {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('engine:event', event);
  }
}

function adminStatus() {
  return {
    processAdmin: helper.processAdmin,
    serverActive: !!helper.adminServer,
    canAdmin: helper.canAdmin(),
  };
}

function sendAdminChanged() {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('admin:changed', adminStatus());
  }
}

async function authorizeAdmin() {
  if (helper.canAdmin()) return { ok: true, already: true };
  const res = await helper.startAdminServer();
  if (res.ok) sendAdminChanged();
  return res;
}

async function maybePromptAdmin() {
  if (helper.processAdmin) return;
  const settings = store.getSettings();
  if (settings.adminPromptDismissed) return;
  if (process.argv.includes('--no-admin-prompt') || process.env.FD_NO_ADMIN_PROMPT === '1') return;
  if (!mainWindow || mainWindow.isDestroyed()) return;

  const res = await dialog.showMessageBox(mainWindow, {
    type: 'question',
    title: '管理员权限',
    message: '是否授权本程序管理员权限？',
    detail:
      '授权后，删除系统文件、结束高权限进程、解除占用、登记重启删除等操作将直接执行，不再每次询问。\n\n' +
      'Windows 会弹出授权确认（标准账户可能需要输入管理员账户密码）。\n' +
      '不授权也可以正常使用，需要时仍会单独请求授权。',
    buttons: ['授权管理员权限', '暂不授权'],
    defaultId: 0,
    cancelId: 1,
    checkboxLabel: '下次启动不再询问',
    checkboxChecked: false,
    noLink: true,
  });

  if (res.checkboxChecked) {
    store.setSettings({ adminPromptDismissed: true });
  }
  if (res.response === 0) {
    const result = await authorizeAdmin();
    if (result.ok) {
      sendEngineEvent({ type: 'admin-notice', level: 'ok', message: '已获得管理员权限，后续操作不再询问' });
    } else if (result.error === 'cancelled') {
      sendEngineEvent({ type: 'admin-notice', level: 'warn', message: '已取消管理员授权，继续以标准权限运行' });
    } else {
      sendEngineEvent({ type: 'admin-notice', level: 'error', message: `管理员授权失败：${result.message || result.error}` });
    }
  }
}

function registerIpc() {
  ipcMain.handle('app:info', () => ({
    version: app.getVersion(),
    isAdmin: helper.processAdmin,
    ...adminStatus(),
    appDir: resolveAppDir(),
    logFile: logger.logFile,
    dataDir: app.getPath('userData'),
    packaged: app.isPackaged,
  }));

  ipcMain.handle('admin:status', () => adminStatus());

  ipcMain.handle('admin:authorize', async () => {
    const res = await authorizeAdmin();
    if (!res.ok) {
      return { ok: false, error: res.error, message: res.message || '' };
    }
    return { ok: true, ...adminStatus() };
  });

  ipcMain.handle('admin:revoke', async () => {
    await helper.stopAdminServer();
    sendAdminChanged();
    return { ok: true, ...adminStatus() };
  });

  ipcMain.handle('dialog:pick-files', async () => {
    const res = await dialog.showOpenDialog(mainWindow, {
      title: '选择要删除的文件',
      properties: ['openFile', 'multiSelections'],
      buttonLabel: '添加',
    });
    return res.canceled ? [] : res.filePaths;
  });

  ipcMain.handle('dialog:pick-folder', async () => {
    const res = await dialog.showOpenDialog(mainWindow, {
      title: '选择要删除的文件夹',
      properties: ['openDirectory', 'multiSelections'],
      buttonLabel: '添加',
    });
    return res.canceled ? [] : res.filePaths;
  });

  ipcMain.handle('targets:inspect', async (_event, paths) => {
    const list = Array.isArray(paths) ? paths.filter((p) => typeof p === 'string') : [];
    const settings = store.getSettings();
    return engine.inspect(list, { allowSystem: !!settings.allowSystem });
  });

  ipcMain.handle('targets:start', async (_event, paths, options) => {
    const list = Array.isArray(paths) ? paths.filter((p) => typeof p === 'string') : [];
    const settings = store.getSettings();
    const opts = {
      autoPending: options && options.autoPending !== false,
      allowSystem: !!settings.allowSystem,
    };
    return engine.processBatch(list, opts);
  });

  ipcMain.handle('targets:resume', async (_event, lockedItems, decisions) => {
    const items = Array.isArray(lockedItems) ? lockedItems : [];
    const map = decisions && typeof decisions === 'object' ? decisions : {};
    return engine.resumeLocked(items, map);
  });

  ipcMain.handle('targets:cancel', () => {
    engine.cancel();
    return true;
  });

  ipcMain.handle('pending:list', async () => {
    try {
      return { ok: true, entries: await engine.pendingList() };
    } catch (err) {
      return { ok: false, error: err.message, entries: [] };
    }
  });

  ipcMain.handle('pending:cancel', async (_event, index) => {
    return engine.pendingCancel(String(index));
  });

  ipcMain.handle('logs:read', (_event, limit) => logger.read(Number(limit) || 500));

  ipcMain.handle('logs:clear', () => {
    logger.clear();
    return true;
  });

  ipcMain.handle('logs:open', async () => {
    try {
      if (fs.existsSync(logger.logFile)) {
        shell.showItemInFolder(logger.logFile);
      } else {
        await shell.openPath(logger.logDir);
      }
      return true;
    } catch {
      return false;
    }
  });

  ipcMain.handle('settings:get', () => store.getSettings());

  ipcMain.handle('settings:set', (_event, patch) => {
    const allowed = {};
    if (patch && typeof patch === 'object') {
      if (['system', 'light', 'dark'].includes(patch.theme)) allowed.theme = patch.theme;
      if (typeof patch.confirmBeforeDelete === 'boolean') allowed.confirmBeforeDelete = patch.confirmBeforeDelete;
      if (typeof patch.autoPending === 'boolean') allowed.autoPending = patch.autoPending;
      if (typeof patch.allowSystem === 'boolean') allowed.allowSystem = patch.allowSystem;
      if (typeof patch.adminPromptDismissed === 'boolean') allowed.adminPromptDismissed = patch.adminPromptDismissed;
    }
    return store.setSettings(allowed);
  });

  ipcMain.handle('shell:show-item', (_event, targetPath) => {
    if (typeof targetPath !== 'string' || !targetPath) return false;
    try {
      if (fs.existsSync(targetPath)) {
        shell.showItemInFolder(targetPath);
      } else {
        const parent = path.dirname(targetPath);
        if (fs.existsSync(parent)) shell.openPath(parent);
      }
      return true;
    } catch {
      return false;
    }
  });

  ipcMain.handle('clipboard:read', () => clipboard.readText());

  ipcMain.handle('clipboard:write', (_event, text) => {
    clipboard.writeText(String(text == null ? '' : text));
    return true;
  });

  ipcMain.handle('paths:parse', (_event, text) => parsePathsFromText(text));

  ipcMain.on('ui:theme', (_event, dark) => {
    if (!mainWindow || mainWindow.isDestroyed()) return;
    const colors = overlayColors(!!dark);
    try {
      mainWindow.setTitleBarOverlay({
        color: colors.color,
        symbolColor: colors.symbolColor,
        height: 44,
      });
      mainWindow.setBackgroundColor(dark ? '#15171b' : '#f3f4f6');
    } catch {
      // 忽略主题更新失败
    }
  });
}

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', (_event, argv) => {
    if (!mainWindow) return;
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.show();
    mainWindow.focus();
    const paths = extractPathsFromArgv(argv);
    if (paths.length > 0) {
      mainWindow.webContents.send('app:initial-paths', paths);
    }
  });

  app.whenReady().then(async () => {
    Menu.setApplicationMenu(null);

    store = new Store(app.getPath('userData'));
    logger = new Logger(path.join(app.getPath('userData'), 'logs'));
    helper = new Helper(resolveHelperPath());
    try {
      await helper.init();
    } catch (err) {
      dialog.showErrorBox('强制删除', `无法加载辅助程序：${err.message}\n请确认 helper/ForceDeleteHelper.exe 存在。`);
      app.quit();
      return;
    }
    engine = new DeleteEngine({
      helper,
      logger,
      appDir: resolveAppDir(),
      emit: sendEngineEvent,
    });

    pendingInitialPaths = extractPathsFromArgv(process.argv);

    registerIpc();
    createWindow();

    nativeTheme.on('updated', () => {
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send('system-theme-changed', nativeTheme.shouldUseDarkColors);
      }
    });

    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) createWindow();
    });
  });

  app.on('before-quit', () => {
    if (helper) helper.stopAdminServer();
  });

  app.on('window-all-closed', () => {
    app.quit();
  });
}
