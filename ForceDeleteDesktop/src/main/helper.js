'use strict';

const { execFile, spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

class Helper {
  constructor(exePath) {
    this.exePath = exePath;
    this.processAdmin = false;
    this.isAdmin = false;
    this.adminServer = null;
    this.jobCounter = 0;
  }

  async init() {
    const res = await this.run(['is-admin']);
    this.processAdmin = !!res.admin;
    this.isAdmin = this.processAdmin;
    return this.processAdmin;
  }

  canAdmin() {
    return this.processAdmin || !!this.adminServer;
  }

  run(args, options = {}) {
    return new Promise((resolve, reject) => {
      execFile(
        this.exePath,
        args,
        {
          windowsHide: true,
          encoding: 'utf8',
          timeout: options.timeout || 30000,
          maxBuffer: 32 * 1024 * 1024,
        },
        (err, stdout, stderr) => {
          if (err && !stdout) {
            reject(new Error(`辅助程序调用失败：${err.message}${stderr ? ` ${stderr.trim()}` : ''}`));
            return;
          }
          try {
            resolve(JSON.parse(stdout));
          } catch (parseErr) {
            reject(new Error(`辅助程序输出无法解析：${String(stdout).slice(0, 200)}`));
          }
        }
      );
    });
  }

  stat(targetPath) {
    return this.run(['stat', targetPath]);
  }

  lockers(targetPath) {
    return this.run(['lockers', targetPath], { timeout: 45000 });
  }

  closeExplorer(targetPath) {
    return this.run(['close-explorer', targetPath], { timeout: 45000 });
  }

  pendingList() {
    return this.run(['pending-list']);
  }

  pendingCancel(index) {
    return this.run(['pending-cancel', String(index)]);
  }

  registerPending(targetPath, allowSystem) {
    return this.run(['register-pending', targetPath, allowSystem ? '1' : '0']);
  }

  kill(pid, startTime) {
    return this.run(['kill', String(pid), String(startTime)]);
  }

  deletePath(targetPath, allowSystem) {
    return this.run(['delete', targetPath, allowSystem ? '1' : '0']);
  }

  async unlock(targetPath) {
    if (this.processAdmin) {
      return this.run(['unlock', targetPath], { timeout: 60000 });
    }
    if (this.adminServer) {
      const job = await this._serverJob([{ type: 'unlock', path: targetPath }], { timeout: 60000 });
      if (job.ok) return job.results[0] || { ok: false, error: 'worker_failed', message: '未返回结果' };
      return { ok: false, error: job.error, message: job.message };
    }
    return this.run(['unlock', targetPath], { timeout: 60000 });
  }

  async stopService(serviceName) {
    const job = await this.runAdmin([{ type: 'stopService', service: serviceName }], { timeout: 30000 });
    if (!job.ok) return { ok: false, error: job.error, message: job.message };
    return job.results[0] || { ok: false, error: 'worker_failed', message: '未返回结果' };
  }

  async startAdminServer() {
    if (this.processAdmin) return { ok: true, already: true };
    if (this.adminServer) return { ok: true, already: true };
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fd-admin-'));
    let res;
    try {
      res = await this.run(['start-server', dir, String(process.pid)], { timeout: 180000 });
    } catch (err) {
      res = { ok: false, error: 'exception', message: err.message };
    }
    if (!res.ok) {
      try {
        fs.rmSync(dir, { recursive: true, force: true });
      } catch {
        // 忽略清理失败
      }
      return res;
    }
    this.adminServer = { dir };
    return { ok: true };
  }

  async stopAdminServer() {
    if (!this.adminServer) return;
    const { dir } = this.adminServer;
    try {
      await this._serverJob([{ type: 'shutdown' }], { timeout: 1500 });
    } catch {
      // 忽略关闭失败
    }
    this.adminServer = null;
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {
      // 忽略清理失败
    }
  }

  async runAdmin(actions, options = {}) {
    if (this.processAdmin) return this.runWorker(actions, options);
    if (this.adminServer) {
      const res = await this._serverJob(actions, options);
      if (res.ok || res.error !== 'server_gone') return res;
      this.adminServer = null;
    }
    return this.elevateWorker(actions, options);
  }

  runWorker(actions, options = {}) {
    return this._executeJob(actions, { ...options, elevated: false });
  }

  elevateWorker(actions, options = {}) {
    return this._executeJob(actions, { ...options, elevated: true });
  }

  async _serverJob(actions, options = {}) {
    const server = this.adminServer;
    if (!server) return { ok: false, error: 'no_server', message: '管理员服务未启动' };
    const id = `${Date.now()}-${++this.jobCounter}`;
    const jobFile = path.join(server.dir, `job-${id}.json`);
    const resultFile = path.join(server.dir, `result-${id}.json`);
    const progressFile = path.join(server.dir, `progress-${id}.jsonl`);
    const tmpFile = path.join(server.dir, `tmp-${id}`);
    fs.writeFileSync(tmpFile, JSON.stringify({ actions, progressFile, resultFile }), 'utf8');
    fs.renameSync(tmpFile, jobFile);

    let progressOffset = 0;
    let progressBuffer = '';
    const drainProgress = () => {
      if (!options.onProgress) return;
      try {
        const text = fs.readFileSync(progressFile, 'utf8');
        if (text.length <= progressOffset) return;
        const chunk = text.slice(progressOffset);
        progressOffset = text.length;
        progressBuffer += chunk;
        const lines = progressBuffer.split('\n');
        progressBuffer = lines.pop() || '';
        for (const line of lines) {
          if (!line.trim()) continue;
          try {
            const parsed = JSON.parse(line);
            options.onProgress(parsed.i, parsed.result);
          } catch {
            // 忽略不完整的进度行
          }
        }
      } catch {
        // 进度文件尚未创建
      }
    };

    const cleanup = () => {
      for (const file of [jobFile, resultFile, progressFile]) {
        try {
          fs.rmSync(file, { force: true });
        } catch {
          // 忽略
        }
      }
    };

    const started = Date.now();
    const timeout = options.timeout || 120000;
    while (Date.now() - started < timeout) {
      if (fs.existsSync(resultFile)) {
        drainProgress();
        try {
          const result = JSON.parse(fs.readFileSync(resultFile, 'utf8'));
          cleanup();
          return { ok: true, results: result.results || [] };
        } catch (err) {
          cleanup();
          return { ok: false, error: 'worker_failed', message: err.message };
        }
      }
      if (!fs.existsSync(server.dir)) {
        return { ok: false, error: 'server_gone', message: '管理员服务已退出' };
      }
      await sleep(70);
    }
    cleanup();
    return { ok: false, error: 'timeout', message: '管理员操作超时' };
  }

  async _executeJob(actions, options) {
    const elevated = !!options.elevated;
    const jobDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fd-job-'));
    const jobFile = path.join(jobDir, 'job.json');
    const resultFile = path.join(jobDir, 'result.json');
    const progressFile = path.join(jobDir, 'progress.jsonl');
    fs.writeFileSync(jobFile, JSON.stringify({ actions, progressFile }), 'utf8');

    let progressOffset = 0;
    let progressBuffer = '';
    const drainProgress = () => {
      if (!options.onProgress) return;
      try {
        const text = fs.readFileSync(progressFile, 'utf8');
        if (text.length <= progressOffset) return;
        const chunk = text.slice(progressOffset);
        progressOffset = text.length;
        progressBuffer += chunk;
        const lines = progressBuffer.split('\n');
        progressBuffer = lines.pop() || '';
        for (const line of lines) {
          if (!line.trim()) continue;
          try {
            const parsed = JSON.parse(line);
            options.onProgress(parsed.i, parsed.result);
          } catch {
            // 忽略不完整的进度行
          }
        }
      } catch {
        // 进度文件尚未创建
      }
    };

    const args = elevated ? ['elevate', jobFile, resultFile] : ['worker', jobFile, resultFile];
    const child = spawn(this.exePath, args, { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });

    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (d) => {
      stdout += d.toString('utf8');
    });
    child.stderr.on('data', (d) => {
      stderr += d.toString('utf8');
    });

    const timer = options.onProgress ? setInterval(drainProgress, 120) : null;

    try {
      const exitCode = await new Promise((resolve, reject) => {
        child.on('error', reject);
        child.on('close', (code) => resolve(code));
      });
      if (timer) clearInterval(timer);
      drainProgress();

      let elevateResult = null;
      if (stdout.trim()) {
        try {
          elevateResult = JSON.parse(stdout);
        } catch {
          elevateResult = null;
        }
      }
      if (elevated && elevateResult && elevateResult.ok === false) {
        return { ok: false, error: elevateResult.error || 'elevate_failed', message: elevateResult.message || '' };
      }
      if (exitCode !== 0 && !fs.existsSync(resultFile)) {
        return {
          ok: false,
          error: 'worker_failed',
          message: (elevateResult && elevateResult.message) || stderr.trim() || `辅助进程退出码 ${exitCode}`,
        };
      }
      const result = JSON.parse(fs.readFileSync(resultFile, 'utf8'));
      return { ok: true, results: result.results || [] };
    } catch (err) {
      if (timer) clearInterval(timer);
      return { ok: false, error: 'worker_failed', message: err.message };
    } finally {
      try {
        fs.rmSync(jobDir, { recursive: true, force: true });
      } catch {
        // 临时目录清理失败不影响结果
      }
    }
  }
}

module.exports = { Helper };
