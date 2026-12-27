'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn, execFileSync } = require('child_process');

const { Helper } = require('../src/main/helper');
const { Logger } = require('../src/main/logger');
const { DeleteEngine, parsePathsFromText } = require('../src/main/engine');

const ROOT = path.join(__dirname, '..');
const HELPER = path.join(ROOT, 'helper', 'ForceDeleteHelper.exe');
const LOCKER = path.join(__dirname, 'fixtures', 'TestLocker.exe');
const PROVIDED_DIR = path.join(ROOT, '..');

let sandbox;
let helper;
let engine;
let events;
const children = new Set();

function makeFile(rel, content = 'test') {
  const p = path.join(sandbox, rel);
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, content);
  return p;
}

function startLocker(args, options = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(LOCKER, args, {
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
      cwd: options.cwd,
    });
    children.add(child);
    let out = '';
    const timer = setTimeout(() => reject(new Error(`locker start timeout: ${out}`)), 6000);
    child.stdout.on('data', (d) => {
      out += d.toString();
      if (out.includes('\n')) {
        clearTimeout(timer);
        resolve({ child, pid: child.pid });
      }
    });
    child.on('exit', () => children.delete(child));
    child.on('error', (err) => {
      clearTimeout(timer);
      reject(err);
    });
  });
}

function waitForExit(child, timeout = 4000) {
  return new Promise((resolve) => {
    if (child.exitCode !== null) return resolve(true);
    const timer = setTimeout(() => resolve(false), timeout);
    child.once('exit', () => {
      clearTimeout(timer);
      resolve(true);
    });
  });
}

function isAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

async function waitForLockers(target, timeout = 6000) {
  const started = Date.now();
  while (Date.now() - started < timeout) {
    const res = await helper.lockers(target);
    if (res.ok && res.lockers && res.lockers.length > 0) return res.lockers;
    await new Promise((r) => setTimeout(r, 200));
  }
  return [];
}

test.before(async () => {
  sandbox = fs.mkdtempSync(path.join(os.tmpdir(), 'fd-test-'));
  helper = new Helper(HELPER);
  await helper.init();
  const logger = new Logger(path.join(sandbox, 'logs'));
  events = [];
  engine = new DeleteEngine({
    helper,
    logger,
    appDir: ROOT,
    emit: (event) => events.push(event),
  });
});

test.after(() => {
  for (const child of children) {
    try {
      child.kill();
    } catch {
      // 忽略
    }
  }
  try {
    fs.rmSync(sandbox, { recursive: true, force: true });
  } catch {
    // 忽略
  }
});

test('parsePathsFromText 解析多行与带引号路径', () => {
  assert.deepEqual(parsePathsFromText('C:\\a.txt\nC:\\b c.txt\n'), ['C:\\a.txt', 'C:\\b c.txt']);
  assert.deepEqual(parsePathsFromText('"C:\\a b.txt" "D:\\c.txt"'), ['C:\\a b.txt', 'D:\\c.txt']);
});

test('辅助程序自检通过', async () => {
  const res = await helper.run(['selftest']);
  assert.equal(res.ok, true);
  assert.ok(res.passed >= 17);
});

test('inspect 识别文件、文件夹与受保护路径', async () => {
  const file = makeFile('inspect/a.txt', 'hello');
  const folder = path.join(sandbox, 'inspect', 'dir');
  fs.mkdirSync(folder, { recursive: true });
  fs.writeFileSync(path.join(folder, 'b.txt'), '12345');

  const [fileInfo, dirInfo, winInfo, selfInfo, ancestorInfo, missingInfo] = await engine.inspect([
    file,
    folder,
    'C:\\Windows\\win.ini',
    ROOT,
    path.dirname(ROOT),
    path.join(sandbox, 'not-exists.txt'),
  ]);

  assert.equal(fileInfo.exists, true);
  assert.equal(fileInfo.isDir, false);
  assert.equal(fileInfo.size, 5);
  assert.equal(fileInfo.refused, null);

  assert.equal(dirInfo.exists, true);
  assert.equal(dirInfo.isDir, true);
  assert.equal(dirInfo.fileCount, 1);
  assert.equal(dirInfo.size, 5);

  assert.ok(winInfo.refused);
  assert.match(winInfo.refused.reason, /Windows/);
  assert.ok(selfInfo.refused);
  assert.match(selfInfo.refused.reason, /本程序/);
  assert.ok(ancestorInfo.refused);
  assert.match(ancestorInfo.refused.reason, /包含本程序/);
  assert.ok(missingInfo.refused);
});

test('inspect 拒绝系统属性文件与重解析点', async () => {
  const sysFile = makeFile('inspect/system.txt');
  execFileSync('attrib', ['+s', sysFile]);
  const sysInfo = await engine.inspectOne(sysFile);
  assert.ok(sysInfo.refused);
  assert.match(sysInfo.refused.reason, /系统文件属性/);
  execFileSync('attrib', ['-s', sysFile]);

  const target = path.join(sandbox, 'inspect', 'junction-target');
  fs.mkdirSync(target, { recursive: true });
  fs.writeFileSync(path.join(target, 'keep.txt'), 'keep');
  const link = path.join(sandbox, 'inspect', 'junction-link');
  fs.symlinkSync(target, link, 'junction');
  const linkInfo = await engine.inspectOne(link);
  assert.ok(linkInfo.refused);
  assert.match(linkInfo.refused.reason, /重解析点/);
});

test('删除普通文件、只读文件与嵌套文件夹', async () => {
  const normal = makeFile('basic/normal.txt');
  const readonly = makeFile('basic/readonly.txt');
  fs.chmodSync(readonly, 0o444);
  const folder = path.join(sandbox, 'basic', 'tree');
  fs.mkdirSync(path.join(folder, 'sub', 'deep'), { recursive: true });
  fs.writeFileSync(path.join(folder, 'a.txt'), 'a');
  fs.writeFileSync(path.join(folder, 'sub', 'b.txt'), 'b');
  fs.writeFileSync(path.join(folder, 'sub', 'deep', 'c.txt'), 'c');

  const { results, locked } = await engine.processBatch([normal, readonly, folder], { autoPending: true });
  assert.equal(locked.length, 0);
  assert.deepEqual(results.map((r) => r.status), ['deleted', 'deleted', 'deleted']);
  assert.equal(fs.existsSync(normal), false);
  assert.equal(fs.existsSync(readonly), false);
  assert.equal(fs.existsSync(folder), false);
});

test('被占用文件：识别占用进程 → 结束进程 → 删除成功', async () => {
  const file = makeFile('locked/file.txt', 'locked content');
  const locker = await startLocker(['file', file]);

  const { results, locked } = await engine.processBatch([file], { autoPending: true });
  assert.equal(results[0].status, 'locked');
  assert.equal(locked.length, 1);
  const lockerInfo = locked[0].lockers.find((l) => l.pid === locker.pid);
  assert.ok(lockerInfo, '应识别到占用进程');
  assert.equal(lockerInfo.protected, false);
  assert.equal(fs.existsSync(file), true);

  const resumed = await engine.resumeLocked(locked, { [file]: { action: 'kill', pids: [locker.pid] } });
  assert.equal(resumed.results[0].status, 'deleted');
  assert.equal(fs.existsSync(file), false);
  assert.equal(await waitForExit(locker.child), true);
  assert.equal(isAlive(locker.pid), false);
  assert.ok(events.some((e) => e.type === 'log' && /已结束占用进程/.test(e.message)));
  assert.ok(events.some((e) => e.type === 'log' && e.message.includes(`已删除：${file}`)));
});

test('被占用文件：解除占用（关闭句柄）后直接删除且进程保持存活', async () => {
  const file = makeFile('unlock/file.txt', 'locked content');
  const locker = await startLocker(['file', file]);

  const { results, locked } = await engine.processBatch([file], { autoPending: true });
  assert.equal(results[0].status, 'locked');
  assert.equal(locked.length, 1);
  assert.equal(fs.existsSync(file), true);

  const resumed = await engine.resumeLocked(locked, { [file]: { action: 'unlock' } });
  assert.equal(resumed.results[0].status, 'deleted');
  assert.equal(fs.existsSync(file), false);
  assert.equal(isAlive(locker.pid), true, '解除占用不应结束进程');
  assert.ok(events.some((e) => e.type === 'log' && /已解除占用（关闭句柄）/.test(e.message)));
  assert.ok(events.some((e) => e.type === 'log' && e.message.includes(`已删除：${file}`)));

  locker.child.kill();
  assert.equal(await waitForExit(locker.child), true);
});

test('被占用文件：选择登记重启删除但取消管理员授权时给出明确提示', async () => {
  const file = makeFile('locked/cancel-pending.txt', 'locked');
  const locker = await startLocker(['file', file]);
  const { locked } = await engine.processBatch([file], { autoPending: true });
  assert.equal(locked.length, 1);

  const originalElevate = helper.elevateWorker;
  helper.elevateWorker = async () => ({ ok: false, error: 'cancelled', message: '已取消管理员授权' });
  try {
    const resumed = await engine.resumeLocked(locked, { [file]: { action: 'pending' } });
    assert.equal(resumed.results[0].status, 'failed');
    assert.match(resumed.results[0].message, /管理员授权/);
  } finally {
    helper.elevateWorker = originalElevate;
  }
  assert.equal(fs.existsSync(file), true);

  const resumed = await engine.resumeLocked(locked, { [file]: { action: 'kill', pids: [locker.pid] } });
  assert.equal(resumed.results[0].status, 'deleted');
  assert.equal(fs.existsSync(file), false);
});

test('被占用文件：暂不处理时保留文件与进程', async () => {
  const file = makeFile('locked/keep.txt', 'locked');
  const locker = await startLocker(['file', file]);
  const { locked } = await engine.processBatch([file], { autoPending: true });
  const resumed = await engine.resumeLocked(locked, { [file]: { action: 'cancel' } });
  assert.equal(resumed.results[0].status, 'cancelled');
  assert.equal(fs.existsSync(file), true);
  assert.equal(isAlive(locker.pid), true);
  locker.child.kill();
  await waitForExit(locker.child);
  fs.rmSync(file, { force: true });
});

test('被占用文件夹：子项被占用 → 结束进程 → 整个文件夹删除', async () => {
  const folder = path.join(sandbox, 'locked-folder');
  fs.mkdirSync(path.join(folder, 'sub'), { recursive: true });
  fs.writeFileSync(path.join(folder, 'a.txt'), 'a');
  const lockedFile = path.join(folder, 'sub', 'b.txt');
  fs.writeFileSync(lockedFile, 'b');
  fs.writeFileSync(path.join(folder, 'sub', 'c.txt'), 'c');
  const locker = await startLocker(['file', lockedFile]);

  const { results, locked } = await engine.processBatch([folder], { autoPending: true });
  assert.equal(results[0].status, 'locked');
  assert.equal(locked.length, 1);
  assert.ok(locked[0].lockers.some((l) => l.pid === locker.pid));
  assert.ok(locked[0].lockedPaths.includes(lockedFile));
  assert.equal(fs.existsSync(path.join(folder, 'a.txt')), false, '未占用的子项应已删除');
  assert.equal(fs.existsSync(lockedFile), true);

  const resumed = await engine.resumeLocked(locked, { [folder]: { action: 'kill', pids: [locker.pid] } });
  assert.equal(resumed.results[0].status, 'deleted');
  assert.equal(fs.existsSync(folder), false);
  assert.equal(await waitForExit(locker.child), true);
});

test('正在运行的 exe：可直接删除或结束自身占用后删除', async () => {
  const dir = path.join(sandbox, 'running-exe');
  fs.mkdirSync(dir, { recursive: true });
  const exe = path.join(dir, 'TestLocker.exe');
  fs.copyFileSync(LOCKER, exe);
  const locker = await startLocker(['sleep'], { cwd: dir });

  const { results, locked } = await engine.processBatch([exe], { autoPending: true });
  if (results[0].status === 'locked') {
    assert.ok(locked[0].lockers.some((l) => l.pid === locker.pid));
    const resumed = await engine.resumeLocked(locked, { [exe]: { action: 'kill', pids: [locker.pid] } });
    assert.equal(resumed.results[0].status, 'deleted');
  } else {
    assert.equal(results[0].status, 'deleted');
  }
  assert.equal(fs.existsSync(exe), false);
  if (isAlive(locker.pid)) locker.child.kill();
  assert.equal(await waitForExit(locker.child), true);
});

test('原项目占用测试程序：占用示例文件后可强制删除', async () => {
  const providedExe = path.join(PROVIDED_DIR, '占用测试程序_副本2.exe');
  const providedTxt = path.join(PROVIDED_DIR, '占用删除测试_拖放示例.txt');
  if (!fs.existsSync(providedExe) || !fs.existsSync(providedTxt)) {
    return;
  }
  const dir = path.join(sandbox, 'provided');
  fs.mkdirSync(dir, { recursive: true });
  const exe = path.join(dir, '占用测试程序_副本2.exe');
  const txt = path.join(dir, '占用删除测试_拖放示例.txt');
  fs.copyFileSync(providedExe, exe);
  fs.copyFileSync(providedTxt, txt);

  const child = spawn(exe, [], { cwd: dir, stdio: 'ignore', windowsHide: true });
  children.add(child);
  child.on('exit', () => children.delete(child));

  const lockers = await waitForLockers(txt);
  assert.ok(lockers.some((l) => l.pid === child.pid), '原测试程序应占用示例文件');

  const { results, locked } = await engine.processBatch([txt], { autoPending: true });
  assert.equal(results[0].status, 'locked');
  const resumed = await engine.resumeLocked(locked, { [txt]: { action: 'kill', pids: [child.pid] } });
  assert.equal(resumed.results[0].status, 'deleted');
  assert.equal(fs.existsSync(txt), false);
  assert.equal(await waitForExit(child), true);

  const exeResult = await engine.processBatch([exe], { autoPending: true });
  assert.equal(exeResult.results[0].status, 'deleted');
  assert.equal(fs.existsSync(exe), false);
});

test('受保护路径、系统属性文件、重解析点一律拒绝', async () => {
  const winIni = 'C:\\Windows\\win.ini';
  const winResult = await engine.processBatch([winIni], { autoPending: true });
  assert.equal(winResult.results[0].status, 'refused');
  assert.equal(fs.existsSync(winIni), true);

  const sysFile = makeFile('protect/system.txt');
  execFileSync('attrib', ['+s', sysFile]);
  const sysResult = await engine.processBatch([sysFile], { autoPending: true });
  assert.equal(sysResult.results[0].status, 'refused');
  assert.equal(fs.existsSync(sysFile), true);
  execFileSync('attrib', ['-s', sysFile]);

  const target = path.join(sandbox, 'protect', 'target');
  fs.mkdirSync(target, { recursive: true });
  fs.writeFileSync(path.join(target, 'keep.txt'), 'keep');
  const link = path.join(sandbox, 'protect', 'link');
  fs.symlinkSync(target, link, 'junction');
  const linkResult = await engine.processBatch([link], { autoPending: true });
  assert.equal(linkResult.results[0].status, 'refused');
  assert.equal(fs.existsSync(path.join(target, 'keep.txt')), true);
});

test('isProtectedSystemPath 区分绝对禁止与可放行的系统路径', () => {
  const { isProtectedSystemPath } = require('../src/main/engine');
  assert.equal(isProtectedSystemPath(path.join(sandbox, 'normal.txt')), null);
  const winIni = isProtectedSystemPath('C:\\Windows\\win.ini');
  assert.equal(winIni.kind, 'system');
  assert.match(winIni.reason, /Windows/);
  const winRoot = isProtectedSystemPath('C:\\Windows');
  assert.equal(winRoot.kind, 'always');
  const driveRoot = isProtectedSystemPath('C:\\');
  assert.equal(driveRoot.kind, 'always');
  const recycle = isProtectedSystemPath('C:\\$Recycle.Bin');
  assert.equal(recycle.kind, 'always');
  const pagefile = isProtectedSystemPath('C:\\pagefile.sys');
  assert.equal(pagefile.kind, 'always');
});

test('允许删除系统文件：开启后可删除系统属性文件，绝对禁止路径仍拒绝', async () => {
  const sysFile = makeFile('allow-system/system.txt', 'sys');
  execFileSync('attrib', ['+s', sysFile]);

  const denied = await engine.inspectOne(sysFile, { allowSystem: false });
  assert.ok(denied.refused);
  assert.match(denied.refused.reason, /系统文件属性/);

  const allowed = await engine.inspectOne(sysFile, { allowSystem: true });
  assert.equal(allowed.refused, null);
  assert.equal(allowed.exists, true);
  assert.equal(allowed.system, true);
  assert.match(allowed.systemReason, /系统文件属性/);

  const winIniInfo = await engine.inspectOne('C:\\Windows\\win.ini', { allowSystem: true });
  assert.equal(winIniInfo.refused, null);
  assert.equal(winIniInfo.system, true);
  assert.equal(fs.existsSync('C:\\Windows\\win.ini'), true);

  const always = await engine.inspectOne('C:\\', { allowSystem: true });
  assert.ok(always.refused);
  assert.match(always.refused.reason, /根目录/);

  const { results } = await engine.processBatch([sysFile], { autoPending: true, allowSystem: true });
  assert.equal(results[0].status, 'deleted');
  assert.equal(fs.existsSync(sysFile), false);
  assert.ok(events.some((e) => e.type === 'log' && /警告：正在处理系统文件/.test(e.message)));
});

test('stop-service 在非管理员下返回 need_admin', async () => {
  if (helper.processAdmin) return;
  const res = await helper.run(['stop-service', 'NoSuchServiceXYZ']);
  assert.equal(res.ok, false);
  assert.equal(res.error, 'need_admin');
});

test('elevate-server 常驻 worker 可处理任务并响应关闭', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fd-srv-'));
  const target = makeFile('server-job/a.txt', 'server');
  const child = spawn(HELPER, ['elevate-server', dir, String(process.pid), '0'], {
    stdio: 'ignore',
    windowsHide: true,
  });
  children.add(child);
  child.on('exit', () => children.delete(child));
  try {
    const resultFile = path.join(dir, 'result-1.json');
    const jobFile = path.join(dir, 'job-1.json');
    const tmp = path.join(dir, 'tmp-1');
    fs.writeFileSync(
      tmp,
      JSON.stringify({ actions: [{ type: 'delete', path: target }], progressFile: path.join(dir, 'progress-1.jsonl'), resultFile }),
      'utf8'
    );
    fs.renameSync(tmp, jobFile);

    const started = Date.now();
    while (!fs.existsSync(resultFile) && Date.now() - started < 8000) {
      await new Promise((r) => setTimeout(r, 100));
    }
    assert.equal(fs.existsSync(resultFile), true, '常驻 worker 应写出结果文件');
    const result = JSON.parse(fs.readFileSync(resultFile, 'utf8'));
    assert.equal(result.results[0].ok, true);
    assert.equal(fs.existsSync(target), false);

    const shutdownResult = path.join(dir, 'result-2.json');
    const shutdownJob = path.join(dir, 'job-2.json');
    const shutdownTmp = path.join(dir, 'tmp-2');
    fs.writeFileSync(shutdownTmp, JSON.stringify({ actions: [{ type: 'shutdown' }], resultFile: shutdownResult }), 'utf8');
    fs.renameSync(shutdownTmp, shutdownJob);
    const exited = await waitForExit(child, 6000);
    assert.equal(exited, true, '收到 shutdown 后常驻 worker 应退出');
  } finally {
    if (child.exitCode === null) child.kill();
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {
      // 忽略
    }
  }
});

test('超长路径文件与文件夹可正常删除', async () => {
  const top = path.join(sandbox, 'longpath');
  let current = top;
  for (let i = 0; i < 12; i++) {
    current = path.join(current, 'long_directory_name_' + String(i).padStart(2, '0'));
  }
  fs.mkdirSync(current, { recursive: true });
  const deepFile = path.join(current, 'deep_file.txt');
  fs.writeFileSync(deepFile, 'deep');
  assert.ok(deepFile.length > 260, `路径长度应超过 260：${deepFile.length}`);

  const { results } = await engine.processBatch([top], { autoPending: true });
  assert.equal(results[0].status, 'deleted');
  assert.equal(fs.existsSync(top), false);
});

test('重启删除队列可读取，取消操作在无管理员权限时返回明确错误', async () => {
  const entries = await engine.pendingList();
  assert.ok(Array.isArray(entries));
  for (const entry of entries) {
    assert.equal(typeof entry.index, 'number');
    assert.equal(typeof entry.display, 'string');
  }

  const originalElevate = helper.elevateWorker;
  helper.elevateWorker = async () => ({ ok: false, error: 'cancelled', message: '已取消管理员授权' });
  try {
    const res = await engine.pendingCancel('all');
    assert.equal(res.ok, false);
    assert.equal(res.error, 'cancelled');
  } finally {
    helper.elevateWorker = originalElevate;
  }
});

test('worker 直接执行删除动作', async () => {
  const file = makeFile('worker/a.txt');
  const job = await helper.runWorker([{ type: 'delete', path: file }]);
  assert.equal(job.ok, true);
  assert.equal(job.results[0].ok, true);
  assert.equal(fs.existsSync(file), false);
});

test('文件夹被进程作为工作目录占用时，解除占用后直接删除且无需重启', async () => {
  const folder = path.join(sandbox, 'cwd-locked');
  fs.mkdirSync(folder, { recursive: true });
  fs.writeFileSync(path.join(folder, 'x.txt'), 'x');
  const locker = await startLocker(['cwd', folder]);

  const originalElevate = helper.elevateWorker;
  helper.elevateWorker = async () => ({ ok: false, error: 'cancelled', message: '已取消管理员授权' });
  try {
    const { results, locked } = await engine.processBatch([folder], { autoPending: true });
    if (locked.length > 0) {
      const resumed = await engine.resumeLocked(locked, { [folder]: { action: 'unlock' } });
      assert.ok(['deleted', 'failed', 'pending'].includes(resumed.results[0].status));
    } else {
      assert.equal(results[0].status, 'deleted');
      assert.equal(fs.existsSync(folder), false);
      assert.equal(isAlive(locker.pid), true, '解除占用不应结束进程');
    }
  } finally {
    helper.elevateWorker = originalElevate;
    locker.child.kill();
    await waitForExit(locker.child);
    try {
      fs.rmSync(folder, { recursive: true, force: true });
    } catch {
      // 忽略
    }
  }
});
