# 强制删除桌面版（ForceDelete Desktop）

基于原 `强制删除进程.ps1` / `强制删除进程.bat` 重构的 Windows 桌面应用：拖入被占用的文件或文件夹，优先解除占用直接删除（关闭句柄 / 停止服务 / 结束进程），无法当场删除时才登记为重启后删除（不进入回收站）。

![主界面](screenshots/02-queue.png)

## 功能

- **添加目标**：拖放文件/文件夹到窗口任意位置、选择文件、选择文件夹、剪贴板粘贴路径（支持「复制为路径」的引号格式）、命令行参数预填（把文件拖到 exe 上）
- **待删除列表**：名称、路径、大小、文件数、实时状态；支持单项移除、清除已完成、清空列表、双击打开所在位置
- **删除前确认**：显示待删清单与总大小（可在设置或底栏关闭）；包含系统文件时额外显示系统文件警告
- **占用进程对话框**：列出占用进程（PID、名称、程序路径），区分普通进程、服务（显示服务名）、资源管理器与受保护进程；提供「结束所选进程并删除」「解除占用并删除」「登记重启删除」「暂不处理」
- **尽量直接删除（无需重启）**：
  1. 直接删除
  2. 关闭占用该文件夹的资源管理器窗口后重试
  3. 关闭占用进程持有的文件句柄（`NtQuerySystemInformation` 句柄扫描 + `DuplicateHandle` 关闭，不结束进程）后重试
  4. 停止占用目标的服务后重试
  5. 结束所选占用进程（结束资源管理器后自动重启）后重试
  6. 仍无法删除时才登记重启后彻底删除（最后兜底）
- **管理员权限**：启动时询问是否授权管理员权限（可勾选「下次启动不再询问」）；同意后通过常驻提权 worker 执行需要管理员权限的操作，后续不再逐次询问；侧栏权限卡片与设置页「权限」区可随时授权 / 取消授权
- **允许删除系统文件**：设置页「危险操作」开关，默认关闭；开启时弹出强警告二次确认，开启后 Windows 目录内文件与带系统属性的文件可被删除（仍显示「系统文件」徽标、主界面警告条与删除确认警告）；磁盘根目录、Windows 目录本身、`$Recycle.Bin` / `System Volume Information` / `Recovery`、启动/分页文件始终拒绝
- **重启删除队列**：查看系统 `PendingFileRenameOperations` 中的删除条目，支持单条取消 / 全部取消（需要管理员授权）
- **操作记录**：查看、搜索、打开日志文件、清空；日志位于 `%APPDATA%\ForceDelete\logs\删除记录.log`
- **外观**：浅色 / 深色 / 跟随系统，窗口状态记忆，单实例
- **安全规则**（沿用并增强原脚本）：
  - 拒绝磁盘根目录、Windows 目录本身、`$Recycle.Bin` / `System Volume Information` / `Recovery`、系统启动与分页文件（即使开启「允许删除系统文件」）
  - 默认拒绝 Windows 目录内文件与带 Windows 系统属性的文件；开启「允许删除系统文件」后允许但全程警告
  - 拒绝符号链接/重解析点（不跟随）
  - 拒绝本程序所在目录及其祖先目录
  - 只读文件自动清除只读属性后删除；文件夹递归处理；支持超过 260 字符的长路径
  - 结束进程前校验 PID + 启动时间，防止 PID 复用误杀；系统/关键进程与 Windows 目录中的进程不会被结束

## 界面预览

| 占用进程对话框（解除占用 / 结束进程） | 删除结果与实时日志 |
| --- | --- |
| ![占用进程](screenshots/12-lockers-unlock.png) | ![删除结果](screenshots/06-after-kill.png) |

| 设置（权限与危险操作） | 开启「允许删除系统文件」二次确认 |
| --- | --- |
| ![设置](screenshots/13-settings-permissions.png) | ![系统文件确认](screenshots/14-allow-system-confirm.png) |

| 系统文件徽标与警告条 | 删除确认中的系统文件警告 |
| --- | --- |
| ![系统文件队列](screenshots/15-system-file-queue.png) | ![系统文件删除确认](screenshots/16-system-file-confirm.png) |

| 重启删除队列 | 操作记录 |
| --- | --- |
| ![重启队列](screenshots/07-pending.png) | ![操作记录](screenshots/08-history.png) |

| 设置 | 深色主题 |
| --- | --- |
| ![设置](screenshots/09-settings.png) | ![深色主题](screenshots/10-dark.png) |

## 工作原理

- **Electron 主进程（Node）**：窗口与 IPC、目标检查、递归删除、流程编排、日志
- **`ForceDeleteHelper.exe`**（C# / .NET Framework 4，随应用打包，系统自带 `csc.exe` 即可编译）：
  - Restart Manager（`rstrtmgr.dll`）查询占用进程（文件夹会递归注册其中最多 200 个文件），并标注服务名、是否可结束 / 可停止服务 / 是否资源管理器
  - 句柄扫描解锁：`NtQuerySystemInformation(SystemExtendedHandleInformation)` 枚举句柄，`DuplicateHandle` 复制后按最终路径匹配目标，再以 `DUPLICATE_CLOSE_SOURCE` 关闭占用进程持有的句柄（不结束进程）
  - 停止服务：`OpenSCManager` / `OpenService` / `ControlService`（需要管理员权限）
  - 结束进程（校验 PID + 启动时间；保护系统/关键进程）
  - `MoveFileEx(..., MOVEFILE_DELAY_UNTIL_REBOOT)` 登记重启删除，并回读注册表验证
  - 读取 / 修改 `PendingFileRenameOperations`
  - 关闭指向目标文件夹的资源管理器窗口（`Shell.Application`）
  - 常驻提权 worker：`start-server` 通过 `ShellExecuteEx("runas")` 启动 `elevate-server`，按 job 文件轮询执行结束进程 / 停止服务 / 解除占用 / 删除 / 登记重启删除，通过进度文件与结果文件回传；父进程退出后自动退出
  - 一次性提权 worker：`elevate` 在单次 UAC 授权内批量执行动作（未授权时的兜底）
  - 文件属性读取与删除使用 Win32 API（`GetFileAttributesExW` / `DeleteFileW` / `RemoveDirectoryW`），支持 `\\?\` 长路径
- **权限模型**：普通删除、关闭同用户进程句柄、结束同用户进程无需管理员权限；启动时询问是否授权管理员权限，同意后常驻提权 worker 直接执行需要管理员权限的操作（停止服务、结束高权限进程、登记/取消重启删除），不再逐次询问；未授权时按需请求一次性 UAC，取消授权时目标保留并给出明确提示。
- **渲染进程**：原生 HTML/CSS/JS（无前端框架），`contextIsolation` + 预加载脚本桥接

## 目录结构

```
ForceDeleteDesktop/
├── package.json
├── helper/
│   ├── ForceDeleteHelper.cs      # C# 辅助程序源码
│   ├── ForceDeleteHelper.exe     # 编译产物（随应用打包）
│   └── build-helper.js           # 使用系统 csc.exe 编译
├── src/
│   ├── main/
│   │   ├── main.js               # Electron 主进程、窗口、IPC
│   │   ├── preload.js            # contextBridge API
│   │   ├── engine.js             # 删除引擎（检查、递归、占用处理、重启登记）
│   │   ├── helper.js             # 辅助程序封装（含提权 worker 进度轮询）
│   │   ├── logger.js             # 操作日志
│   │   └── store.js              # 设置与窗口状态
│   └── renderer/
│       ├── index.html
│       ├── styles.css
│       ├── icons.js
│       └── app.js
├── tests/
│   ├── engine.test.js            # 引擎集成测试（21 项）
│   ├── e2e-admin-prompt.js       # 启动管理员授权询问测试（6 项）
│   ├── e2e.js                    # Playwright Electron 端到端测试（33 项）
│   ├── e2e-packaged.js           # 打包版冒烟测试
│   └── fixtures/                 # TestLocker 占用测试程序
├── scripts/make-icon.ps1         # 生成应用图标
├── build/                        # icon.ico / icon.png
├── docs/测试报告.md
├── screenshots/
└── release/                      # 构建产物
```

## 开发与构建

环境：Windows 10/11 x64、Node.js 20+、系统自带 .NET Framework 4（`C:\Windows\Microsoft.NET\Framework64\v4.0.30319\csc.exe`）。

```powershell
npm install
npm run build:helper     # 编译 helper/ForceDeleteHelper.exe
npm start                # 开发运行
npm test                 # 引擎集成测试
npm run test:prompt      # 启动管理员授权询问测试
npm run test:e2e         # 端到端测试（Playwright 驱动 Electron）
npm run test:packaged    # 打包版冒烟测试
npm run dist             # 构建 NSIS 安装包 + 便携版（输出到 release/）
```

> 构建时若下载 electron-builder 二进制失败，可设置镜像：
> `$env:ELECTRON_BUILDER_BINARIES_MIRROR="https://npmmirror.com/mirrors/electron-builder-binaries/"`

## 构建产物

- `release/ForceDelete-Setup-1.1.0.exe` — NSIS 安装包（约 103 MB，可选安装目录，创建桌面与开始菜单快捷方式，支持静默安装 `/S`）
- `release/ForceDelete-1.1.0-portable.exe` — 便携版单文件（约 94 MB，启动时解压到临时目录）
- `release/win-unpacked/ForceDelete.exe` — 免安装解压版（启动最快；快捷方式「强制删除桌面版」指向此版本）
- `../强制删除桌面版-安装包-1.1.0.exe` — 安装包副本（与原工具放在同一目录，可直接复制到其他电脑）
- `../强制删除桌面版-便携版.exe` — 便携版副本（与原工具放在同一目录）

## 在其他电脑上安装使用

- 安装包为自包含 x64 安装包（内置 Electron 与辅助程序 `ForceDeleteHelper.exe`，仅依赖 Windows 10/11 自带的 .NET Framework 4），不依赖本机路径或原工具文件，可直接复制到其他 Windows 10/11 x64 电脑使用。
- 安装向导会依次询问「安装选项」（所有用户 / 仅为我安装）与「选定安装位置」：默认位置为 `C:\Users\<用户名>\AppData\Local\Programs\ForceDelete`，可点「浏览」改到其他目录；不修改则安装到默认位置。选择「所有用户」或安装到受保护目录时 Windows 会请求管理员权限。
- 安装包未做代码签名，其他电脑首次运行可能出现 SmartScreen「Windows 已保护你的电脑」提示，点「更多信息 → 仍要运行」即可。
- 便携版 `强制删除桌面版-便携版.exe` 为单文件，复制到其他电脑双击即可运行（启动时解压到临时目录）。
- 应用设置与日志保存在当前用户的 `%APPDATA%\ForceDelete`，不随安装目录变化。

## 参考的开源项目

调研了 GitHub 上同类工具的实现与交互，主要参考：

- [microsoft/PowerToys — File Locksmith](https://github.com/microsoft/PowerToys)：用 Restart Manager / 句柄扫描定位占用进程，界面列出进程并支持结束任务、以管理员身份重启
- [windows10hater/DelUnlock](https://github.com/windows10hater/DelUnlock)：Restart Manager + 句柄扫描 + `MoveFileExW` 重启删除；保护系统关键进程、拒绝危险路径
- [obroom/obunlock](https://github.com/obroom/obunlock)：四路占用检测（句柄扫描、映射镜像、文件侧查询、Restart Manager）、POSIX 语义删除、重启删除、PID 复用校验
- [AhmedElbehary-Dev/ForcedDeleteFiles](https://github.com/AhmedElbehary-Dev/ForcedDeleteFiles)：WinForms 强制删除 + 重启删除 + 逐项移除
- [kapasia628/pexoris](https://github.com/kapasia628/pexoris)：Restart Manager、拖放、结束进程、重启删除
- [GeniaPixia/Genia-Unlocker](https://github.com/GeniaPixia/Genia-Unlocker)：解锁 / 强制解锁 / 结束进程 / 删除 / 重启删除的分级流程
- [karedas/lockhound](https://github.com/karedas/lockhound)、[Yokkenss/FileUnlock](https://github.com/Yokkenss/FileUnlock)、[EdenwareApps/FileUnlocker](https://github.com/EdenwareApps/FileUnlocker)、[theminji/windows-force-delete](https://github.com/theminji/windows-force-delete)

本项目的占用检测沿用原脚本的 Restart Manager 方案（与 PowerToys File Locksmith 同源），未引入内核驱动或句柄注入；交互上吸收了上述工具「列出占用进程 → 用户勾选 → 结束并删除 / 登记重启删除」的分级设计。

## 已知限制

- 管理员授权、停止服务、登记/取消重启删除需要管理员权限：标准用户会看到 UAC 凭据提示；取消授权时目标保留并给出提示
- 关闭句柄解锁对同用户进程有效；高权限进程（如以管理员运行的程序、系统服务）持有的句柄需要先授权管理员权限
- 停止服务仅对可停止的服务有效；系统关键服务（如 RPC、DCOM 等）受保护，不会尝试停止
- Restart Manager 无法识别空文件夹被进程作为工作目录占用的情况，此时通过句柄扫描关闭工作目录句柄后直接删除；若句柄无法关闭才回退到登记重启删除
- 删除不会进入回收站
- 便携版每次启动会解压到临时目录，启动比安装版/解压版慢 1–2 秒

## 测试结果

详见 [docs/测试报告.md](docs/测试报告.md)。摘要：引擎集成测试 21/21 通过，启动授权询问测试 6/6 通过，端到端测试 33/33 通过，打包版冒烟测试通过；已实测强制删除被 `TestLocker` 与原项目 `占用测试程序_副本2.exe` 占用的文件，以及关闭句柄解除占用后直接删除（占用进程保持存活）、开启「允许删除系统文件」后删除系统属性文件。
