'use strict';

const path = require('path');
const fs = require('fs');
const os = require('os');
const { _electron: electron } = require('playwright-core');

const ROOT = path.join(__dirname, '..');

const results = [];
function check(name, condition, detail) {
  results.push({ name, pass: !!condition, detail: detail || '' });
  console.log(`${condition ? 'PASS' : 'FAIL'}  ${name}${detail ? ` — ${detail}` : ''}`);
}

async function launch(userData) {
  const app = await electron.launch({
    executablePath: require('electron'),
    args: [ROOT, `--user-data-dir=${userData}`],
    cwd: ROOT,
  });
  await app.evaluate(({ dialog }) => {
    global.__fdPromptCalls = [];
    dialog.showMessageBox = async (win, options) => {
      const opts = options || win;
      global.__fdPromptCalls.push({
        message: opts.message,
        detail: opts.detail,
        buttons: opts.buttons,
        checkboxLabel: opts.checkboxLabel,
      });
      return { response: 1, checkboxChecked: true };
    };
  });
  const page = await app.firstWindow();
  await page.waitForLoadState('domcontentloaded');
  await page.waitForTimeout(1600);
  const calls = await app.evaluate(() => global.__fdPromptCalls || []);
  return { app, page, calls };
}

async function main() {
  const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), 'fd-prompt-'));
  const userData = path.join(sandbox, 'userdata');
  const settingsFile = path.join(userData, 'settings.json');

  const first = await launch(userData);
  check('启动时弹出管理员授权询问', first.calls.length === 1, `calls=${first.calls.length}`);
  const call = first.calls[0] || {};
  check('询问内容包含管理员权限与不再询问选项', /管理员权限/.test(call.message || '') && /下次启动不再询问/.test(call.checkboxLabel || ''), call.message || '');
  check('询问提供授权与暂不授权两个选项', Array.isArray(call.buttons) && call.buttons.length === 2, JSON.stringify(call.buttons || []));
  const saved = fs.existsSync(settingsFile) ? JSON.parse(fs.readFileSync(settingsFile, 'utf8')) : {};
  check('勾选不再询问后写入设置', saved.adminPromptDismissed === true, JSON.stringify(saved));
  const adminTitle = await first.page.textContent('#adminTitle');
  check('暂不授权后保持标准权限', adminTitle === '标准权限', adminTitle);
  await first.app.close();

  const second = await launch(userData);
  check('已勾选不再询问时下次启动不再弹出', second.calls.length === 0, `calls=${second.calls.length}`);
  await second.app.close();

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
