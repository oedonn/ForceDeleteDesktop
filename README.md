# 强制删除 · ForceDelete Desktop

Windows 上**解除文件占用并彻底删除**的桌面工具。拖进被占用的文件或文件夹，它会先从最轻的方式往上试：直接删 → 关掉占着它的资源管理器窗口 → 关闭持有句柄的进程（不杀进程）→ 停掉占用服务 → 结束占用进程，只有全部失败才登记"重启后删除"，兜底但绝不轻易放弃。

由早期的 `强制删除进程.ps1` / `.bat` 重构而来，现在是 Electron 桌面应用。

![主界面](ForceDeleteDesktop/screenshots/02-queue.png)

## 核心能力

- **拖放即用**：拖文件/文件夹到窗口任意位置，或从剪贴板粘贴路径、命令行参数预填
- **先解占用再删**：句柄级扫描（`NtQuerySystemInformation` + `DuplicateHandle`），能不杀进程就不杀；结束资源管理器后会自动重启
- **重启删除队列**：可视化管理系统 `PendingFileRenameOperations`，支持单条 / 全部取消
- **管理员权限按需授权**：启动时可选择授权，通过常驻提权 worker 执行高危操作，不再逐次弹 UAC
- **危险操作开关**：默认禁止删除系统文件；手动开启后有强警告二次确认，磁盘根目录、Windows 目录本身、`$Recycle.Bin`、`System Volume Information`、启动/分页文件始终拒删
- **操作记录**：每次删除都写日志（`%APPDATA%\ForceDelete\logs\删除记录.log`），可搜索、可清空
- **外观**：浅色 / 深色 / 跟随系统，窗口状态记忆，单实例

详细功能、安全规则与实现说明见 [ForceDeleteDesktop/README.md](ForceDeleteDesktop/README.md)。

## 目录结构

```
强制删除/
├─ ForceDeleteDesktop/        # Electron 主程序
│  ├─ src/main/               # 主进程：engine.js（删除引擎）、helper.js、logger.js、store.js
│  ├─ src/renderer/           # 渲染层：index.html / app.js / styles.css / icons.js
│  ├─ helper/                 # C# 提权 worker 源码 + 编译脚本
│  ├─ tests/                  # 引擎单测 + e2e（含锁定文件夹具）
│  ├─ screenshots/            # 界面截图
│  └─ docs/                   # 测试报告
├─ 强制删除进程.ps1           # 早期 PowerShell 版本（历史保留）
└─ 强制删除进程.bat           # 早期批处理入口
```

## 开发与打包

```bash
cd ForceDeleteDesktop
npm install
npm start            # 开发运行
npm test             # 引擎单测
npm run dist         # 打包安装版 + 便携版
```

打包产物在 `ForceDeleteDesktop/release/`，不进仓库。

## 下载

已编译好的版本见 [Releases](../../releases)：

- `ForceDelete-Setup-x.y.z.exe` —— 安装版（NSIS，中文向导，可选安装目录）
- `ForceDelete-x.y.z-portable.exe` —— 便携版，双击即用

## 运行环境

- Windows 10 / 11 x64
- 删除系统文件或处理受保护进程时需要管理员权限
- 未签名 exe，首次运行可能触发 SmartScreen，点"更多信息 → 仍要运行"即可
