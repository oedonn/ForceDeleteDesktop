'use strict';

const path = require('path');
const fs = require('fs');
const os = require('os');
const { spawn } = require('child_process');
const { _electron: electron } = require('playwright-core');

const ROOT = path.join(__dirname, '..');
const SHOTS = path.join(ROOT, 'screenshots');
const LOCKER = path.join(__dirname, 'fixtures', 'TestLocker.exe');

const results = [];
function check(name, condition, detail) {
  results.push({ name, pass: !!condition, detail: detail || '' });
  console.log(`${condition ? 'PASS' : 'FAIL'}  ${name}${detail ? ` — ${detail}` : ''}`);
}

function startLocker(args) {
  return new Promise((resolve, reject) => {
    const child = spawn(LOCKER, args, { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    let out = '';
    const timer = setTimeout(() => reject(new Error(`locker timeout: ${out}`)), 6000);
    child.stdout.on('data', (d) => {
      out += d.toString();
      if (out.includes('\n')) {
        clearTimeout(timer);
        resolve(child);
      }
    });
    child.on('error', reject);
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

async function main() {
  fs.mkdirSync(SHOTS, { recursive: true });
  const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), 'fd-e2e-'));
  const normalFile = path.join(sandbox, '普通文件.txt');
  const folder = path.join(sandbox, '待删除文件夹');
  const nested = path.join(folder, '子目录');
  fs.mkdirSync(nested, { recursive: true });
  fs.writeFileSync(normalFile, 'normal file content');
  fs.writeFileSync(path.join(folder, 'a.txt'), 'a');
  fs.writeFileSync(path.join(nested, 'b.txt'), 'b');

  const lockedFile = path.join(sandbox, '被占用文件.txt');
  fs.writeFileSync(lockedFile, 'locked file content');
  const locker = await startLocker(['file', lockedFile]);

  const app = await electron.launch({
    executablePath: require('electron'),
    args: [ROOT, '--no-admin-prompt', `--user-data-dir=${path.join(sandbox, 'userdata')}`],
    cwd: ROOT,
  });
  const page = await app.firstWindow();
  const errors = [];
  page.on('pageerror', (err) => errors.push(`pageerror: ${err.message}`));
  page.on('console', (msg) => {
    if (msg.type() === 'error') errors.push(`console: ${msg.text()}`);
  });

  await page.waitForLoadState('domcontentloaded');
  await page.waitForTimeout(900);

  // 1. 初始界面
  check('初始界面渲染', (await page.textContent('h1')) === '强制删除');
  check('初始取消按钮隐藏', !(await page.isVisible('#cancelBtn')));
  check('初始删除按钮禁用', await page.isDisabled('#deleteBtn'));
  const adminTitle = await page.textContent('#adminTitle');
  const adminAction = await page.textContent('#adminAction');
  check('侧栏显示权限状态与授权入口', adminTitle === '标准权限' && adminAction === '授权', `${adminTitle}/${adminAction}`);
  await page.bringToFront();
  await page.screenshot({ path: path.join(SHOTS, '01-empty.png') });

  // 2. 通过文件选择对话框添加目标
  const stubDialog = async (paths) => {
    await app.evaluate(({ dialog }, filePaths) => {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths });
    }, paths);
  };

  await stubDialog([normalFile, folder]);
  await page.click('#pickFilesBtn');
  await page.waitForSelector('.queue-row');
  await page.waitForTimeout(400);
  const rowCount = await page.locator('.queue-row').count();
  check('添加文件与文件夹到列表', rowCount === 2, `rows=${rowCount}`);
  check('删除按钮显示数量', (await page.textContent('#deleteBtnLabel')).includes('(2)'));
  await page.bringToFront();
  await page.screenshot({ path: path.join(SHOTS, '02-queue.png') });

  // 3. 确认对话框并执行删除
  await page.click('#deleteBtn');
  await page.waitForSelector('#confirmDialog[open]');
  await page.waitForTimeout(250);
  await page.bringToFront();
  await page.screenshot({ path: path.join(SHOTS, '03-confirm.png') });
  await page.click('#confirmOkBtn');
  await page.waitForFunction(() => {
    const chips = Array.from(document.querySelectorAll('.queue-row .chip'));
    return chips.length === 2 && chips.every((c) => c.textContent.includes('已删除'));
  }, null, { timeout: 15000 });
  check('普通文件已删除', !fs.existsSync(normalFile));
  check('文件夹已递归删除', !fs.existsSync(folder));
  await page.waitForTimeout(400);
  await page.bringToFront();
  await page.screenshot({ path: path.join(SHOTS, '04-deleted.png') });

  // 4. 被占用文件：弹出占用进程对话框 → 结束进程并删除
  await stubDialog([lockedFile]);
  await page.click('#pickFilesBtn');
  await page.waitForFunction(() => document.querySelectorAll('.queue-row').length === 3);
  await page.click('#deleteBtn');
  await page.waitForSelector('#confirmDialog[open]');
  await page.click('#confirmOkBtn');
  await page.waitForSelector('#lockersDialog[open]', { timeout: 15000 });
  await page.waitForTimeout(300);
  const lockerRows = await page.locator('#lockersBody .locker-row').count();
  const lockerText = await page.textContent('#lockersBody');
  check('识别并展示占用进程', lockerRows >= 1 && lockerText.includes('TestLocker'), `rows=${lockerRows}`);
  await page.bringToFront();
  await page.screenshot({ path: path.join(SHOTS, '05-lockers.png') });

  await page.click('#lockersKillBtn');
  await page.waitForFunction(() => {
    const rows = Array.from(document.querySelectorAll('.queue-row'));
    const target = rows.find((r) => r.textContent.includes('被占用文件.txt'));
    return target && target.querySelector('.chip') && target.querySelector('.chip').textContent.includes('已删除');
  }, null, { timeout: 15000 });
  check('结束占用进程后文件已删除', !fs.existsSync(lockedFile));
  check('占用进程已退出', await waitForExit(locker));
  await page.waitForTimeout(400);
  await page.bringToFront();
  await page.screenshot({ path: path.join(SHOTS, '06-after-kill.png') });

  // 4b. 暂不处理 → 列表保留「被占用 · 处理」→ 再次打开对话框并结束进程
  const lockedFile2 = path.join(sandbox, '被占用文件2.txt');
  fs.writeFileSync(lockedFile2, 'locked again');
  const locker2 = await startLocker(['file', lockedFile2]);
  await stubDialog([lockedFile2]);
  await page.click('#pickFilesBtn');
  await page.waitForFunction(() => document.querySelectorAll('.queue-row').length === 4);
  await page.click('#deleteBtn');
  await page.waitForSelector('#confirmDialog[open]');
  await page.click('#confirmOkBtn');
  await page.waitForSelector('#lockersDialog[open]', { timeout: 15000 });
  await page.click('#lockersSkipBtn');
  await page.waitForFunction(() => {
    const rows = Array.from(document.querySelectorAll('.queue-row'));
    const target = rows.find((r) => r.textContent.includes('被占用文件2.txt'));
    return target && target.querySelector('.chip.locked');
  });
  check('暂不处理后保留占用状态', fs.existsSync(lockedFile2) && (await page.locator('.chip.locked').count()) === 1);
  await page.click('.chip.locked');
  await page.waitForSelector('#lockersDialog[open]');
  await page.click('#lockersKillBtn');
  await page.waitForFunction(() => {
    const rows = Array.from(document.querySelectorAll('.queue-row'));
    const target = rows.find((r) => r.textContent.includes('被占用文件2.txt'));
    return target && target.querySelector('.chip') && target.querySelector('.chip').textContent.includes('已删除');
  }, null, { timeout: 15000 });
  check('重新打开对话框并结束进程后删除', !fs.existsSync(lockedFile2) && (await waitForExit(locker2)));

  // 4c. 原项目占用测试程序 + 剪贴板粘贴路径
  const providedExeSrc = path.join(ROOT, '..', '占用测试程序_副本2.exe');
  const providedTxtSrc = path.join(ROOT, '..', '占用删除测试_拖放示例.txt');
  if (fs.existsSync(providedExeSrc) && fs.existsSync(providedTxtSrc)) {
    const providedDir = path.join(sandbox, '原项目测试');
    fs.mkdirSync(providedDir, { recursive: true });
    const providedExe = path.join(providedDir, '占用测试程序_副本2.exe');
    const providedTxt = path.join(providedDir, '占用删除测试_拖放示例.txt');
    fs.copyFileSync(providedExeSrc, providedExe);
    fs.copyFileSync(providedTxtSrc, providedTxt);
    const providedChild = spawn(providedExe, [], { cwd: providedDir, stdio: 'ignore', windowsHide: true });
    await page.waitForTimeout(1800);

    await app.evaluate(({ clipboard }, text) => clipboard.writeText(text), `"${providedTxt}"`);
    await page.click('#pasteBtn');
    await page.waitForFunction(() => {
      const rows = Array.from(document.querySelectorAll('.queue-row'));
      return rows.some((r) => r.textContent.includes('占用删除测试_拖放示例.txt'));
    });
    check('剪贴板粘贴路径可添加目标', true);

    await page.click('#deleteBtn');
    await page.waitForSelector('#confirmDialog[open]');
    await page.click('#confirmOkBtn');
    await page.waitForSelector('#lockersDialog[open]', { timeout: 15000 });
    const providedLockerText = await page.textContent('#lockersBody');
    check('识别原项目占用测试程序', providedLockerText.includes('占用测试程序'), '');
    await page.click('#lockersKillBtn');
    await page.waitForFunction(() => {
      const rows = Array.from(document.querySelectorAll('.queue-row'));
      const target = rows.find((r) => r.textContent.includes('占用删除测试_拖放示例.txt'));
      return target && target.querySelector('.chip') && target.querySelector('.chip').textContent.includes('已删除');
    }, null, { timeout: 15000 });
    check('原项目占用测试程序占用文件被强制删除', !fs.existsSync(providedTxt) && (await waitForExit(providedChild)));
  }

  // 4d. 解除占用并删除：关闭句柄，不结束占用进程
  const lockedFile3 = path.join(sandbox, '被占用文件3.txt');
  fs.writeFileSync(lockedFile3, 'locked for unlock');
  const locker3 = await startLocker(['file', lockedFile3]);
  await stubDialog([lockedFile3]);
  await page.click('#pickFilesBtn');
  await page.waitForFunction(() => {
    const rows = Array.from(document.querySelectorAll('.queue-row'));
    return rows.some((r) => r.textContent.includes('被占用文件3.txt'));
  });
  await page.click('#deleteBtn');
  await page.waitForSelector('#confirmDialog[open]');
  await page.click('#confirmOkBtn');
  await page.waitForSelector('#lockersDialog[open]', { timeout: 15000 });
  await page.waitForTimeout(300);
  check('占用对话框提供解除占用按钮', !(await page.isDisabled('#lockersUnlockBtn')));
  await page.bringToFront();
  await page.screenshot({ path: path.join(SHOTS, '12-lockers-unlock.png') });
  await page.click('#lockersUnlockBtn');
  await page.waitForFunction(() => {
    const rows = Array.from(document.querySelectorAll('.queue-row'));
    const target = rows.find((r) => r.textContent.includes('被占用文件3.txt'));
    return target && target.querySelector('.chip') && target.querySelector('.chip').textContent.includes('已删除');
  }, null, { timeout: 20000 });
  check('解除占用后文件直接删除', !fs.existsSync(lockedFile3));
  check('解除占用后占用进程仍存活', locker3.exitCode === null);
  locker3.kill();
  await waitForExit(locker3);

  // 4e. 设置页「允许删除系统文件」开关与系统文件删除
  const sysFile = path.join(sandbox, '系统属性文件.txt');
  fs.writeFileSync(sysFile, 'system attribute file');
  require('child_process').execFileSync('attrib', ['+s', sysFile]);

  await stubDialog([sysFile]);
  await page.click('#pickFilesBtn');
  await page.waitForTimeout(600);
  const refusedToast = await page.textContent('#toastRoot');
  check(
    '未开启开关时系统属性文件被拒绝',
    refusedToast.includes('系统文件属性') && refusedToast.includes('允许删除系统文件'),
    refusedToast.replace(/\s+/g, ' ').slice(0, 80)
  );

  await page.click('#settingsBtn');
  await page.waitForSelector('#settingsDialog[open]');
  await page.waitForTimeout(250);
  await page.bringToFront();
  await page.screenshot({ path: path.join(SHOTS, '13-settings-permissions.png') });
  await page.click('label.switch:has(#setAllowSystem)');
  await page.waitForSelector('#askDialog[open]');
  await page.waitForTimeout(200);
  await page.bringToFront();
  await page.screenshot({ path: path.join(SHOTS, '14-allow-system-confirm.png') });
  await page.click('#askDialog button[value="cancel"]');
  await page.waitForTimeout(250);
  check('取消开启开关时保持关闭', !(await page.isChecked('#setAllowSystem')));

  await page.click('label.switch:has(#setAllowSystem)');
  await page.waitForSelector('#askDialog[open]');
  await page.click('#askOkBtn');
  await page.waitForFunction(() => document.querySelector('#setAllowSystem').checked && !document.querySelector('#allowSystemNotice').hidden, null, { timeout: 5000 });
  check('确认后开启允许删除系统文件', (await page.isChecked('#setAllowSystem')) && (await page.isVisible('#allowSystemNotice')));
  await page.click('#settingsClose');
  await page.waitForTimeout(300);
  check('主界面显示系统文件警告条', await page.isVisible('#sysWarning'));

  await page.click('#pickFilesBtn');
  await page.waitForFunction(() => {
    const rows = Array.from(document.querySelectorAll('.queue-row'));
    return rows.some((r) => r.textContent.includes('系统属性文件.txt'));
  }, null, { timeout: 8000 });
  const sysRowText = await page.textContent('.queue-row:last-child');
  check('系统文件显示系统文件徽标', sysRowText.includes('系统文件'), sysRowText.replace(/\s+/g, ' ').slice(0, 80));
  await page.bringToFront();
  await page.screenshot({ path: path.join(SHOTS, '15-system-file-queue.png') });

  await page.click('#deleteBtn');
  await page.waitForSelector('#confirmDialog[open]');
  await page.waitForTimeout(200);
  check('删除确认框显示系统文件警告', await page.isVisible('#confirmSystemWarning'));
  await page.bringToFront();
  await page.screenshot({ path: path.join(SHOTS, '16-system-file-confirm.png') });
  await page.click('#confirmOkBtn');
  await page.waitForFunction(() => {
    const rows = Array.from(document.querySelectorAll('.queue-row'));
    const target = rows.find((r) => r.textContent.includes('系统属性文件.txt'));
    return target && target.querySelector('.chip') && target.querySelector('.chip').textContent.includes('已删除');
  }, null, { timeout: 15000 });
  check('开启开关后系统属性文件被删除', !fs.existsSync(sysFile));

  await page.click('#settingsBtn');
  await page.waitForSelector('#settingsDialog[open]');
  await page.click('label.switch:has(#setAllowSystem)');
  await page.waitForFunction(() => !document.querySelector('#setAllowSystem').checked && document.querySelector('#allowSystemNotice').hidden, null, { timeout: 5000 });
  check('可关闭允许删除系统文件', !(await page.isChecked('#setAllowSystem')));
  await page.click('#settingsClose');
  await page.waitForTimeout(250);
  check('关闭开关后主界面警告条隐藏', !(await page.isVisible('#sysWarning')));

  // 5. 重启队列视图
  await page.click('#navPending');
  await page.waitForSelector('#view-pending.active');
  await page.waitForTimeout(500);
  const pendingRows = await page.locator('.pending-row').count();
  check('重启队列视图可显示条目', pendingRows > 0, `rows=${pendingRows}`);
  await page.bringToFront();
  await page.screenshot({ path: path.join(SHOTS, '07-pending.png') });

  // 6. 操作记录视图
  await page.click('#navHistory');
  await page.waitForSelector('#view-history.active');
  await page.waitForTimeout(500);
  const historyRows = await page.locator('.history-row').count();
  const historyText = await page.textContent('#historyList');
  check('操作记录包含删除日志', historyRows > 0 && historyText.includes('已删除'), `rows=${historyRows}`);
  await page.bringToFront();
  await page.screenshot({ path: path.join(SHOTS, '08-history.png') });

  // 7. 设置与深色主题
  await page.click('#navDelete');
  await page.click('#settingsBtn');
  await page.waitForSelector('#settingsDialog[open]');
  await page.waitForTimeout(250);
  await page.bringToFront();
  await page.screenshot({ path: path.join(SHOTS, '09-settings.png') });
  await page.click('#themeSegmented button[data-theme-choice="dark"]');
  await page.waitForTimeout(350);
  check('深色主题生效', (await page.getAttribute('html', 'data-theme')) === 'dark');
  await page.click('#settingsClose');
  await page.waitForTimeout(300);
  await page.bringToFront();
  await page.screenshot({ path: path.join(SHOTS, '10-dark.png') });

  // 8. 恢复浅色主题
  await page.click('#settingsBtn');
  await page.click('#themeSegmented button[data-theme-choice="light"]');
  await page.waitForTimeout(250);
  await page.click('#settingsClose');

  // 9. 清空列表（全部已完成时直接清空）
  await page.click('#clearAllBtn');
  await page.waitForFunction(() => document.querySelectorAll('.queue-row').length === 0);
  check('清空列表', (await page.locator('.queue-row').count()) === 0);

  check('渲染进程无报错', errors.length === 0, errors.join(' | '));

  await app.close();
  try {
    fs.rmSync(sandbox, { recursive: true, force: true });
  } catch {
    // 忽略
  }

  const failed = results.filter((r) => !r.pass);
  console.log(`\n${results.length - failed.length}/${results.length} passed`);
  if (failed.length > 0) process.exit(1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
