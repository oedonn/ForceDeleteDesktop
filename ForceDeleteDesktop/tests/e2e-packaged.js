'use strict';

const path = require('path');
const fs = require('fs');
const os = require('os');
const { spawn } = require('child_process');
const { _electron: electron } = require('playwright-core');

const ROOT = path.join(__dirname, '..');
const EXE = process.env.FD_EXE || path.join(ROOT, 'release', 'win-unpacked', 'ForceDelete.exe');
const LOCKER = path.join(__dirname, 'fixtures', 'TestLocker.exe');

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
  if (!fs.existsSync(EXE)) {
    console.error(`找不到打包后的程序：${EXE}`);
    process.exit(1);
  }
  const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), 'fd-pkg-'));
  const lockedFile = path.join(sandbox, '打包版占用测试.txt');
  fs.writeFileSync(lockedFile, 'packaged app test');
  const locker = await startLocker(['file', lockedFile]);

  const app = await electron.launch({
    executablePath: EXE,
    args: ['--no-admin-prompt', `--user-data-dir=${path.join(sandbox, 'userdata')}`],
  });
  const page = await app.firstWindow();
  const errors = [];
  page.on('pageerror', (err) => errors.push(err.message));
  page.on('console', (msg) => {
    if (msg.type() === 'error') errors.push(msg.text());
  });
  await page.waitForLoadState('domcontentloaded');
  await page.waitForTimeout(1000);

  const title = await page.textContent('h1');
  console.log('h1:', title);
  const info = await app.evaluate(({ app: electronApp }) => ({
    packaged: electronApp.isPackaged,
    version: electronApp.getVersion(),
    userData: electronApp.getPath('userData'),
  }));
  console.log('info:', JSON.stringify(info));

  await app.evaluate(({ dialog }, filePaths) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths });
  }, [lockedFile]);
  await page.click('#pickFilesBtn');
  await page.waitForSelector('.queue-row');
  await page.click('#deleteBtn');
  await page.waitForSelector('#confirmDialog[open]');
  await page.click('#confirmOkBtn');
  await page.waitForSelector('#lockersDialog[open]', { timeout: 15000 });
  const lockerText = await page.textContent('#lockersBody');
  const found = lockerText.includes('TestLocker');
  const hasUnlockBtn = !(await page.isDisabled('#lockersUnlockBtn'));
  await page.click('#lockersKillBtn');
  await page.waitForFunction(() => {
    const chip = document.querySelector('.queue-row .chip');
    return chip && chip.textContent.includes('已删除');
  }, null, { timeout: 15000 });

  const deleted = !fs.existsSync(lockedFile);
  const exited = await waitForExit(locker);
  const adminTitle = await page.textContent('#adminTitle');
  await page.click('#settingsBtn');
  await page.waitForSelector('#settingsDialog[open]');
  const hasAllowSystem = (await page.locator('#setAllowSystem').count()) === 1;
  const hasAdminSetting = (await page.locator('#adminSettingBtn').count()) === 1;
  await page.click('#settingsClose');
  console.log(
    `packaged=${info.packaged} lockerFound=${found} hasUnlockBtn=${hasUnlockBtn} deleted=${deleted} lockerExited=${exited} adminTitle=${adminTitle} hasAllowSystem=${hasAllowSystem} hasAdminSetting=${hasAdminSetting} errors=${errors.length}`
  );
  await page.screenshot({ path: path.join(ROOT, 'screenshots', '11-packaged.png') });
  await app.close();
  try {
    fs.rmSync(sandbox, { recursive: true, force: true });
  } catch {
    // 忽略
  }
  if (
    !info.packaged ||
    !found ||
    !hasUnlockBtn ||
    !deleted ||
    !exited ||
    adminTitle !== '标准权限' ||
    !hasAllowSystem ||
    !hasAdminSetting ||
    errors.length > 0
  ) {
    process.exit(1);
  }
  console.log('PACKAGED SMOKE PASS');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
