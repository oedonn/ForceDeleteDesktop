param(
    [switch]$AdminWorker,
    [string]$InputFile,
    [string]$PendingAction,
    [int]$CancelIndex = -1
)

$ErrorActionPreference = 'Stop'

Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
using System.Text;

public enum RmAppType
{
    Unknown = 0,
    MainWindow = 1,
    OtherWindow = 2,
    Service = 3,
    Explorer = 4,
    Console = 5,
    Critical = 1000
}

[StructLayout(LayoutKind.Sequential)]
public struct RmUniqueProcess
{
    public int ProcessId;
    public System.Runtime.InteropServices.ComTypes.FILETIME ProcessStartTime;
}

[StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
public struct RmProcessInfo
{
    public RmUniqueProcess Process;
    [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 256)]
    public string ApplicationName;
    [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 64)]
    public string ServiceShortName;
    public RmAppType ApplicationType;
    public uint ApplicationStatus;
    public uint TerminalSessionId;
    [MarshalAs(UnmanagedType.Bool)]
    public bool Restartable;
}

public static class RestartManager
{
    [DllImport("rstrtmgr.dll", CharSet = CharSet.Unicode)]
    public static extern int RmStartSession(out uint sessionHandle, int sessionFlags, StringBuilder sessionKey);

    [DllImport("rstrtmgr.dll", CharSet = CharSet.Unicode)]
    public static extern int RmRegisterResources(
        uint sessionHandle, uint fileCount, string[] fileNames,
        uint applicationCount, RmUniqueProcess[] applications,
        uint serviceCount, string[] serviceNames);

    [DllImport("rstrtmgr.dll")]
    public static extern int RmGetList(
        uint sessionHandle, out uint needed, ref uint processCount,
        [In, Out] RmProcessInfo[] affectedApplications, ref uint rebootReasons);

    [DllImport("rstrtmgr.dll")]
    public static extern int RmEndSession(uint sessionHandle);
}

public static class NativeMethods
{
    // MOVEFILE_DELAY_UNTIL_REBOOT = 4：登记系统重启后彻底删除
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    public static extern bool MoveFileEx(string lpExistingFileName, IntPtr lpNewFileName, int dwFlags);
}
'@ -ErrorAction Stop

# 操作日志文件（与本脚本同目录）
$script:LogFile = Join-Path $PSScriptRoot '删除记录.log'

function Write-Log {
    param([Parameter(Mandatory = $true)][string]$Message)

    try {
        $line = '[{0}] {1}' -f (Get-Date -Format 'yyyy-MM-dd HH:mm:ss'), $Message
        Add-Content -LiteralPath $script:LogFile -Value $line -Encoding UTF8 -ErrorAction Stop
    }
    catch {
        # 日志写入失败不影响删除功能
    }
}

function Test-ToolSelfPath {
    param([Parameter(Mandatory = $true)][string]$Path)

    # 只保护工具本体（bat/ps1/日志及工具目录本身），同目录下的其他文件（如测试程序）允许正常处理
    $full = [IO.Path]::GetFullPath($Path)
    $toolDir = [IO.Path]::GetFullPath($PSScriptRoot).TrimEnd('\')
    if ($full.TrimEnd('\').Equals($toolDir, [StringComparison]::OrdinalIgnoreCase)) {
        return $true
    }
    $selfNames = @('强制删除进程.bat', '强制删除进程.ps1', '删除记录.log')
    return [IO.Path]::GetFileName($full) -in $selfNames
}

function Get-PendingDeletes {
    # 读取系统重启删除队列（PendingFileRenameOperations），只返回"删除"条目
    $pending = $null
    try {
        $pending = (Get-ItemProperty -Path 'HKLM:\SYSTEM\CurrentControlSet\Control\Session Manager' -Name 'PendingFileRenameOperations' -ErrorAction SilentlyContinue).PendingFileRenameOperations
    }
    catch {
        return @()
    }
    if (-not $pending) {
        return @()
    }

    $result = @()
    for ($i = 0; $i -lt $pending.Count - 1; $i += 2) {
        $src = [string]$pending[$i]
        $dst = [string]$pending[$i + 1]
        # 删除条目：源路径非空，目标为空
        if (-not [string]::IsNullOrWhiteSpace($src) -and [string]::IsNullOrEmpty($dst)) {
            $display = $src
            if ($display.StartsWith('\??\', [StringComparison]::OrdinalIgnoreCase)) {
                $display = $display.Substring(4)
            }
            $result += [PSCustomObject]@{ Source = $src; Display = $display }
        }
    }
    return $result
}

function Show-PendingList {
    $list = @(Get-PendingDeletes)
    if ($list.Count -eq 0) {
        Write-Host '重启删除队列为空（当前没有待重启删除的文件）。' -ForegroundColor Green
        return
    }
    Write-Host "当前重启删除队列（共 $($list.Count) 条，重启电脑后删除）：" -ForegroundColor Cyan
    for ($n = 0; $n -lt $list.Count; $n++) {
        Write-Host ("  {0}. {1}" -f ($n + 1), $list[$n].Display) -ForegroundColor Yellow
    }
}

function Remove-PendingEntry {
    param(
        [Parameter(Mandatory = $true)][int]$Index,
        [Parameter(Mandatory = $false)][switch]$All
    )

    # 管理员权限下执行：从注册表移除指定编号（1 起）或全部待重启删除条目
    $regPath = 'HKLM:\SYSTEM\CurrentControlSet\Control\Session Manager'
    $regName = 'PendingFileRenameOperations'
    $prop = Get-ItemProperty -Path $regPath -Name $regName -ErrorAction SilentlyContinue
    if (-not $prop) {
        return 0
    }

    # 成对解析：保留"重命名/移动"等非删除条目，只对删除条目编号
    $allItems = @($prop.$regName)
    $pairs = New-Object System.Collections.Generic.List[object]
    for ($i = 0; $i -lt $allItems.Count - 1; $i += 2) {
        $src = [string]$allItems[$i]
        $dst = [string]$allItems[$i + 1]
        if (-not [string]::IsNullOrWhiteSpace($src)) {
            $pairs.Add([PSCustomObject]@{ Src = $src; Dst = $dst })
        }
    }

    $deleteIds = New-Object System.Collections.Generic.List[int]
    for ($p = 0; $p -lt $pairs.Count; $p++) {
        if ([string]::IsNullOrEmpty($pairs[$p].Dst)) {
            $deleteIds.Add($p)
        }
    }

    $removed = 0
    if ($All) {
        $removed = $deleteIds.Count
        $removePairs = @($deleteIds)
    }
    else {
        if ($Index -lt 1 -or $Index -gt $deleteIds.Count) {
            return -1
        }
        $removed = 1
        $removePairs = @($deleteIds[$Index - 1])
    }

    $newPairs = New-Object System.Collections.Generic.List[object]
    for ($p = 0; $p -lt $pairs.Count; $p++) {
        if ($removePairs -notcontains $p) {
            $newPairs.Add($pairs[$p])
        }
    }

    if ($newPairs.Count -gt 0) {
        $newArray = [string[]]@()
        foreach ($pair in $newPairs) {
            $newArray += $pair.Src
            $newArray += $pair.Dst
        }
        Set-ItemProperty -Path $regPath -Name $regName -Value $newArray -Type MultiString -ErrorAction Stop
    }
    else {
        Remove-ItemProperty -Path $regPath -Name $regName -ErrorAction SilentlyContinue
    }
    return $removed
}

function Invoke-PendingCancel {
    param(
        [Parameter(Mandatory = $false)][int]$Index,
        [Parameter(Mandatory = $false)][switch]$All
    )

    # 普通权限窗口调用：提权启动自身执行取消（写注册表需要管理员权限）
    $action = if ($All) { 'CANCELALL' } else { 'CANCEL' }
    $powershellPath = Join-Path $PSHOME 'powershell.exe'
    $argList = @(
        '-NoProfile', '-ExecutionPolicy', 'Bypass',
        '-File', ('"{0}"' -f $PSCommandPath),
        '-AdminWorker', '-PendingAction', $action
    )
    if (-not $All) {
        $argList += @('-CancelIndex', ([string]$Index))
    }
    try {
        $worker = Start-Process -FilePath $powershellPath -ArgumentList $argList `
            -Verb RunAs -Wait -PassThru -ErrorAction Stop
        if ($worker.ExitCode -ne 0) {
            Write-Host "取消操作退出代码：$($worker.ExitCode)" -ForegroundColor Yellow
        }
    }
    catch {
        Write-Host "无法启动管理员窗口执行取消：$($_.Exception.Message)" -ForegroundColor Red
    }
}

function Get-LockingProcesses {
    param([Parameter(Mandatory = $true)][string]$Path)

    # Restart Manager 只能注册文件、不能注册目录（直接注册目录会返回 ERROR_ACCESS_DENIED）
    # 因此对文件夹：递归收集其中的文件（不跟随符号链接，最多 200 个）逐个注册
    $filesToCheck = @()
    if (Test-Path -LiteralPath $Path -PathType Container) {
        try {
            $filesToCheck = @(Get-ChildItem -LiteralPath $Path -File -Recurse -Force -ErrorAction SilentlyContinue |
                Where-Object { ($_.Attributes -band [IO.FileAttributes]::ReparsePoint) -eq 0 } |
                Select-Object -First 200 |
                ForEach-Object { $_.FullName })
        }
        catch {
            $filesToCheck = @()
        }
    }
    else {
        $filesToCheck = @($Path)
    }
    if ($filesToCheck.Count -eq 0) {
        return @()
    }

    $sessionKey = New-Object System.Text.StringBuilder 33
    $session = [uint32]0
    $result = [RestartManager]::RmStartSession([ref]$session, 0, $sessionKey)
    if ($result -ne 0) {
        throw "无法启动 Windows 文件占用查询（错误码 $result）。"
    }

    try {
        $files = [string[]]$filesToCheck
        $result = [RestartManager]::RmRegisterResources(
            $session, [uint32]$files.Length, $files, 0, $null, 0, $null
        )
        if ($result -ne 0) {
            throw "无法查询目标文件的占用进程（错误码 $result）。"
        }

        $needed = [uint32]0
        $count = [uint32]0
        $reasons = [uint32]0
        $result = [RestartManager]::RmGetList(
            $session, [ref]$needed, [ref]$count, $null, [ref]$reasons
        )
        if ($result -eq 0 -and $needed -eq 0) {
            return @()
        }
        if ($result -ne 234) {
            throw "无法取得占用进程列表（错误码 $result）。"
        }

        $count = $needed
        $processes = New-Object 'RmProcessInfo[]' ([int]$count)
        $result = [RestartManager]::RmGetList(
            $session, [ref]$needed, [ref]$count, $processes, [ref]$reasons
        )
        if ($result -ne 0) {
            throw "无法读取占用进程列表（错误码 $result）。"
        }

        # 多个文件可能报告同一进程，按 PID + 启动时间去重
        $seenKeys = @{}
        $unique = @()
        foreach ($proc in ($processes | Select-Object -First ([int]$count))) {
            $key = '{0}:{1}:{2}' -f $proc.Process.ProcessId, $proc.Process.ProcessStartTime.dwHighDateTime, $proc.Process.ProcessStartTime.dwLowDateTime
            if (-not $seenKeys.ContainsKey($key)) {
                $seenKeys[$key] = $true
                $unique += $proc
            }
        }
        return $unique
    }
    finally {
        [void][RestartManager]::RmEndSession($session)
    }
}

function Test-ProtectedProcess {
    param([Parameter(Mandatory = $true)]$LockInfo)

    if ($LockInfo.ApplicationType -in @(
        [RmAppType]::Service, [RmAppType]::Explorer, [RmAppType]::Critical
    )) {
        return $true
    }

    $protectedNames = @(
        'System', 'Idle', 'Registry', 'smss', 'csrss', 'wininit', 'services',
        'lsass', 'winlogon', 'svchost', 'dwm', 'explorer', 'spoolsv'
    )
    try {
        $process = Get-Process -Id $LockInfo.Process.ProcessId -ErrorAction Stop
        if ($protectedNames -contains $process.ProcessName) {
            return $true
        }
        if (-not (Test-LockerProcessIdentity -Process $process -LockInfo $LockInfo)) {
            return $true
        }
        $processPath = $process.Path
        if ($processPath) {
            $windowsRoot = [IO.Path]::GetFullPath($env:windir).TrimEnd('\') + '\'
            if ($processPath.StartsWith($windowsRoot, [StringComparison]::OrdinalIgnoreCase)) {
                return $true
            }
        }
    }
    catch {
        return $true
    }
    return $false
}

function Test-LockerProcessIdentity {
    param(
        [Parameter(Mandatory = $true)]$Process,
        [Parameter(Mandatory = $true)]$LockInfo
    )

    try {
        $fileTime = $LockInfo.Process.ProcessStartTime
        $high = [BitConverter]::ToUInt32([BitConverter]::GetBytes([int32]$fileTime.dwHighDateTime), 0)
        $low = [BitConverter]::ToUInt32([BitConverter]::GetBytes([int32]$fileTime.dwLowDateTime), 0)
        $expectedStart = ([int64]$high -shl 32) -bor [int64]$low
        $expectedStartTime = [DateTime]::FromFileTimeUtc($expectedStart)
        $actualStartTime = $Process.StartTime.ToUniversalTime()
        return [Math]::Abs(($actualStartTime - $expectedStartTime).TotalSeconds) -le 1
    }
    catch {
        return $false
    }
}

function Remove-TargetFile {
    param([Parameter(Mandatory = $true)][string]$Path)

    try {
        Remove-Item -LiteralPath $Path -Force -ErrorAction Stop
        return $true
    }
    catch {
        Write-Host "删除未成功：$($_.Exception.Message)" -ForegroundColor Yellow
        return $false
    }
}

function Register-PendingDelete {
    param([Parameter(Mandatory = $true)][string]$Path)

    # 与 Remove-Target 一致的保护规则复查：受保护系统位置一律不登记
    if (Test-ProtectedSystemPath -Path $Path) {
        Write-Host "拒绝登记：受保护的系统位置：$Path" -ForegroundColor Red
        return $false
    }
    try {
        $item = Get-Item -LiteralPath $Path -Force -ErrorAction Stop
    }
    catch {
        Write-Host "目标不存在或不可访问，无法登记重启删除：$Path" -ForegroundColor Red
        return $false
    }
    if (($item.Attributes -band [IO.FileAttributes]::System) -ne 0) {
        Write-Host "拒绝登记：目标带 Windows 系统文件属性：$Path" -ForegroundColor Red
        return $false
    }
    if (($item.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0) {
        Write-Host "拒绝登记：符号链接/重解析点不会跟随：$Path" -ForegroundColor Red
        return $false
    }

    $fullPath = [IO.Path]::GetFullPath($Path)
    # 优先普通路径，超长路径自动改用 \\?\ 前缀
    $ok = [NativeMethods]::MoveFileEx($fullPath, [IntPtr]::Zero, 4)
    if (-not $ok) {
        $ok = [NativeMethods]::MoveFileEx('\\?\' + $fullPath, [IntPtr]::Zero, 4)
    }
    if (-not $ok) {
        Write-Host "登记重启删除失败（Win32 错误码 $([Runtime.InteropServices.Marshal]::GetLastWin32Error())）：$Path" -ForegroundColor Red
        return $false
    }

    # 从系统注册表回读验证登记是否真正写入
    $verified = $false
    try {
        $pending = (Get-ItemProperty -Path 'HKLM:\SYSTEM\CurrentControlSet\Control\Session Manager' -Name 'PendingFileRenameOperations' -ErrorAction SilentlyContinue).PendingFileRenameOperations
        if ($pending) {
            $pattern = '\\??\\' + [regex]::Escape($fullPath.TrimEnd('\'))
            $verified = @($pending | Where-Object { $_ -match $pattern }).Count -gt 0
        }
    }
    catch {
        $verified = $false
    }

    if ($verified) {
        Write-Host "已登记【重启后彻底删除】并经系统注册表验证，重启电脑后自动删除：$Path" -ForegroundColor Green
    }
    else {
        Write-Host "已登记【重启后彻底删除】，重启电脑后系统将自动删除：$Path" -ForegroundColor Green
    }
    Write-Log "登记重启后彻底删除：$Path"
    return $true
}

function Test-ProtectedSystemPath {
    param([Parameter(Mandatory = $true)][string]$Path)

    $fullPath = [IO.Path]::GetFullPath($Path)
    if ($fullPath.StartsWith('\\?\', [StringComparison]::OrdinalIgnoreCase)) {
        $fullPath = $fullPath.Substring(4)
    }

    $volumeRoot = [IO.Path]::GetPathRoot($fullPath)
    if ($fullPath.TrimEnd('\').Equals($volumeRoot.TrimEnd('\'), [StringComparison]::OrdinalIgnoreCase)) {
        return $true
    }

    $systemRoot = [IO.Path]::GetPathRoot([IO.Path]::GetFullPath($env:SystemDrive + '\'))
    $windowsRoot = [IO.Path]::GetFullPath($env:windir).TrimEnd('\')
    if ($fullPath.Equals($windowsRoot, [StringComparison]::OrdinalIgnoreCase) -or
            $fullPath.StartsWith($windowsRoot + '\', [StringComparison]::OrdinalIgnoreCase)) {
        return $true
    }

    $rootPath = [IO.Path]::GetPathRoot($fullPath)
    $relativePath = $fullPath.Substring($rootPath.Length)
    $rootName = ($relativePath -split '[\\/]', 2)[0]
    if ($rootPath.Equals($systemRoot, [StringComparison]::OrdinalIgnoreCase) -and
            $rootName -in @('$Recycle.Bin', 'System Volume Information', 'Recovery')) {
        return $true
    }

    $systemFiles = @(
        'bootmgr', 'bootnxt', 'boot.ini', 'bootsect.bak',
        'pagefile.sys', 'hiberfil.sys', 'swapfile.sys'
    )
    if ($rootPath.Equals($systemRoot, [StringComparison]::OrdinalIgnoreCase) -and
            $systemFiles -contains [IO.Path]::GetFileName($fullPath).ToLowerInvariant()) {
        return $true
    }

    return $false
}

function Close-ExplorerWindowsForPath {
    param([Parameter(Mandatory = $true)][string]$Path)

    # 文件夹删不掉最常见的原因是资源管理器正打开着它。
    # 只关闭"指向该文件夹本身或其子文件夹"的资源管理器窗口，不影响其他窗口。
    $closed = 0
    try {
        $target = [IO.Path]::GetFullPath($Path).TrimEnd('\')
        $shell = New-Object -ComObject Shell.Application
        $winCount = 0
        try { $winCount = [int]$shell.Windows.Count } catch { $winCount = 0 }
        for ($i = $winCount - 1; $i -ge 0; $i--) {
            try {
                $win = $shell.Windows.Item($i)
                $winPath = $null
                try { $winPath = [string]$win.Document.Folder.Self.Path } catch { }
                if ([string]::IsNullOrWhiteSpace($winPath)) {
                    try {
                        $url = [string]$win.LocationURL
                        if ($url -like 'file:*') {
                            $winPath = [Uri]::UnescapeDataString(([Uri]$url).LocalPath)
                        }
                    }
                    catch { }
                }
                if ([string]::IsNullOrWhiteSpace($winPath)) { continue }
                $winPath = $winPath.TrimEnd('\')
                if ($winPath.Equals($target, [StringComparison]::OrdinalIgnoreCase) -or
                        $winPath.StartsWith($target + '\', [StringComparison]::OrdinalIgnoreCase)) {
                    $win.Quit()
                    $closed++
                }
            }
            catch { }
        }
    }
    catch {
        return 0
    }
    return $closed
}

function Remove-LockedResource {
    param([Parameter(Mandatory = $true)][string]$Path)

    try {
        $lockers = @(Get-LockingProcesses -Path $Path)
    }
    catch {
        Write-Host $_.Exception.Message -ForegroundColor Red
        Write-Host '未能安全识别占用进程，因此不会强行结束任何程序。' -ForegroundColor Red
        return 'failed'
    }

    if ($lockers.Count -eq 0) {
        Write-Host '未检测到占用进程；不会结束无关程序。' -ForegroundColor Yellow
        return 'no_lockers'
    }

    $killable = @()
    Write-Host '检测到以下占用进程：' -ForegroundColor Yellow
    foreach ($locker in $lockers) {
        $processId = $locker.Process.ProcessId
        $name = $locker.ApplicationName
        if ([string]::IsNullOrWhiteSpace($name)) {
            $name = '未知进程'
        }
        if (Test-ProtectedProcess -LockInfo $locker) {
            Write-Host "  PID $processId  $name  [系统/关键进程或进程已变化，已跳过]" -ForegroundColor DarkYellow
        }
        else {
            Write-Host "  PID $processId  $name" -ForegroundColor Yellow
            $killable += $locker
        }
    }

    if ($killable.Count -eq 0) {
        Write-Host '所有占用进程均为受保护的系统进程；目标保留。' -ForegroundColor Red
        return 'protected'
    }

    if (-not $script:KillAuthorizedForBatch) {
        Write-Host '强制结束进程会丢失其未保存工作。' -ForegroundColor Red
        Write-Host '输入 KILL 将授权结束本批次目标文件的未受保护占用进程（本批次只需确认一次）。' -ForegroundColor Yellow
        $killConfirm = Read-Host '输入 KILL 确认'
        if ($killConfirm -cne 'KILL') {
            Write-Host '未结束进程，目标保留。' -ForegroundColor Yellow
            return 'cancelled'
        }
        $script:KillAuthorizedForBatch = $true
    }
    else {
        Write-Host '已确认本批次占用进程，继续处理此目标。' -ForegroundColor Yellow
    }

    foreach ($locker in $killable) {
        $processId = $locker.Process.ProcessId
        try {
            $process = Get-Process -Id $processId -ErrorAction Stop
            if (-not (Test-LockerProcessIdentity -Process $process -LockInfo $locker)) {
                Write-Host "  跳过 PID $processId：进程已退出或 PID 已被其他程序复用。" -ForegroundColor DarkYellow
                continue
            }
            $processPath = $process.Path
            if (($process.ProcessName -in @(
                    'System', 'Idle', 'Registry', 'smss', 'csrss', 'wininit', 'services',
                    'lsass', 'winlogon', 'svchost', 'dwm', 'explorer', 'spoolsv'
                )) -or ($processPath -and $processPath.StartsWith(
                    ([IO.Path]::GetFullPath($env:windir).TrimEnd('\') + '\'),
                    [StringComparison]::OrdinalIgnoreCase
                ))) {
                Write-Host "  跳过 PID $processId：进程在确认后变成受保护目标。" -ForegroundColor DarkYellow
                continue
            }
            Stop-Process -Id $processId -Force -ErrorAction Stop
            Write-Host "  已结束 PID $processId。" -ForegroundColor Green
            Write-Log "已结束占用进程 PID=$processId ($name) 目标：$Path"
        }
        catch {
            Write-Host "  无法结束 PID $processId：$($_.Exception.Message)" -ForegroundColor Red
        }
    }

    Start-Sleep -Milliseconds 700
    return 'killed'
}

function Remove-Target {
    param([Parameter(Mandatory = $true)][string]$Path)

    try {
        $Path = [IO.Path]::GetFullPath($Path)
    }
    catch {
        Write-Host "无效路径：$Path" -ForegroundColor Red
        return
    }

    Write-Log "开始处理：$Path"

    if (Test-ToolSelfPath -Path $Path) {
        Write-Host "拒绝操作：这是本工具自身的文件（工具所在目录），删除会导致工具失效：$Path" -ForegroundColor Red
        Write-Log "拒绝（工具自身）：$Path"
        return
    }

    if (Test-ProtectedSystemPath -Path $Path) {
        Write-Host "拒绝操作：这是 Windows 目录或受保护的系统位置：$Path" -ForegroundColor Red
        Write-Log "拒绝（受保护系统位置）：$Path"
        return
    }

    try {
        $item = Get-Item -LiteralPath $Path -Force -ErrorAction Stop
    }
    catch {
        Write-Host "目标不存在或不可访问：$Path ($($_.Exception.Message))" -ForegroundColor Red
        Write-Log "处理失败（目标不存在/不可访问）：$Path"
        return
    }

    if (($item.Attributes -band [IO.FileAttributes]::System) -ne 0) {
        Write-Host "拒绝操作：目标带有 Windows 系统文件属性：$Path" -ForegroundColor Red
        Write-Log "拒绝（系统文件属性）：$Path"
        return
    }

    if (($item.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0) {
        Write-Host "拒绝处理符号链接或重解析点：$Path" -ForegroundColor Red
        Write-Log "拒绝（符号链接/重解析点）：$Path"
        return
    }

    Write-Host ''
    Write-Host "正在处理：$Path" -ForegroundColor Cyan
    if ($item.PSIsContainer) {
        try {
            $children = @(Get-ChildItem -LiteralPath $Path -Force -ErrorAction Stop)
        }
        catch {
            Write-Host "无法列出目录内容：$($_.Exception.Message)" -ForegroundColor Red
            return
        }

        foreach ($child in $children) {
            Remove-Target -Path $child.FullName
        }

        try {
            $remaining = @(Get-ChildItem -LiteralPath $Path -Force -ErrorAction Stop)
        }
        catch {
            Write-Host "无法确认目录剩余内容，保留该目录：$Path" -ForegroundColor Red
            return
        }
        if ($remaining.Count -gt 0) {
            # 若剩余子项全部已登记"重启后删除"，则把当前目录一并登记：
            # 重启时子项先被删除、目录变空后再删除（若目录非空则删除失败，无害）
            $pendingPaths = @(Get-PendingDeletes | ForEach-Object { $_.Display })
            $allPending = $true
            foreach ($child in $remaining) {
                if ($pendingPaths -notcontains $child.FullName) {
                    $allPending = $false
                    break
                }
            }
            if ($allPending) {
                Write-Host "剩余子项均已登记重启删除，将当前目录一并登记：$Path" -ForegroundColor Yellow
                Write-Log "剩余子项均已登记，登记当前目录一并重启删除：$Path"
                if (-not (Register-PendingDelete -Path $Path)) {
                    Write-Host '目录登记重启删除失败，保留目录。' -ForegroundColor Red
                }
            }
            else {
                Write-Host "目录仍有受保护或未能删除的内容，保留目录：$Path" -ForegroundColor Yellow
                Write-Log "保留（子项未能删除）：$Path"
            }
            return
        }

        try {
            Remove-Item -LiteralPath $Path -Force -ErrorAction Stop
            Write-Host "已删除文件夹：$Path" -ForegroundColor Green
            Write-Log "已删除：$Path"
            return
        }
        catch {
            Write-Host "删除文件夹失败：$($_.Exception.Message)" -ForegroundColor Yellow

            # 第一步：文件夹删不掉最常见是因为资源管理器正打开着它，先关闭这些窗口再重试
            $closedWindows = Close-ExplorerWindowsForPath -Path $Path
            if ($closedWindows -gt 0) {
                Write-Host "已关闭 $closedWindows 个打开该文件夹的资源管理器窗口，正在重试删除..." -ForegroundColor Yellow
                Write-Log "已关闭 $closedWindows 个打开该文件夹的资源管理器窗口：$Path"
                Start-Sleep -Milliseconds 600
                try {
                    Remove-Item -LiteralPath $Path -Force -ErrorAction Stop
                    Write-Host "关闭资源管理器窗口后，文件夹删除成功：$Path" -ForegroundColor Green
                    Write-Log "已删除（关闭资源管理器窗口后）：$Path"
                    return
                }
                catch {
                    Write-Host "关闭窗口后仍无法删除：$($_.Exception.Message)" -ForegroundColor Yellow
                }
            }

            $lockState = Remove-LockedResource -Path $Path
            if ($lockState -eq 'killed') {
                try {
                    Remove-Item -LiteralPath $Path -Force -ErrorAction Stop
                    Write-Host "占用进程已结束，文件夹删除成功：$Path" -ForegroundColor Green
                    Write-Log "已删除（结束占用进程后）：$Path"
                }
                catch {
                    Write-Host "占用进程已结束但仍无法当场删除，正在登记重启后彻底删除：$Path" -ForegroundColor Yellow
                    if (-not (Register-PendingDelete -Path $Path)) {
                        Write-Host '登记重启删除失败，文件夹保留。' -ForegroundColor Red
                        Write-Log "登记重启删除失败：$Path"
                    }
                }
            }
            elseif ($lockState -in @('no_lockers', 'protected')) {
                Write-Host "文件夹被占用且无法安全结束占用进程，正在登记重启后彻底删除：$Path" -ForegroundColor Yellow
                if (-not (Register-PendingDelete -Path $Path)) {
                    Write-Host '登记重启删除失败，文件夹保留。' -ForegroundColor Red
                    Write-Log "登记重启删除失败：$Path"
                }
            }
            elseif ($lockState -eq 'cancelled') {
                Write-Host '未结束进程，文件夹保留。' -ForegroundColor Yellow
                Write-Log "保留（用户未确认结束进程）：$Path"
            }
            else {
                # 无法识别占用进程时（如目录被系统句柄占用）不强行结束任何程序，改为登记重启删除，避免永远删不掉
                Write-Host "未能识别占用进程，为避免强制结束程序，正在登记重启后彻底删除：$Path" -ForegroundColor Yellow
                if (-not (Register-PendingDelete -Path $Path)) {
                    Write-Host '登记重启删除失败，文件夹保留。' -ForegroundColor Red
                    Write-Log "保留（无法识别占用进程且登记失败）：$Path"
                }
            }
            return
        }
    }

    if (Remove-TargetFile -Path $Path) {
        Write-Host "已删除文件：$Path" -ForegroundColor Green
        Write-Log "已删除：$Path"
        return
    }

    $lockState = Remove-LockedResource -Path $Path
    if ($lockState -eq 'killed') {
        if (Remove-TargetFile -Path $Path) {
            Write-Host "占用进程已结束，文件删除成功：$Path" -ForegroundColor Green
            Write-Log "已删除（结束占用进程后）：$Path"
        }
        else {
            Write-Host "占用进程已结束但仍无法当场删除，正在登记重启后彻底删除：$Path" -ForegroundColor Yellow
            if (-not (Register-PendingDelete -Path $Path)) {
                Write-Host '登记重启删除失败，目标保留。' -ForegroundColor Red
                Write-Log "登记重启删除失败：$Path"
            }
        }
    }
    elseif ($lockState -in @('no_lockers', 'protected')) {
        Write-Host "文件被占用且无法安全结束占用进程，正在登记重启后彻底删除：$Path" -ForegroundColor Yellow
        if (-not (Register-PendingDelete -Path $Path)) {
            Write-Host '登记重启删除失败，目标保留。' -ForegroundColor Red
            Write-Log "登记重启删除失败：$Path"
        }
    }
    elseif ($lockState -eq 'cancelled') {
        Write-Host '未结束进程，目标保留。' -ForegroundColor Yellow
        Write-Log "保留（用户未确认结束进程）：$Path"
    }
    else {
        # 无法识别占用进程时（如文件被系统句柄占用）不强行结束任何程序，改为登记重启删除，避免永远删不掉
        Write-Host "未能识别占用进程，为避免强制结束程序，正在登记重启后彻底删除：$Path" -ForegroundColor Yellow
        if (-not (Register-PendingDelete -Path $Path)) {
            Write-Host '登记重启删除失败，目标保留。' -ForegroundColor Red
            Write-Log "保留（无法识别占用进程且登记失败）：$Path"
        }
    }
}

function Get-DroppedPaths {
    param([Parameter(Mandatory = $true)][string]$Line)

    $found = @()
    foreach ($match in [regex]::Matches($Line, '"([^"]*)"|(\S+)')) {
        $value = if ($match.Groups[1].Success) {
            $match.Groups[1].Value
        }
        else {
            $match.Groups[2].Value
        }
        $value = $value.Trim()
        if ($value) {
            $found += $value
        }
    }
    return $found
}

function Start-AdminWorker {
    param([Parameter(Mandatory = $true)][string[]]$Paths)

    $inputFilePath = Join-Path $env:TEMP ('delete-input-' + [Guid]::NewGuid().ToString('N') + '.json')
    try {
        ConvertTo-Json -InputObject @($Paths) -Depth 3 |
            Set-Content -LiteralPath $inputFilePath -Encoding UTF8
        $powershellPath = Join-Path $PSHOME 'powershell.exe'
        $arguments = '-NoProfile -ExecutionPolicy Bypass -File "{0}" -AdminWorker -InputFile "{1}"' -f `
            $PSCommandPath, $inputFilePath
        $worker = Start-Process -FilePath $powershellPath -ArgumentList $arguments `
            -Verb RunAs -Wait -PassThru -ErrorAction Stop
        if ($worker.ExitCode -ne 0) {
            Write-Host "管理员处理窗口退出代码：$($worker.ExitCode)" -ForegroundColor Yellow
        }
    }
    catch {
        Write-Host "无法启动管理员处理窗口：$($_.Exception.Message)" -ForegroundColor Red
    }
    finally {
        Remove-Item -LiteralPath $inputFilePath -Force -ErrorAction SilentlyContinue
    }
}

if ($AdminWorker) {
    try {
        if ($PendingAction) {
            if ($PendingAction -eq 'CANCEL' -or $PendingAction -eq 'CANCELALL') {
                $removedCount = Remove-PendingEntry -Index $CancelIndex -All ($PendingAction -eq 'CANCELALL')
                if ($removedCount -lt 0) {
                    Write-Host '编号无效：队列中没有该编号的条目（可先用 LIST 查看编号）。' -ForegroundColor Red
                }
                elseif ($removedCount -eq 0) {
                    Write-Host '重启删除队列为空，没有需要取消的条目。' -ForegroundColor Yellow
                }
                else {
                    Write-Host "已取消 $removedCount 条重启删除登记，重启电脑后这些文件将保留。" -ForegroundColor Green
                    Write-Log "取消重启删除登记 $removedCount 条"
                }
            }
            else {
                throw "未知的 PendingAction：$PendingAction"
            }
        }
        else {
            if (-not $InputFile -or -not (Test-Path -LiteralPath $InputFile -PathType Leaf)) {
                throw '管理员处理模式缺少有效的路径清单。'
            }
            $paths = Get-Content -LiteralPath $InputFile -Raw -Encoding UTF8 | ConvertFrom-Json
            if ($paths -isnot [array]) {
                $paths = @($paths)
            }
            $script:KillAuthorizedForBatch = $false
            foreach ($path in $paths) {
                Remove-Target -Path ([string]$path)
            }
        }
    }
    catch {
        Write-Host "发生错误：$($_.Exception.Message)" -ForegroundColor Red
    }
    finally {
        # 处理完成不立即关窗，让用户能看到结果或错误
        Write-Host ''
        Write-Host '处理完成，按任意键关闭窗口...' -ForegroundColor Cyan
        try {
            $null = $Host.UI.RawUI.ReadKey('NoEcho,IncludeKeyDown')
        }
        catch {
            Start-Sleep -Seconds 3
        }
    }
    exit 0
}
else {
    Write-Host '此窗口先以普通权限接收拖入的路径，避免 Windows 阻止拖放到管理员窗口。'
    Write-Host '每批可一次拖入多个文件/文件夹，也可分多行拖入；按空行提交本批，输入 EXIT 退出。'
    Write-Host '提交后先显示待删清单，输入 Y 确认才会真正删除（防止误拖误删）。'
    Write-Host '每批占用进程只需确认一次 KILL；结束进程可能丢失未保存数据。'
    Write-Host 'Windows 目录和系统文件会跳过；系统盘上的普通文件允许处理。'
    Write-Host '目录会递归检查；符号链接/重解析点不会跟随；本工具自身文件禁止删除。'
    Write-Host '无法当场删除的目标会自动登记为重启后彻底删除（需重启电脑生效）。'
    Write-Host '输入 LIST 查看重启删除队列；输入 CANCEL 编号 或 CANCEL ALL 取消待重启删除。'
    Write-Host '每次操作都会记录到本目录下的「删除记录.log」。'

    while ($true) {
        $targets = @()
        Write-Host ''
        while ($true) {
            $line = Read-Host '拖入路径按回车（空行提交本批；LIST=查看待删；CANCEL 编号/ALL=取消；EXIT=退出）'
            if ($line -ieq 'EXIT') {
                break
            }
            if ($line -match '(?i)^CANCEL(?:\s+(.+))?$') {
                $cancelArg = $Matches[1]
                if ([string]::IsNullOrWhiteSpace($cancelArg)) {
                    $cancelArg = (Read-Host '输入要取消的编号（LIST 可查看编号；输入 ALL 取消全部）').Trim()
                }
                if ($cancelArg -ieq 'ALL') {
                    Invoke-PendingCancel -All
                }
                else {
                    $cancelIdx = 0
                    if ([int]::TryParse($cancelArg, [ref]$cancelIdx) -and $cancelIdx -gt 0) {
                        Invoke-PendingCancel -Index $cancelIdx
                    }
                    else {
                        Write-Host '无效编号，请输入数字编号或 ALL。' -ForegroundColor Red
                    }
                }
                continue
            }
            if ($line -ieq 'LIST') {
                Show-PendingList
                continue
            }
            if ([string]::IsNullOrWhiteSpace($line)) {
                break
            }
            $targets += @(Get-DroppedPaths -Line $line)
        }
        if ($line -ieq 'EXIT') {
            break
        }

        $uniqueTargets = @()
        $seenTargets = New-Object 'System.Collections.Generic.HashSet[string]' ([StringComparer]::OrdinalIgnoreCase)
        foreach ($target in $targets) {
            try {
                $fullTarget = [IO.Path]::GetFullPath($target)
                if ($seenTargets.Add($fullTarget)) {
                    $uniqueTargets += $fullTarget
                }
            }
            catch {
                Write-Host "跳过无效路径：$target" -ForegroundColor Red
            }
        }

        if ($uniqueTargets.Count -eq 0) {
            Write-Host '本批没有有效路径。继续拖入下一批，或输入 EXIT 退出。' -ForegroundColor Yellow
            continue
        }

        # 删除前回显清单 + 大小，输入 Y 确认后才执行
        Write-Host ''
        Write-Host "本批共 $($uniqueTargets.Count) 个路径，删除不会进入回收站：" -ForegroundColor Cyan
        foreach ($t in $uniqueTargets) {
            try {
                $item = Get-Item -LiteralPath $t -Force -ErrorAction Stop
                if ($item.PSIsContainer) {
                    $sizeText = '[文件夹]'
                }
                else {
                    $len = [double]$item.Length
                    if ($len -ge 1GB) { $sizeText = ('{0:N1} GB' -f ($len / 1GB)) }
                    elseif ($len -ge 1MB) { $sizeText = ('{0:N1} MB' -f ($len / 1MB)) }
                    elseif ($len -ge 1KB) { $sizeText = ('{0:N1} KB' -f ($len / 1KB)) }
                    else { $sizeText = ('{0} B' -f $len) }
                }
                Write-Host ("  {0}  ({1})" -f $t, $sizeText) -ForegroundColor Yellow
            }
            catch {
                Write-Host ("  {0}  (无法读取信息)" -f $t) -ForegroundColor Yellow
            }
        }
        $confirm = Read-Host '输入 Y 确认执行删除（其他任意键取消本批）'
        if ($confirm -cne 'Y') {
            Write-Host '已取消本批，未做任何修改。' -ForegroundColor Yellow
            continue
        }

        Write-Host ''
        Write-Host "已确认，正在请求管理员权限处理本批..." -ForegroundColor Cyan
        Start-AdminWorker -Paths $uniqueTargets
        Write-Host '本批处理结束。可继续拖入下一批，或输入 EXIT 退出。' -ForegroundColor Cyan
    }
}
