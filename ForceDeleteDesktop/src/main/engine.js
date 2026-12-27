'use strict';

const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');

const SYSTEM_ROOT_FILES = new Set([
  'bootmgr',
  'bootnxt',
  'boot.ini',
  'bootsect.bak',
  'pagefile.sys',
  'hiberfil.sys',
  'swapfile.sys',
]);

const SYSTEM_RESERVED_DIRS = new Set(['$recycle.bin', 'system volume information', 'recovery']);

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function stripLongPrefix(p) {
  if (/^\\\\\?\\/.test(p)) return p.slice(4);
  return p;
}

function toLong(p) {
  if (p.length < 240) return p;
  if (/^\\\\\?\\/.test(p)) return p;
  if (p.startsWith('\\\\')) return '\\\\?\\UNC\\' + p.slice(2);
  return '\\\\?\\' + p;
}

function normalizeInput(raw) {
  let p = String(raw == null ? '' : raw).trim();
  if (p.startsWith('"') && p.endsWith('"') && p.length > 1) p = p.slice(1, -1);
  p = stripLongPrefix(p);
  return path.resolve(p);
}

function parsePathsFromText(text) {
  const result = [];
  const source = String(text || '');
  const quoted = source.match(/"([^"]+)"/g);
  if (quoted && quoted.length > 0) {
    for (const q of quoted) {
      const v = q.slice(1, -1).trim();
      if (v) result.push(v);
    }
    return result;
  }
  for (const line of source.split(/\r?\n/)) {
    const v = line.trim();
    if (v) result.push(v);
  }
  return result;
}

// 返回 null 表示普通路径；kind: 'always' 绝对禁止（即使开启允许删除系统文件）；'system' 系统目录内文件（开启开关后允许）
function isProtectedSystemPath(input) {
  let full;
  try {
    full = path.resolve(stripLongPrefix(String(input || '').trim()));
  } catch {
    return { reason: '无效路径', kind: 'always' };
  }
  const lower = full.toLowerCase();
  const root = path.parse(full).root;
  if (lower.replace(/\\+$/, '') === root.replace(/\\+$/, '').toLowerCase()) {
    return { reason: '磁盘根目录', kind: 'always' };
  }
  const winDir = path.resolve(process.env.windir || 'C:\\Windows');
  const winLower = winDir.toLowerCase().replace(/\\+$/, '');
  if (lower === winLower) {
    return { reason: 'Windows 系统目录', kind: 'always' };
  }
  if (lower.startsWith(winLower + '\\')) {
    return { reason: 'Windows 系统目录', kind: 'system' };
  }
  const systemDrive = (process.env.SystemDrive || 'C:').toLowerCase();
  if (root.toLowerCase().replace(/\\+$/, '') === systemDrive) {
    const relative = full.slice(root.length);
    const first = relative.split(/[\\/]/)[0].toLowerCase();
    if (SYSTEM_RESERVED_DIRS.has(first)) {
      return { reason: '系统保留目录', kind: 'always' };
    }
    if (SYSTEM_ROOT_FILES.has(path.basename(full).toLowerCase())) {
      return { reason: '系统启动或分页文件', kind: 'always' };
    }
  }
  return null;
}

function checkSelfPath(fullPath, appDir) {
  if (!appDir) return null;
  const norm = (s) => String(s).replace(/[\\/]+$/, '').toLowerCase();
  const f = norm(fullPath);
  const a = norm(appDir);
  if (f === a || f.startsWith(a + '\\')) {
    return { reason: '本程序所在目录' };
  }
  if (a.startsWith(f + '\\')) {
    return { reason: '目标包含本程序所在目录' };
  }
  return null;
}

function measureDir(dir, limits = { maxEntries: 20000, maxMs: 1500 }) {
  let size = 0;
  let files = 0;
  let entries = 0;
  let truncated = false;
  const started = Date.now();
  const stack = [dir];
  while (stack.length > 0) {
    if (entries >= limits.maxEntries || Date.now() - started > limits.maxMs) {
      truncated = true;
      break;
    }
    const current = stack.pop();
    let list;
    try {
      list = fs.readdirSync(toLong(current), { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of list) {
      entries++;
      if (entries > limits.maxEntries) {
        truncated = true;
        break;
      }
      const child = path.join(current, entry.name);
      if (entry.isSymbolicLink()) continue;
      if (entry.isDirectory()) {
        stack.push(child);
      } else {
        files++;
        try {
          size += fs.statSync(toLong(child)).size;
        } catch {
          // 忽略无法读取的文件大小
        }
      }
    }
  }
  return { size, files, truncated };
}

function tryDelete(fullPath, isDir) {
  const target = toLong(fullPath);
  try {
    if (isDir) {
      fs.rmdirSync(target);
    } else {
      try {
        fs.unlinkSync(target);
      } catch (err) {
        if (err.code === 'EPERM' || err.code === 'EACCES') {
          try {
            fs.chmodSync(target, 0o666);
          } catch {
            // 只读属性清除失败时继续尝试删除
          }
          fs.unlinkSync(target);
        } else {
          throw err;
        }
      }
    }
    return { ok: true };
  } catch (err) {
    return { ok: false, error: err };
  }
}

class DeleteEngine {
  constructor({ helper, logger, appDir, emit }) {
    this.helper = helper;
    this.logger = logger;
    this.appDir = appDir;
    this.emit = emit || (() => {});
    this.abort = false;
    this.pendingSet = new Set();
    this.activeTopPath = '';
    this.lastOptions = {};
  }

  log(message, level = 'info') {
    const line = this.logger.write(message);
    this.emit({ type: 'log', line, level, message });
  }

  progress(message) {
    this.emit({ type: 'item-progress', path: this.activeTopPath, message });
  }

  cancel() {
    this.abort = true;
  }

  async inspect(rawPaths, options = {}) {
    const allowSystem = !!options.allowSystem;
    const results = [];
    for (const raw of rawPaths) {
      results.push(await this.inspectOne(raw, { allowSystem }));
    }
    return results;
  }

  async inspectOne(raw, options = {}) {
    const allowSystem = !!options.allowSystem;
    let full;
    try {
      full = normalizeInput(raw);
    } catch {
      return { path: String(raw), name: String(raw), refused: { reason: '无效路径' } };
    }
    const name = path.basename(full) || full;
    const base = {
      path: full,
      name,
      exists: false,
      isDir: false,
      size: 0,
      fileCount: 0,
      truncated: false,
      system: false,
      systemReason: '',
      refused: null,
    };

    const self = checkSelfPath(full, this.appDir);
    if (self) return { ...base, refused: self };
    const sys = isProtectedSystemPath(full);
    if (sys && (sys.kind === 'always' || !allowSystem)) {
      return { ...base, refused: { reason: sys.reason } };
    }

    let st;
    try {
      st = await this.helper.stat(full);
    } catch (err) {
      return { ...base, refused: { reason: `无法访问：${err.message}` } };
    }
    if (!st.ok) {
      return { ...base, refused: { reason: st.error === 'not_found' ? '目标不存在或不可访问' : st.message || '无法访问' } };
    }
    if (st.attributes && st.attributes.reparse) {
      return { ...base, exists: true, refused: { reason: '符号链接/重解析点不会跟随' } };
    }

    let system = false;
    let systemReason = '';
    if (sys && sys.kind === 'system') {
      system = true;
      systemReason = sys.reason;
    }
    if (st.attributes && st.attributes.system) {
      if (!allowSystem) {
        return { ...base, exists: true, refused: { reason: '带 Windows 系统文件属性' } };
      }
      system = true;
      systemReason = systemReason || '带 Windows 系统文件属性';
    }

    if (st.isDir) {
      const measured = measureDir(full);
      return {
        ...base,
        exists: true,
        isDir: true,
        size: measured.size,
        fileCount: measured.files,
        truncated: measured.truncated,
        system,
        systemReason,
      };
    }
    return { ...base, exists: true, isDir: false, size: st.size || 0, fileCount: 1, system, systemReason };
  }

  async processBatch(targets, options = {}) {
    this.abort = false;
    this.pendingSet = new Set();
    this.lastOptions = options;
    const results = [];
    const locked = [];

    for (const raw of targets) {
      const full = normalizeInput(raw);
      const name = path.basename(full) || full;
      if (this.abort) {
        const cancelled = { path: full, name, status: 'cancelled', message: '已取消' };
        results.push(cancelled);
        this.emit({ type: 'item-done', path: full, result: cancelled });
        continue;
      }
      this.activeTopPath = full;
      this.emit({ type: 'item-start', path: full });
      const result = await this.processPath(full, { topPath: full, options, depth: 0, resumeMode: false });
      result.path = full;
      result.name = name;
      if (result.status === 'locked') locked.push(result);
      results.push(result);
      this.emit({ type: 'item-done', path: full, result });
    }
    return { results, locked };
  }

  async processPath(fullPath, ctx) {
    const isTop = ctx.depth === 0;
    if (isTop && !ctx.resumeMode) {
      this.log(`开始处理：${fullPath}`, 'info');
    }

    const self = checkSelfPath(fullPath, this.appDir);
    if (self) {
      this.log(`拒绝（工具自身）：${fullPath}`, 'error');
      return { status: 'refused', path: fullPath, message: self.reason };
    }
    const sys = isProtectedSystemPath(fullPath);
    if (sys && (sys.kind === 'always' || !ctx.options.allowSystem)) {
      this.log(`拒绝（受保护系统位置）：${fullPath}`, 'error');
      return { status: 'refused', path: fullPath, message: sys.reason };
    }

    let st;
    try {
      st = await this.helper.stat(fullPath);
    } catch (err) {
      this.log(`处理失败（无法访问）：${fullPath}（${err.message}）`, 'error');
      return { status: 'failed', path: fullPath, message: '无法访问' };
    }
    if (!st.ok) {
      this.log(`处理失败（目标不存在/不可访问）：${fullPath}`, 'error');
      return { status: 'failed', path: fullPath, message: st.error === 'not_found' ? '目标不存在或不可访问' : st.message || '无法访问' };
    }
    if (st.attributes && st.attributes.reparse) {
      this.log(`拒绝（符号链接/重解析点）：${fullPath}`, 'error');
      return { status: 'refused', path: fullPath, message: '符号链接/重解析点不会跟随' };
    }
    if (st.attributes && st.attributes.system && !ctx.options.allowSystem) {
      this.log(`拒绝（系统文件属性）：${fullPath}`, 'error');
      return { status: 'refused', path: fullPath, message: '带 Windows 系统文件属性' };
    }
    if (isTop && ((sys && sys.kind === 'system') || (st.attributes && st.attributes.system))) {
      this.log(`警告：正在处理系统文件：${fullPath}`, 'warn');
    }

    if (st.isDir) {
      let children;
      try {
        children = fs.readdirSync(toLong(fullPath), { withFileTypes: true });
      } catch (err) {
        this.log(`无法列出目录内容：${fullPath}（${err.message}）`, 'error');
        return { status: 'failed', path: fullPath, isDir: true, message: '无法列出目录内容' };
      }

      const lockedChildren = [];
      let index = 0;
      for (const child of children) {
        if (this.abort) {
          return { status: 'cancelled', path: fullPath, isDir: true, message: '已取消' };
        }
        index++;
        const childPath = path.join(fullPath, child.name);
        if (isTop) {
          this.progress(`正在处理子项 ${index}/${children.length}：${child.name}`);
        }
        const childResult = await this.processPath(childPath, { ...ctx, depth: ctx.depth + 1 });
        if (childResult.status === 'locked') {
          lockedChildren.push(childResult);
        }
      }

      if (lockedChildren.length > 0) {
        const lockers = [];
        const seen = new Set();
        const lockedPaths = [];
        for (const child of lockedChildren) {
          const paths = child.lockedPaths && child.lockedPaths.length ? child.lockedPaths : [child.path];
          for (const p of paths) lockedPaths.push(p);
          for (const locker of child.lockers || []) {
            const key = `${locker.pid}:${locker.startTime}`;
            if (!seen.has(key)) {
              seen.add(key);
              lockers.push(locker);
            }
          }
        }
        return {
          status: 'locked',
          path: fullPath,
          isDir: true,
          lockers,
          lockedPaths,
          message: `文件夹内有 ${lockedPaths.length} 个被占用的项目`,
        };
      }

      let remaining;
      try {
        remaining = fs.readdirSync(toLong(fullPath));
      } catch (err) {
        this.log(`无法确认目录剩余内容，保留该目录：${fullPath}`, 'error');
        return { status: 'kept', path: fullPath, isDir: true, message: '无法确认目录剩余内容' };
      }
      if (remaining.length > 0) {
        const allPending = remaining.every((name) => this.pendingSet.has(path.join(fullPath, name).toLowerCase()));
        if (allPending) {
          this.log(`剩余子项均已登记重启删除，将当前目录一并登记：${fullPath}`, 'warn');
          const reg = await this.registerPending(fullPath);
          if (reg.status === 'pending') {
            return { status: 'pending', path: fullPath, isDir: true, message: '子项已登记，目录一并登记重启删除', verified: reg.verified };
          }
          this.log(`目录登记重启删除失败，保留目录：${fullPath}`, 'error');
          return { status: 'kept', path: fullPath, isDir: true, message: '目录登记重启删除失败' };
        }
        this.log(`保留（子项未能删除）：${fullPath}`, 'warn');
        return { status: 'kept', path: fullPath, isDir: true, message: `目录仍有 ${remaining.length} 项未能删除` };
      }

      const del = tryDelete(fullPath, true);
      if (del.ok) {
        this.log(`已删除：${fullPath}`, 'ok');
        return { status: 'deleted', path: fullPath, isDir: true, message: '已删除' };
      }

      const closed = await this.closeExplorerFor(fullPath);
      if (closed > 0) {
        this.log(`已关闭 ${closed} 个打开该文件夹的资源管理器窗口，正在重试删除...`, 'warn');
        await sleep(600);
        const retry = tryDelete(fullPath, true);
        if (retry.ok) {
          this.log(`已删除（关闭资源管理器窗口后）：${fullPath}`, 'ok');
          return { status: 'deleted', path: fullPath, isDir: true, message: '已关闭资源管理器窗口后删除' };
        }
      }
      return await this.handleLocked(fullPath, true, ctx);
    }

    const del = tryDelete(fullPath, false);
    if (del.ok) {
      this.log(`已删除：${fullPath}`, 'ok');
      return { status: 'deleted', path: fullPath, isDir: false, message: '已删除' };
    }
    return await this.handleLocked(fullPath, false, ctx);
  }

  async closeExplorerFor(fullPath) {
    try {
      const res = await this.helper.closeExplorer(fullPath);
      return res.ok ? res.closed || 0 : 0;
    } catch {
      return 0;
    }
  }

  async tryUnlock(fullPath) {
    try {
      const res = await this.helper.unlock(fullPath);
      if (res.ok && res.closed && res.closed.length > 0) {
        const parts = res.closed.map((c) => `${c.name || '进程'}(PID ${c.pid})×${c.count}`).join('、');
        this.log(`已解除占用（关闭句柄）：${parts} 目标：${fullPath}`, 'ok');
        return true;
      }
      if (res.ok) {
        this.log(`未找到可关闭的文件句柄：${fullPath}`, 'info');
      } else {
        this.log(`解除占用失败：${fullPath}（${res.message || res.error}）`, 'warn');
      }
    } catch (err) {
      this.log(`解除占用失败：${fullPath}（${err.message}）`, 'warn');
    }
    return false;
  }

  async stopServiceSafe(serviceName) {
    try {
      return await this.helper.stopService(serviceName);
    } catch (err) {
      return { ok: false, error: 'exception', message: err.message };
    }
  }

  restartExplorer() {
    try {
      const child = spawn('explorer.exe', [], { detached: true, stdio: 'ignore' });
      child.unref();
      this.log('已重新启动资源管理器', 'info');
    } catch (err) {
      this.log(`重新启动资源管理器失败：${err.message}`, 'warn');
    }
  }

  async handleLocked(fullPath, isDir, ctx) {
    this.progress('检测占用进程…');
    let lockers = [];
    try {
      const res = await this.helper.lockers(fullPath);
      if (res.ok) {
        lockers = res.lockers || [];
      } else {
        this.log(`无法查询占用进程：${fullPath}（${res.message || res.error}）`, 'warn');
      }
    } catch (err) {
      this.log(`无法查询占用进程：${fullPath}（${err.message}）`, 'warn');
    }

    const selectable = lockers.filter((l) => l.canKill || l.canStopService || l.special === 'explorer');
    if (!ctx.resumeMode && selectable.length > 0) {
      return {
        status: 'locked',
        path: fullPath,
        isDir,
        lockers,
        message: '被占用，等待确认是否结束占用进程',
      };
    }

    this.progress('尝试解除占用…');
    const unlocked = await this.tryUnlock(fullPath);
    if (unlocked) {
      const retry = tryDelete(fullPath, isDir);
      if (retry.ok) {
        this.log(`已删除（解除占用后）：${fullPath}`, 'ok');
        return { status: 'deleted', path: fullPath, isDir, message: '已解除占用后删除' };
      }
    }

    const services = lockers.filter((l) => l.canStopService && l.service);
    if (services.length > 0) {
      for (const locker of services) {
        this.progress(`停止服务 ${locker.service}…`);
        const stop = await this.stopServiceSafe(locker.service);
        if (stop.ok) {
          this.log(`已停止服务 ${locker.service}（PID=${locker.pid}）目标：${fullPath}`, 'ok');
        } else {
          this.log(`无法停止服务 ${locker.service}：${stop.message || stop.error}`, 'warn');
        }
      }
      await sleep(500);
      const retry = tryDelete(fullPath, isDir);
      if (retry.ok) {
        this.log(`已删除（停止服务后）：${fullPath}`, 'ok');
        return { status: 'deleted', path: fullPath, isDir, message: '已停止服务后删除' };
      }
    }

    if (ctx.options.autoPending === false) {
      this.log(`保留（被占用且未启用自动登记）：${fullPath}`, 'warn');
      return {
        status: 'kept',
        path: fullPath,
        isDir,
        lockers,
        message: '被占用且未能直接解除',
      };
    }

    const reg = await this.registerPending(fullPath);
    if (reg.status === 'pending') {
      return { status: 'pending', path: fullPath, isDir, lockers, message: reg.message, verified: reg.verified };
    }
    return { status: 'failed', path: fullPath, isDir, lockers, message: reg.message };
  }

  async registerPending(fullPath) {
    this.progress('登记重启删除…');
    const allowSystem = !!(this.lastOptions && this.lastOptions.allowSystem);
    let res;
    try {
      const job = await this.helper.runAdmin([{ type: 'registerPending', path: fullPath, allowSystem }]);
      if (!job.ok) {
        res = { ok: false, error: job.error, message: job.message };
      } else {
        res = job.results[0] || { ok: false, error: 'worker_failed', message: '未返回结果' };
      }
    } catch (err) {
      res = { ok: false, error: 'exception', message: err.message };
    }

    if (res.ok) {
      this.pendingSet.add(fullPath.toLowerCase());
      this.log(`已登记重启后彻底删除：${fullPath}`, 'warn');
      return {
        status: 'pending',
        verified: res.verified !== false,
        message: res.verified === false ? '已登记重启删除（未回读验证）' : '已登记重启后彻底删除',
      };
    }
    let message = res.message || '登记重启删除失败';
    if (res.error === 'cancelled' || res.error === 'need_admin') {
      message = '需要管理员授权登记重启删除（已取消授权）';
    }
    this.log(`登记重启删除失败：${fullPath}（${message}）`, 'error');
    return { status: 'failed', message };
  }

  async registerPendingTree(fullPath) {
    let st;
    try {
      st = await this.helper.stat(fullPath);
    } catch (err) {
      return { status: 'failed', message: err.message };
    }
    if (!st.ok) {
      return { status: 'failed', message: st.error === 'not_found' ? '目标不存在或不可访问' : st.message || '无法访问' };
    }
    if (!st.isDir) {
      return await this.registerPending(fullPath);
    }

    let entries = [];
    try {
      entries = fs.readdirSync(toLong(fullPath), { withFileTypes: true });
    } catch {
      entries = [];
    }
    let pendingCount = 0;
    let failedCount = 0;
    for (const entry of entries) {
      const child = path.join(fullPath, entry.name);
      const r = await this.registerPendingTree(child);
      if (r.status === 'pending') pendingCount++;
      else failedCount++;
    }
    if (failedCount > 0) {
      if (pendingCount > 0) {
        return { status: 'pending', message: `已登记 ${pendingCount} 个子项重启删除，${failedCount} 项未能登记` };
      }
      return { status: 'failed', message: '子项无法登记重启删除' };
    }
    return await this.registerPending(fullPath);
  }

  async resumeLocked(lockedItems, decisions) {
    const results = [];
    for (const item of lockedItems) {
      const decision = (decisions && decisions[item.path]) || { action: 'cancel' };
      this.activeTopPath = item.path;
      this.emit({ type: 'item-start', path: item.path });
      let result;

      if (decision.action === 'pending') {
        const reg = await this.registerPendingTree(item.path);
        result = { status: reg.status, message: reg.message, verified: reg.verified };
      } else if (decision.action === 'unlock') {
        const unlocked = await this.tryUnlock(item.path);
        if (unlocked) {
          const retry = await this.processPath(item.path, {
            topPath: item.path,
            options: this.lastOptions,
            depth: 0,
            resumeMode: true,
          });
          result = {
            status: retry.status,
            message: retry.status === 'deleted' ? '已解除占用后删除' : retry.message,
            verified: retry.verified,
          };
        } else {
          const reg = await this.registerPendingTree(item.path);
          result = {
            status: reg.status,
            message: reg.status === 'pending' ? '未能解除占用，已登记重启删除' : reg.message,
            verified: reg.verified,
          };
        }
      } else if (decision.action === 'kill') {
        const pids = new Set((decision.pids || []).map(Number));
        const selected = (item.lockers || []).filter(
          (l) => pids.has(l.pid) && (l.canKill || l.canStopService || l.special === 'explorer')
        );
        if (selected.length === 0) {
          this.log(`保留（未选择可处理的占用进程）：${item.path}`, 'warn');
          result = { status: 'cancelled', message: '未选择可处理的占用进程' };
        } else {
          const elevatedActions = [];
          let changed = false;
          for (const locker of selected) {
            if (locker.special === 'explorer') {
              let res;
              try {
                res = await this.helper.kill(locker.pid, locker.startTime);
              } catch (err) {
                res = { ok: false, error: 'exception', message: err.message };
              }
              if (res.ok) {
                changed = true;
                this.log(`已结束占用进程 PID=${locker.pid} (${locker.name}) 目标：${item.path}`, 'ok');
                this.restartExplorer();
              } else if (res.error === 'access_denied') {
                elevatedActions.push({ type: 'kill', pid: locker.pid, startTime: locker.startTime, path: item.path, special: 'explorer' });
              } else {
                this.log(`无法结束 PID ${locker.pid}：${res.message || res.error}`, 'warn');
              }
            } else if (locker.canStopService && locker.service && !locker.canKill) {
              if (!this.helper.canAdmin()) {
                elevatedActions.push({ type: 'stopService', service: locker.service, path: item.path });
              } else {
                const stop = await this.stopServiceSafe(locker.service);
                if (stop.ok) {
                  changed = true;
                  this.log(`已停止服务 ${locker.service}（PID=${locker.pid}）目标：${item.path}`, 'ok');
                } else {
                  this.log(`无法停止服务 ${locker.service}：${stop.message || stop.error}`, 'warn');
                }
              }
            } else if (locker.canKill) {
              let res;
              try {
                res = await this.helper.kill(locker.pid, locker.startTime);
              } catch (err) {
                res = { ok: false, error: 'exception', message: err.message };
              }
              if (res.ok) {
                changed = true;
                this.log(`已结束占用进程 PID=${locker.pid} (${locker.name}) 目标：${item.path}`, 'ok');
              } else if (res.error === 'access_denied') {
                elevatedActions.push({ type: 'kill', pid: locker.pid, startTime: locker.startTime, path: item.path });
              } else {
                this.log(`无法结束 PID ${locker.pid}：${res.message || res.error}`, 'warn');
              }
            }
          }

          if (elevatedActions.length > 0) {
            let job;
            try {
              job = await this.helper.runAdmin(elevatedActions);
            } catch (err) {
              job = { ok: false, error: 'exception', message: err.message };
            }
            if (!job.ok) {
              this.log(`管理员操作失败：${job.message || job.error}`, 'error');
            } else {
              job.results.forEach((r, i) => {
                const action = elevatedActions[i];
                if (r.ok) {
                  changed = true;
                  if (action.type === 'kill') {
                    this.log(`已结束占用进程 PID=${action.pid} 目标：${item.path}`, 'ok');
                    if (action.special === 'explorer') this.restartExplorer();
                  } else if (action.type === 'stopService') {
                    this.log(`已停止服务 ${action.service} 目标：${item.path}`, 'ok');
                  }
                } else {
                  this.log(`管理员操作未成功：${r.message || r.error}`, 'warn');
                }
              });
            }
          }

          if (changed) await sleep(700);
          const retry = await this.processPath(item.path, {
            topPath: item.path,
            options: this.lastOptions,
            depth: 0,
            resumeMode: true,
          });
          result = { status: retry.status, message: retry.message, verified: retry.verified };
          if (retry.status === 'pending') {
            result.message = '占用进程已处理，但仍无法当场删除，已登记重启删除';
          }
        }
      } else {
        this.log(`保留（用户未确认结束进程）：${item.path}`, 'warn');
        result = { status: 'cancelled', message: '已保留，未结束占用进程' };
      }

      result.path = item.path;
      result.name = path.basename(item.path) || item.path;
      results.push(result);
      this.emit({ type: 'item-done', path: item.path, result });
    }
    return { results };
  }

  async pendingList() {
    const res = await this.helper.pendingList();
    if (!res.ok) throw new Error(res.message || '读取重启删除队列失败');
    return res.entries || [];
  }

  async pendingCancel(index) {
    try {
      const job = await this.helper.runAdmin([{ type: 'pendingCancel', index: String(index) }]);
      if (!job.ok) return { ok: false, error: job.error, message: job.message };
      return job.results[0] || { ok: false, error: 'worker_failed', message: '未返回结果' };
    } catch (err) {
      return { ok: false, error: 'exception', message: err.message };
    }
  }
}

module.exports = {
  DeleteEngine,
  normalizeInput,
  parsePathsFromText,
  isProtectedSystemPath,
  checkSelfPath,
  measureDir,
  tryDelete,
  toLong,
  stripLongPrefix,
};
