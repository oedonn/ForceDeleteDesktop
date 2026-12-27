'use strict';

const fs = require('fs');
const path = require('path');

function pad(n) {
  return String(n).padStart(2, '0');
}

function formatTime(date = new Date()) {
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}

class Logger {
  constructor(logDir) {
    this.logDir = logDir;
    this.logFile = path.join(logDir, '删除记录.log');
    fs.mkdirSync(logDir, { recursive: true });
  }

  write(message) {
    const line = `[${formatTime()}] ${message}`;
    try {
      fs.appendFileSync(this.logFile, line + '\n', 'utf8');
    } catch {
      // 日志写入失败不影响删除功能
    }
    return line;
  }

  read(limit = 400) {
    try {
      const text = fs.readFileSync(this.logFile, 'utf8');
      const lines = text.split(/\r?\n/).filter((l) => l.trim());
      return lines.slice(-limit).reverse();
    } catch {
      return [];
    }
  }

  clear() {
    try {
      fs.writeFileSync(this.logFile, '', 'utf8');
    } catch {
      // 忽略
    }
  }
}

module.exports = { Logger, formatTime };
