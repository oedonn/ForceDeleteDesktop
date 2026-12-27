'use strict';

const { contextBridge, ipcRenderer, webUtils } = require('electron');

function subscribe(channel, callback) {
  const listener = (_event, payload) => callback(payload);
  ipcRenderer.on(channel, listener);
  return () => ipcRenderer.removeListener(channel, listener);
}

contextBridge.exposeInMainWorld('api', {
  getInfo: () => ipcRenderer.invoke('app:info'),
  getAdminStatus: () => ipcRenderer.invoke('admin:status'),
  authorizeAdmin: () => ipcRenderer.invoke('admin:authorize'),
  revokeAdmin: () => ipcRenderer.invoke('admin:revoke'),
  onAdminChanged: (callback) => subscribe('admin:changed', callback),
  pickFiles: () => ipcRenderer.invoke('dialog:pick-files'),
  pickFolder: () => ipcRenderer.invoke('dialog:pick-folder'),
  inspect: (paths) => ipcRenderer.invoke('targets:inspect', paths),
  startDelete: (paths, options) => ipcRenderer.invoke('targets:start', paths, options),
  resumeLocked: (lockedItems, decisions) => ipcRenderer.invoke('targets:resume', lockedItems, decisions),
  cancelDelete: () => ipcRenderer.invoke('targets:cancel'),
  pendingList: () => ipcRenderer.invoke('pending:list'),
  pendingCancel: (index) => ipcRenderer.invoke('pending:cancel', index),
  readLogs: (limit) => ipcRenderer.invoke('logs:read', limit),
  clearLogs: () => ipcRenderer.invoke('logs:clear'),
  openLog: () => ipcRenderer.invoke('logs:open'),
  getSettings: () => ipcRenderer.invoke('settings:get'),
  setSettings: (patch) => ipcRenderer.invoke('settings:set', patch),
  showInFolder: (targetPath) => ipcRenderer.invoke('shell:show-item', targetPath),
  readClipboard: () => ipcRenderer.invoke('clipboard:read'),
  writeClipboard: (text) => ipcRenderer.invoke('clipboard:write', text),
  parsePaths: (text) => ipcRenderer.invoke('paths:parse', text),
  setOverlayTheme: (dark) => ipcRenderer.send('ui:theme', dark),
  getPathForFile: (file) => webUtils.getPathForFile(file),
  onEngineEvent: (callback) => subscribe('engine:event', callback),
  onInitialPaths: (callback) => subscribe('app:initial-paths', callback),
  onSystemTheme: (callback) => subscribe('system-theme-changed', callback),
});
