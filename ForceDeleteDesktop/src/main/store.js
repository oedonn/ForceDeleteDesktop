'use strict';

const fs = require('fs');
const path = require('path');

const DEFAULT_SETTINGS = {
  theme: 'system',
  confirmBeforeDelete: true,
  autoPending: true,
  allowSystem: false,
  adminPromptDismissed: false,
};

class Store {
  constructor(dataDir) {
    this.dataDir = dataDir;
    this.settingsFile = path.join(dataDir, 'settings.json');
    this.windowFile = path.join(dataDir, 'window.json');
    fs.mkdirSync(dataDir, { recursive: true });
  }

  _readJson(file, fallback) {
    try {
      return { ...fallback, ...JSON.parse(fs.readFileSync(file, 'utf8')) };
    } catch {
      return { ...fallback };
    }
  }

  _writeJson(file, data) {
    try {
      fs.writeFileSync(file, JSON.stringify(data, null, 2), 'utf8');
    } catch {
      // 忽略写入失败
    }
  }

  getSettings() {
    return this._readJson(this.settingsFile, DEFAULT_SETTINGS);
  }

  setSettings(patch) {
    const next = { ...this.getSettings(), ...patch };
    this._writeJson(this.settingsFile, next);
    return next;
  }

  getWindowState() {
    return this._readJson(this.windowFile, { width: 1080, height: 760, x: null, y: null, maximized: false });
  }

  setWindowState(state) {
    this._writeJson(this.windowFile, state);
  }
}

module.exports = { Store, DEFAULT_SETTINGS };
