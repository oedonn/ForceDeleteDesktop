const { execFileSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const candidates = [
  path.join(process.env.WINDIR || 'C:\\Windows', 'Microsoft.NET', 'Framework64', 'v4.0.30319', 'csc.exe'),
  path.join(process.env.WINDIR || 'C:\\Windows', 'Microsoft.NET', 'Framework', 'v4.0.30319', 'csc.exe'),
];

const csc = candidates.find((p) => fs.existsSync(p));
if (!csc) {
  console.error('未找到 .NET Framework 4 csc.exe，无法编译辅助程序。');
  process.exit(1);
}

const dir = __dirname;
const src = path.join(dir, 'ForceDeleteHelper.cs');
const out = path.join(dir, 'ForceDeleteHelper.exe');

const args = [
  '/nologo',
  '/optimize+',
  '/target:exe',
  '/platform:anycpu',
  `/out:${out}`,
  '/r:System.dll',
  '/r:System.Core.dll',
  '/r:System.Web.Extensions.dll',
  '/r:Microsoft.CSharp.dll',
  src,
];

execFileSync(csc, args, { stdio: 'inherit' });
console.log(`已编译：${out}`);
