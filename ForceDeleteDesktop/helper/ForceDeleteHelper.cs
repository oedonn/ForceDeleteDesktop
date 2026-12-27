using System;
using System.Collections;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Linq;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Web.Script.Serialization;
using Microsoft.Win32;

namespace ForceDelete
{
    internal static class Native
    {
        public const int MOVEFILE_DELAY_UNTIL_REBOOT = 4;
        public const int ERROR_MORE_DATA = 234;
        public const int ERROR_CANCELLED = 1223;
        public const int SEE_MASK_NOCLOSEPROCESS = 0x00000040;
        public const int SEE_MASK_NOASYNC = 0x00000100;
        public const int SW_HIDE = 0;

        [StructLayout(LayoutKind.Sequential)]
        public struct RM_UNIQUE_PROCESS
        {
            public int dwProcessId;
            public System.Runtime.InteropServices.ComTypes.FILETIME ProcessStartTime;
        }

        [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
        public struct RM_PROCESS_INFO
        {
            public RM_UNIQUE_PROCESS Process;
            [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 256)]
            public string strAppName;
            [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 64)]
            public string strServiceShortName;
            public int ApplicationType;
            public uint AppStatus;
            public uint TSSessionId;
            [MarshalAs(UnmanagedType.Bool)]
            public bool bRestartable;
        }

        [DllImport("rstrtmgr.dll", CharSet = CharSet.Unicode)]
        public static extern int RmStartSession(out uint pSessionHandle, int dwSessionFlags, StringBuilder strSessionKey);

        [DllImport("rstrtmgr.dll", CharSet = CharSet.Unicode)]
        public static extern int RmRegisterResources(uint pSessionHandle, uint nFiles, string[] rgsFilenames,
            uint nApplications, [In] RM_UNIQUE_PROCESS[] rgApplications, uint nServices, string[] rgsServiceNames);

        [DllImport("rstrtmgr.dll")]
        public static extern int RmGetList(uint dwSessionHandle, out uint pnProcInfoNeeded, ref uint pnProcInfo,
            [In, Out] RM_PROCESS_INFO[] rgAffectedApps, ref uint lpdwRebootReasons);

        [DllImport("rstrtmgr.dll")]
        public static extern int RmEndSession(uint pSessionHandle);

        [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
        public static extern bool MoveFileEx(string lpExistingFileName, IntPtr lpNewFileName, int dwFlags);

        [StructLayout(LayoutKind.Sequential)]
        public struct WIN32_FILE_ATTRIBUTE_DATA
        {
            public uint dwFileAttributes;
            public System.Runtime.InteropServices.ComTypes.FILETIME ftCreationTime;
            public System.Runtime.InteropServices.ComTypes.FILETIME ftLastAccessTime;
            public System.Runtime.InteropServices.ComTypes.FILETIME ftLastWriteTime;
            public uint nFileSizeHigh;
            public uint nFileSizeLow;
        }

        [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
        public struct WIN32_FIND_DATA
        {
            public uint dwFileAttributes;
            public System.Runtime.InteropServices.ComTypes.FILETIME ftCreationTime;
            public System.Runtime.InteropServices.ComTypes.FILETIME ftLastAccessTime;
            public System.Runtime.InteropServices.ComTypes.FILETIME ftLastWriteTime;
            public uint nFileSizeHigh;
            public uint nFileSizeLow;
            public uint dwReserved0;
            public uint dwReserved1;
            [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 260)]
            public string cFileName;
            [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 14)]
            public string cAlternateFileName;
        }

        [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
        public static extern bool GetFileAttributesEx(string lpFileName, int fInfoLevelId, out WIN32_FILE_ATTRIBUTE_DATA lpFileInformation);

        [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
        public static extern bool DeleteFile(string lpFileName);

        [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
        public static extern bool RemoveDirectory(string lpPathName);

        [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
        public static extern bool SetFileAttributes(string lpFileName, uint dwFileAttributes);

        [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
        public static extern IntPtr FindFirstFile(string lpFileName, out WIN32_FIND_DATA lpFindFileData);

        [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
        public static extern bool FindNextFile(IntPtr hFindFile, out WIN32_FIND_DATA lpFindFileData);

        [DllImport("kernel32.dll", SetLastError = true)]
        public static extern bool FindClose(IntPtr hFindFile);

        [DllImport("kernel32.dll", SetLastError = true)]
        public static extern IntPtr OpenProcess(uint dwDesiredAccess, bool bInheritHandle, int dwProcessId);

        [DllImport("kernel32.dll", SetLastError = true)]
        public static extern bool DuplicateHandle(IntPtr hSourceProcessHandle, IntPtr hSourceHandle, IntPtr hTargetProcessHandle, out IntPtr lpTargetHandle, uint dwDesiredAccess, bool bInheritHandle, uint dwOptions);

        [DllImport("kernel32.dll")]
        public static extern IntPtr GetCurrentProcess();

        [DllImport("kernel32.dll")]
        public static extern uint GetFileType(IntPtr hFile);

        [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
        public static extern uint GetFinalPathNameByHandle(IntPtr hFile, StringBuilder lpszFilePath, uint cchFilePath, uint dwFlags);

        [DllImport("ntdll.dll")]
        public static extern int NtQuerySystemInformation(int SystemInformationClass, IntPtr SystemInformation, int SystemInformationLength, out int ReturnLength);

        [StructLayout(LayoutKind.Sequential)]
        public struct SYSTEM_HANDLE_TABLE_ENTRY_INFO_EX
        {
            public IntPtr Object;
            public IntPtr UniqueProcessId;
            public IntPtr HandleValue;
            public uint GrantedAccess;
            public ushort CreatorBackTraceIndex;
            public ushort ObjectTypeIndex;
            public uint HandleAttributes;
            public uint Reserved;
        }

        [StructLayout(LayoutKind.Sequential)]
        public struct SERVICE_STATUS
        {
            public uint dwServiceType;
            public uint dwCurrentState;
            public uint dwControlsAccepted;
            public uint dwWin32ExitCode;
            public uint dwServiceSpecificExitCode;
            public uint dwCheckPoint;
            public uint dwWaitHint;
        }

        [DllImport("advapi32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
        public static extern IntPtr OpenSCManager(string lpMachineName, string lpDatabaseName, uint dwDesiredAccess);

        [DllImport("advapi32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
        public static extern IntPtr OpenService(IntPtr hSCManager, string lpServiceName, uint dwDesiredAccess);

        [DllImport("advapi32.dll", SetLastError = true)]
        public static extern bool ControlService(IntPtr hService, uint dwControl, ref SERVICE_STATUS lpServiceStatus);

        [DllImport("advapi32.dll", SetLastError = true)]
        public static extern bool QueryServiceStatus(IntPtr hService, ref SERVICE_STATUS lpServiceStatus);

        [DllImport("advapi32.dll", SetLastError = true)]
        public static extern bool CloseServiceHandle(IntPtr hSCObject);

        [DllImport("kernel32.dll")]
        public static extern uint WaitForSingleObject(IntPtr hHandle, uint dwMilliseconds);

        [DllImport("kernel32.dll")]
        public static extern bool GetExitCodeProcess(IntPtr hProcess, out uint lpExitCode);

        [DllImport("kernel32.dll")]
        public static extern bool CloseHandle(IntPtr hObject);

        [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
        public struct SHELLEXECUTEINFO
        {
            public int cbSize;
            public int fMask;
            public IntPtr hwnd;
            public string lpVerb;
            public string lpFile;
            public string lpParameters;
            public string lpDirectory;
            public int nShow;
            public IntPtr hInstApp;
            public IntPtr lpIDList;
            public string lpClass;
            public IntPtr hkeyClass;
            public int dwHotKey;
            public IntPtr hIconOrMonitor;
            public IntPtr hProcess;
        }

        [DllImport("shell32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
        public static extern bool ShellExecuteEx(ref SHELLEXECUTEINFO lpExecInfo);
    }

    internal static class Program
    {
        private const string RegPath = @"SYSTEM\CurrentControlSet\Control\Session Manager";
        private const string RegName = "PendingFileRenameOperations";

        private static readonly HashSet<string> CriticalProcessNames = new HashSet<string>(StringComparer.OrdinalIgnoreCase)
        {
            "System", "Idle", "Registry", "smss", "csrss", "wininit", "services",
            "lsass", "winlogon", "dwm", "ForceDelete", "ForceDeleteHelper", "electron"
        };

        private static readonly HashSet<string> CriticalServiceNames = new HashSet<string>(StringComparer.OrdinalIgnoreCase)
        {
            "RpcSs", "RpcEptMapper", "DcomLaunch", "Power", "PlugPlay", "gpsvc", "SamSs",
            "EventLog", "Schedule", "Winmgmt", "BrokerInfrastructure", "SystemEventsBroker",
            "CoreMessagingRegistrar", "StateRepository", "ProfSvc", "UserManager", "lsm",
            "WinDefend", "SecurityHealthService", "WdNisSvc", "Sense", "TrustedInstaller",
            "KeyIso", "Netlogon", "LsaSrv", "BFE", "MpsSvc", "Dhcp", "nsi", "NlaSvc"
        };

        private static readonly string[] SystemRootFiles =
        {
            "bootmgr", "bootnxt", "boot.ini", "bootsect.bak",
            "pagefile.sys", "hiberfil.sys", "swapfile.sys"
        };

        private static readonly JavaScriptSerializer Json = new JavaScriptSerializer { MaxJsonLength = int.MaxValue };

        [STAThread]
        private static int Main(string[] args)
        {
            try
            {
                Console.OutputEncoding = new UTF8Encoding(false);
            }
            catch
            {
            }

            if (args.Length == 0)
            {
                WriteJson(Error("missing_command", "缺少命令参数"));
                return 2;
            }

            string command = args[0].ToLowerInvariant();
            try
            {
                switch (command)
                {
                    case "is-admin":
                        WriteJson(Ok(new Dictionary<string, object> { { "admin", IsAdmin() } }));
                        return 0;
                    case "stat":
                        WriteJson(StatPath(args.Length > 1 ? args[1] : ""));
                        return 0;
                    case "lockers":
                        WriteJson(Ok(new Dictionary<string, object> { { "lockers", GetLockers(args.Length > 1 ? args[1] : "") } }));
                        return 0;
                    case "close-explorer":
                        WriteJson(Ok(new Dictionary<string, object> { { "closed", CloseExplorerWindows(args.Length > 1 ? args[1] : "") } }));
                        return 0;
                    case "pending-list":
                        WriteJson(Ok(new Dictionary<string, object> { { "entries", PendingList() } }));
                        return 0;
                    case "pending-cancel":
                        WriteJson(PendingCancel(args.Length > 1 ? args[1] : ""));
                        return 0;
                    case "register-pending":
                        WriteJson(RegisterPending(args.Length > 1 ? args[1] : "", args.Length > 2 && args[2] == "1"));
                        return 0;
                    case "kill":
                        WriteJson(KillProcess(args.Length > 1 ? args[1] : "", args.Length > 2 ? args[2] : ""));
                        return 0;
                    case "delete":
                        WriteJson(DeletePath(args.Length > 1 ? args[1] : "", args.Length > 2 && args[2] == "1"));
                        return 0;
                    case "unlock":
                        WriteJson(UnlockPath(args.Length > 1 ? args[1] : ""));
                        return 0;
                    case "stop-service":
                        WriteJson(StopService(args.Length > 1 ? args[1] : ""));
                        return 0;
                    case "elevate":
                        WriteJson(Elevate(args.Length > 1 ? args[1] : "", args.Length > 2 ? args[2] : ""));
                        return 0;
                    case "start-server":
                        WriteJson(StartServer(args.Length > 1 ? args[1] : "", args.Length > 2 ? args[2] : "", args.Length > 3 ? args[3] : ""));
                        return 0;
                    case "elevate-server":
                        return ElevateServer(args.Length > 1 ? args[1] : "", args.Length > 2 ? args[2] : "", args.Length > 3 ? args[3] : "");
                    case "worker":
                        return Worker(args.Length > 1 ? args[1] : "", args.Length > 2 ? args[2] : "");
                    case "selftest":
                        WriteJson(SelfTest());
                        return 0;
                    default:
                        WriteJson(Error("unknown_command", "未知命令：" + command));
                        return 2;
                }
            }
            catch (Exception ex)
            {
                WriteJson(Error("exception", ex.Message));
                return 1;
            }
        }

        // ---------- JSON helpers ----------

        private static Dictionary<string, object> Ok(Dictionary<string, object> data)
        {
            var result = new Dictionary<string, object> { { "ok", true } };
            if (data != null)
            {
                foreach (var kv in data) result[kv.Key] = kv.Value;
            }
            return result;
        }

        private static Dictionary<string, object> Error(string code, string message)
        {
            return new Dictionary<string, object>
            {
                { "ok", false },
                { "error", code },
                { "message", message ?? "" }
            };
        }

        private static void WriteJson(object value)
        {
            Console.Out.Write(Json.Serialize(value));
            Console.Out.Flush();
        }

        // ---------- Privilege / paths ----------

        private static bool IsAdmin()
        {
            try
            {
                var identity = System.Security.Principal.WindowsIdentity.GetCurrent();
                var principal = new System.Security.Principal.WindowsPrincipal(identity);
                return principal.IsInRole(System.Security.Principal.WindowsBuiltInRole.Administrator);
            }
            catch
            {
                return false;
            }
        }

        private static string NormalizePath(string path)
        {
            if (string.IsNullOrWhiteSpace(path)) return "";
            string p = path.Trim().Trim('"');
            if (p.StartsWith(@"\\?\", StringComparison.Ordinal))
            {
                p = p.Substring(4);
                if (p.StartsWith(@"UNC\", StringComparison.OrdinalIgnoreCase))
                {
                    p = @"\\" + p.Substring(4);
                }
                return p;
            }
            try
            {
                p = Path.GetFullPath(p);
            }
            catch
            {
            }
            return p;
        }

        private const uint FILE_ATTRIBUTE_READONLY = 0x1;
        private const uint FILE_ATTRIBUTE_HIDDEN = 0x2;
        private const uint FILE_ATTRIBUTE_SYSTEM = 0x4;
        private const uint FILE_ATTRIBUTE_DIRECTORY = 0x10;
        private const uint FILE_ATTRIBUTE_ARCHIVE = 0x20;
        private const uint FILE_ATTRIBUTE_REPARSE_POINT = 0x400;

        private static bool TryGetAttributes(string fullPath, out uint attrs, out long size)
        {
            Native.WIN32_FILE_ATTRIBUTE_DATA data;
            if (!Native.GetFileAttributesEx(ToLongPath(fullPath), 0, out data))
            {
                attrs = 0;
                size = 0;
                return false;
            }
            attrs = data.dwFileAttributes;
            size = ((long)data.nFileSizeHigh << 32) | data.nFileSizeLow;
            return true;
        }

        private static string ToLongPath(string fullPath)
        {
            if (fullPath.StartsWith(@"\\?\", StringComparison.Ordinal)) return fullPath;
            if (fullPath.StartsWith(@"\\", StringComparison.Ordinal)) return @"\\?\UNC\" + fullPath.Substring(2);
            return @"\\?\" + fullPath;
        }

        // 返回 null 表示普通路径；"always" 表示绝对禁止（即使开启允许删除系统文件）；"system" 表示系统目录内文件（开启开关后允许）
        private static string ClassifyProtectedPath(string path)
        {
            string fullPath = NormalizePath(path);
            if (string.IsNullOrEmpty(fullPath)) return "always";

            string volumeRoot = Path.GetPathRoot(fullPath) ?? "";
            if (string.Equals(fullPath.TrimEnd('\\'), volumeRoot.TrimEnd('\\'), StringComparison.OrdinalIgnoreCase))
            {
                return "always";
            }

            string windowsRoot = NormalizePath(Environment.GetEnvironmentVariable("windir") ?? @"C:\Windows").TrimEnd('\\');
            if (string.Equals(fullPath.TrimEnd('\\'), windowsRoot, StringComparison.OrdinalIgnoreCase))
            {
                return "always";
            }
            if (fullPath.StartsWith(windowsRoot + "\\", StringComparison.OrdinalIgnoreCase))
            {
                return "system";
            }

            string systemRoot = Path.GetPathRoot(NormalizePath(Environment.GetEnvironmentVariable("SystemDrive") ?? "C:" + "\\")) ?? "";
            string rootPath = Path.GetPathRoot(fullPath) ?? "";
            if (string.Equals(rootPath, systemRoot, StringComparison.OrdinalIgnoreCase))
            {
                string relative = fullPath.Substring(rootPath.Length);
                string rootName = relative.Split(new[] { '\\', '/' }, 2)[0];
                if (rootName.Equals("$Recycle.Bin", StringComparison.OrdinalIgnoreCase) ||
                    rootName.Equals("System Volume Information", StringComparison.OrdinalIgnoreCase) ||
                    rootName.Equals("Recovery", StringComparison.OrdinalIgnoreCase))
                {
                    return "always";
                }
                string fileName = Path.GetFileName(fullPath).ToLowerInvariant();
                if (SystemRootFiles.Contains(fileName)) return "always";
            }
            return null;
        }

        private static bool IsProtectedSystemPath(string path, bool allowSystem)
        {
            string kind = ClassifyProtectedPath(path);
            if (kind == "always") return true;
            if (kind == "system" && !allowSystem) return true;
            return false;
        }

        // ---------- File attributes ----------

        private static Dictionary<string, object> StatPath(string rawPath)
        {
            string fullPath = NormalizePath(rawPath);
            if (string.IsNullOrEmpty(fullPath)) return Error("invalid_path", "无效路径");
            uint attrs;
            long size;
            if (!TryGetAttributes(fullPath, out attrs, out size))
            {
                int err = Marshal.GetLastWin32Error();
                if (err == 2 || err == 3) return Error("not_found", "目标不存在");
                if (err == 5) return Error("access_denied", "访问被拒绝");
                return Error("stat_failed", "无法读取目标属性（Win32 错误码 " + err + "）");
            }
            bool isDir = (attrs & FILE_ATTRIBUTE_DIRECTORY) != 0;
            return Ok(new Dictionary<string, object>
            {
                { "path", fullPath },
                { "exists", true },
                { "isDir", isDir },
                { "size", isDir ? 0 : size },
                { "attributes", new Dictionary<string, object>
                    {
                        { "readonly", (attrs & FILE_ATTRIBUTE_READONLY) != 0 },
                        { "hidden", (attrs & FILE_ATTRIBUTE_HIDDEN) != 0 },
                        { "system", (attrs & FILE_ATTRIBUTE_SYSTEM) != 0 },
                        { "reparse", (attrs & FILE_ATTRIBUTE_REPARSE_POINT) != 0 },
                        { "archive", (attrs & FILE_ATTRIBUTE_ARCHIVE) != 0 }
                    }
                }
            });
        }

        // ---------- Restart Manager ----------

        private static List<string> CollectFilesForLockQuery(string path)
        {
            var files = new List<string>();
            uint attrs;
            long size;
            if (!TryGetAttributes(path, out attrs, out size)) return files;
            if ((attrs & FILE_ATTRIBUTE_DIRECTORY) == 0)
            {
                files.Add(path);
                return files;
            }

            var stack = new Stack<string>();
            stack.Push(ToLongPath(path));
            while (stack.Count > 0 && files.Count < 200)
            {
                string dir = stack.Pop().TrimEnd('\\');
                string pattern = dir + "\\*";
                Native.WIN32_FIND_DATA data;
                IntPtr handle = Native.FindFirstFile(pattern, out data);
                if (handle == new IntPtr(-1)) continue;
                try
                {
                    do
                    {
                        if (files.Count >= 200) break;
                        string name = data.cFileName;
                        if (name == "." || name == "..") continue;
                        if ((data.dwFileAttributes & FILE_ATTRIBUTE_REPARSE_POINT) != 0) continue;
                        string child = dir + "\\" + name;
                        if ((data.dwFileAttributes & FILE_ATTRIBUTE_DIRECTORY) != 0)
                        {
                            stack.Push(child);
                        }
                        else
                        {
                            files.Add(NormalizePath(child));
                        }
                    } while (Native.FindNextFile(handle, out data));
                }
                finally
                {
                    Native.FindClose(handle);
                }
            }
            return files;
        }

        private static List<Dictionary<string, object>> GetLockers(string rawPath)
        {
            var result = new List<Dictionary<string, object>>();
            string path = NormalizePath(rawPath);
            if (string.IsNullOrEmpty(path)) return result;

            List<string> files = CollectFilesForLockQuery(path);
            if (files.Count == 0) return result;

            var sessionKey = new StringBuilder(33);
            uint session;
            int rc = Native.RmStartSession(out session, 0, sessionKey);
            if (rc != 0)
            {
                throw new InvalidOperationException("无法启动 Windows 文件占用查询（错误码 " + rc + "）");
            }

            try
            {
                rc = Native.RmRegisterResources(session, (uint)files.Count, files.ToArray(), 0, null, 0, null);
                if (rc != 0)
                {
                    throw new InvalidOperationException("无法查询目标文件的占用进程（错误码 " + rc + "）");
                }

                uint needed = 0;
                uint count = 0;
                uint reasons = 0;
                rc = Native.RmGetList(session, out needed, ref count, null, ref reasons);
                if (rc == 0 && needed == 0) return result;
                if (rc != Native.ERROR_MORE_DATA && rc != 0)
                {
                    throw new InvalidOperationException("无法取得占用进程列表（错误码 " + rc + "）");
                }

                Native.RM_PROCESS_INFO[] processes = null;
                for (int attempt = 0; attempt < 4; attempt++)
                {
                    count = needed;
                    processes = new Native.RM_PROCESS_INFO[count];
                    rc = Native.RmGetList(session, out needed, ref count, processes, ref reasons);
                    if (rc == 0) break;
                    if (rc != Native.ERROR_MORE_DATA) break;
                }
                if (rc != 0)
                {
                    throw new InvalidOperationException("无法读取占用进程列表（错误码 " + rc + "）");
                }

                var seen = new HashSet<string>();
                int take = (int)Math.Min(count, (uint)processes.Length);
                for (int i = 0; i < take; i++)
                {
                    Native.RM_PROCESS_INFO info = processes[i];
                    long startTime = ((long)(uint)info.Process.ProcessStartTime.dwHighDateTime << 32) |
                                     (uint)info.Process.ProcessStartTime.dwLowDateTime;
                    string key = info.Process.dwProcessId + ":" + startTime;
                    if (!seen.Add(key)) continue;
                    result.Add(DescribeLocker(info, startTime));
                }
            }
            finally
            {
                Native.RmEndSession(session);
            }
            return result;
        }

        private static Dictionary<string, object> DescribeLocker(Native.RM_PROCESS_INFO info, long startTime)
        {
            int pid = info.Process.dwProcessId;
            string name = info.strAppName;
            string processPath = "";
            string service = info.strServiceShortName ?? "";
            string appType = AppTypeName(info.ApplicationType);
            bool isProtected = false;
            bool canKill = false;
            bool canUnlock = false;
            bool canStopService = false;
            string special = "";
            string reason = "";

            Process process = null;
            bool alive = true;
            try
            {
                process = Process.GetProcessById(pid);
                if (string.IsNullOrWhiteSpace(name)) name = process.ProcessName;
                try { processPath = process.MainModule.FileName ?? ""; } catch { }
            }
            catch
            {
                alive = false;
            }

            if (string.IsNullOrWhiteSpace(name)) name = "未知进程";

            if (!alive)
            {
                isProtected = true;
                reason = "进程已退出或无法访问";
            }
            else if (pid == Process.GetCurrentProcess().Id)
            {
                isProtected = true;
                reason = "本工具进程";
            }
            else if (!IdentityMatches(process, startTime))
            {
                isProtected = true;
                reason = "进程已退出或 PID 已被复用";
            }
            else
            {
                string baseName = Path.GetFileNameWithoutExtension(name);
                bool isCritical = CriticalProcessNames.Contains(name) || CriticalProcessNames.Contains(baseName);
                bool isExplorer = string.Equals(baseName, "explorer", StringComparison.OrdinalIgnoreCase) || info.ApplicationType == 4;
                bool isService = info.ApplicationType == 3 || !string.IsNullOrWhiteSpace(service);
                bool serviceStoppable = isService && !string.IsNullOrWhiteSpace(service) && !CriticalServiceNames.Contains(service);

                if (isCritical)
                {
                    isProtected = true;
                    reason = "系统关键进程";
                    if (serviceStoppable)
                    {
                        canStopService = true;
                        special = "service";
                        reason = "系统服务：" + service;
                    }
                }
                else if (isExplorer)
                {
                    isProtected = false;
                    canKill = true;
                    canUnlock = true;
                    special = "explorer";
                    reason = "资源管理器（结束后会自动重启）";
                }
                else if (isService && !string.IsNullOrWhiteSpace(service))
                {
                    if (serviceStoppable)
                    {
                        isProtected = true;
                        canStopService = true;
                        canUnlock = true;
                        special = "service";
                        reason = "系统服务：" + service;
                    }
                    else
                    {
                        isProtected = true;
                        reason = "系统关键服务：" + service;
                    }
                }
                else
                {
                    canKill = true;
                    canUnlock = true;
                }
            }

            var item = new Dictionary<string, object>
            {
                { "pid", pid },
                { "name", name },
                { "path", processPath },
                { "startTime", startTime },
                { "appType", appType },
                { "service", service },
                { "protected", isProtected },
                { "canKill", canKill },
                { "canUnlock", canUnlock },
                { "canStopService", canStopService },
                { "special", special },
                { "reason", reason }
            };
            return item;
        }

        private static string AppTypeName(int type)
        {
            switch (type)
            {
                case 1: return "MainWindow";
                case 2: return "OtherWindow";
                case 3: return "Service";
                case 4: return "Explorer";
                case 5: return "Console";
                case 1000: return "Critical";
                default: return "Unknown";
            }
        }

        private static bool IdentityMatches(Process process, long expectedStartFileTime)
        {
            if (process == null) return false;
            try
            {
                DateTime expected = DateTime.FromFileTimeUtc(expectedStartFileTime);
                DateTime actual = process.StartTime.ToUniversalTime();
                return Math.Abs((actual - expected).TotalSeconds) <= 1.0;
            }
            catch
            {
                return false;
            }
        }

        // ---------- Explorer windows ----------

        private static int CloseExplorerWindows(string rawPath)
        {
            int closed = 0;
            string path = NormalizePath(rawPath);
            if (string.IsNullOrEmpty(path)) return 0;
            string target = path.TrimEnd('\\');

            try
            {
                Type shellType = Type.GetTypeFromProgID("Shell.Application");
                if (shellType == null) return 0;
                dynamic shell = Activator.CreateInstance(shellType);
                try
                {
                    dynamic windows = shell.Windows();
                    int count = 0;
                    try { count = (int)windows.Count; } catch { count = 0; }
                    for (int i = count - 1; i >= 0; i--)
                    {
                        try
                        {
                            dynamic win = windows.Item(i);
                            string winPath = null;
                            try { winPath = (string)win.Document.Folder.Self.Path; } catch { }
                            if (string.IsNullOrWhiteSpace(winPath))
                            {
                                try
                                {
                                    string url = (string)win.LocationURL;
                                    if (!string.IsNullOrEmpty(url) && url.StartsWith("file:", StringComparison.OrdinalIgnoreCase))
                                    {
                                        winPath = Uri.UnescapeDataString(new Uri(url).LocalPath);
                                    }
                                }
                                catch
                                {
                                }
                            }
                            if (string.IsNullOrWhiteSpace(winPath)) continue;
                            winPath = winPath.TrimEnd('\\');
                            if (string.Equals(winPath, target, StringComparison.OrdinalIgnoreCase) ||
                                winPath.StartsWith(target + "\\", StringComparison.OrdinalIgnoreCase))
                            {
                                win.Quit();
                                closed++;
                            }
                        }
                        catch
                        {
                        }
                    }
                }
                finally
                {
                    try { Marshal.FinalReleaseComObject(shell); } catch { }
                }
            }
            catch
            {
            }
            return closed;
        }

        // ---------- Pending file rename operations ----------

        private static string[] ReadPendingRaw()
        {
            try
            {
                using (RegistryKey key = Registry.LocalMachine.OpenSubKey(RegPath, false))
                {
                    if (key == null) return new string[0];
                    object value = key.GetValue(RegName, null, RegistryValueOptions.None);
                    if (value == null) return new string[0];
                    string[] arr = value as string[];
                    if (arr != null) return arr;
                    string single = value as string;
                    if (single != null) return new[] { single };
                    return new string[0];
                }
            }
            catch
            {
                return new string[0];
            }
        }

        private static List<KeyValuePair<string, string>> ParsePairs(string[] raw)
        {
            var pairs = new List<KeyValuePair<string, string>>();
            for (int i = 0; i + 1 < raw.Length; i += 2)
            {
                string src = raw[i] ?? "";
                string dst = raw[i + 1] ?? "";
                if (!string.IsNullOrWhiteSpace(src))
                {
                    pairs.Add(new KeyValuePair<string, string>(src, dst));
                }
            }
            return pairs;
        }

        private static bool IsDeletePair(KeyValuePair<string, string> pair)
        {
            return !string.IsNullOrWhiteSpace(pair.Key) && string.IsNullOrEmpty(pair.Value);
        }

        private static string DisplayPendingPath(string source)
        {
            if (source.StartsWith(@"\??\", StringComparison.Ordinal)) return source.Substring(4);
            return source;
        }

        private static List<Dictionary<string, object>> PendingList()
        {
            var entries = new List<Dictionary<string, object>>();
            var pairs = ParsePairs(ReadPendingRaw());
            int index = 0;
            foreach (var pair in pairs)
            {
                if (!IsDeletePair(pair)) continue;
                index++;
                entries.Add(new Dictionary<string, object>
                {
                    { "index", index },
                    { "display", DisplayPendingPath(pair.Key) },
                    { "source", pair.Key }
                });
            }
            return entries;
        }

        private static Dictionary<string, object> PendingCancel(string indexArg)
        {
            if (!IsAdmin())
            {
                return Error("need_admin", "取消重启删除登记需要管理员权限");
            }

            string[] raw = ReadPendingRaw();
            var pairs = ParsePairs(raw);
            var deletePositions = new List<int>();
            for (int i = 0; i < pairs.Count; i++)
            {
                if (IsDeletePair(pairs[i])) deletePositions.Add(i);
            }
            if (deletePositions.Count == 0)
            {
                return Ok(new Dictionary<string, object> { { "removed", 0 } });
            }

            bool all = string.Equals(indexArg, "all", StringComparison.OrdinalIgnoreCase);
            var remove = new HashSet<int>();
            if (all)
            {
                foreach (int pos in deletePositions) remove.Add(pos);
            }
            else
            {
                int idx;
                if (!int.TryParse(indexArg, out idx) || idx < 1 || idx > deletePositions.Count)
                {
                    return Error("invalid_index", "编号无效：队列中没有该编号的条目");
                }
                remove.Add(deletePositions[idx - 1]);
            }

            var remaining = new List<string>();
            for (int i = 0; i < pairs.Count; i++)
            {
                if (remove.Contains(i)) continue;
                remaining.Add(pairs[i].Key);
                remaining.Add(pairs[i].Value);
            }

            try
            {
                using (RegistryKey key = Registry.LocalMachine.OpenSubKey(RegPath, true))
                {
                    if (key == null) return Error("registry", "无法打开系统注册表项");
                    if (remaining.Count > 0)
                    {
                        key.SetValue(RegName, remaining.ToArray(), RegistryValueKind.MultiString);
                    }
                    else
                    {
                        key.DeleteValue(RegName, false);
                    }
                }
            }
            catch (UnauthorizedAccessException)
            {
                return Error("need_admin", "取消重启删除登记需要管理员权限");
            }
            catch (Exception ex)
            {
                return Error("registry", ex.Message);
            }
            return Ok(new Dictionary<string, object> { { "removed", remove.Count } });
        }

        private static Dictionary<string, object> RegisterPending(string rawPath, bool allowSystem)
        {
            if (!IsAdmin())
            {
                return Error("need_admin", "登记重启删除需要管理员权限");
            }

            string fullPath = NormalizePath(rawPath);
            if (string.IsNullOrEmpty(fullPath))
            {
                return Error("invalid_path", "无效路径");
            }
            string kind = ClassifyProtectedPath(fullPath);
            if (kind == "always")
            {
                return Error("protected", "拒绝登记：受保护的系统位置");
            }
            if (kind == "system" && !allowSystem)
            {
                return Error("protected", "拒绝登记：系统文件（未开启允许删除系统文件）");
            }

            uint attrs;
            long size;
            if (!TryGetAttributes(fullPath, out attrs, out size))
            {
                return Error("not_found", "目标不存在或不可访问");
            }
            if ((attrs & FILE_ATTRIBUTE_SYSTEM) != 0 && !allowSystem)
            {
                return Error("protected", "拒绝登记：目标带 Windows 系统文件属性");
            }
            if ((attrs & FILE_ATTRIBUTE_REPARSE_POINT) != 0)
            {
                return Error("protected", "拒绝登记：符号链接/重解析点不会跟随");
            }

            bool ok = Native.MoveFileEx(fullPath, IntPtr.Zero, Native.MOVEFILE_DELAY_UNTIL_REBOOT);
            if (!ok)
            {
                ok = Native.MoveFileEx(ToLongPath(fullPath), IntPtr.Zero, Native.MOVEFILE_DELAY_UNTIL_REBOOT);
            }
            if (!ok)
            {
                int err = Marshal.GetLastWin32Error();
                return Error("win32_" + err, "登记重启删除失败（Win32 错误码 " + err + "）");
            }

            bool verified = false;
            try
            {
                string needle = @"\??\" + fullPath.TrimEnd('\\');
                foreach (string entry in ReadPendingRaw())
                {
                    if (!string.IsNullOrEmpty(entry) &&
                        string.Equals(entry.TrimEnd('\\'), needle, StringComparison.OrdinalIgnoreCase))
                    {
                        verified = true;
                        break;
                    }
                }
            }
            catch
            {
            }

            return Ok(new Dictionary<string, object>
            {
                { "verified", verified },
                { "path", fullPath }
            });
        }

        // ---------- Kill / delete ----------

        private static Dictionary<string, object> KillProcess(string pidArg, string startTimeArg)
        {
            int pid;
            if (!int.TryParse(pidArg, out pid) || pid <= 0)
            {
                return Error("invalid_pid", "无效的进程 ID");
            }
            long expectedStart;
            if (!long.TryParse(startTimeArg, out expectedStart))
            {
                return Error("invalid_start", "缺少进程启动时间");
            }

            Process process;
            try
            {
                process = Process.GetProcessById(pid);
            }
            catch (ArgumentException)
            {
                return Error("not_found", "进程已退出");
            }

            string name = "";
            string processPath = "";
            try
            {
                name = process.ProcessName;
                try { processPath = process.MainModule.FileName ?? ""; } catch { }
            }
            catch
            {
            }

            if (pid == Process.GetCurrentProcess().Id || CriticalProcessNames.Contains(name))
            {
                return Error("protected", "受保护的系统关键进程，已跳过");
            }
            if (!IdentityMatches(process, expectedStart))
            {
                return Error("changed", "进程已退出或 PID 已被复用，已跳过");
            }

            try
            {
                process.Kill();
                process.WaitForExit(3000);
                return Ok(new Dictionary<string, object> { { "pid", pid }, { "name", name } });
            }
            catch (System.ComponentModel.Win32Exception ex)
            {
                if (ex.NativeErrorCode == 5)
                {
                    return Error("access_denied", "权限不足，需要管理员权限才能结束该进程");
                }
                return Error("win32_" + ex.NativeErrorCode, ex.Message);
            }
            catch (UnauthorizedAccessException)
            {
                return Error("access_denied", "权限不足，需要管理员权限才能结束该进程");
            }
            catch (Exception ex)
            {
                return Error("kill_failed", ex.Message);
            }
        }

        private static Dictionary<string, object> DeletePath(string rawPath, bool allowSystem)
        {
            string fullPath = NormalizePath(rawPath);
            if (string.IsNullOrEmpty(fullPath))
            {
                return Error("invalid_path", "无效路径");
            }
            string kind = ClassifyProtectedPath(fullPath);
            if (kind == "always")
            {
                return Error("protected", "拒绝操作：受保护的系统位置");
            }
            if (kind == "system" && !allowSystem)
            {
                return Error("protected", "拒绝操作：系统文件（未开启允许删除系统文件）");
            }
            uint attrs;
            long size;
            if (!TryGetAttributes(fullPath, out attrs, out size))
            {
                int err = Marshal.GetLastWin32Error();
                if (err == 2 || err == 3) return Error("not_found", "目标不存在");
                if (err == 5) return Error("access_denied", "访问被拒绝");
                return Error("stat_failed", "无法读取目标属性（Win32 错误码 " + err + "）");
            }
            if ((attrs & FILE_ATTRIBUTE_SYSTEM) != 0 && !allowSystem)
            {
                return Error("protected", "拒绝操作：目标带 Windows 系统文件属性");
            }
            if ((attrs & FILE_ATTRIBUTE_REPARSE_POINT) != 0)
            {
                return Error("protected", "拒绝处理符号链接或重解析点");
            }

            string longPath = ToLongPath(fullPath);
            bool ok;
            if ((attrs & FILE_ATTRIBUTE_DIRECTORY) != 0)
            {
                ok = Native.RemoveDirectory(longPath);
            }
            else
            {
                if ((attrs & FILE_ATTRIBUTE_READONLY) != 0)
                {
                    Native.SetFileAttributes(longPath, attrs & ~FILE_ATTRIBUTE_READONLY);
                }
                ok = Native.DeleteFile(longPath);
            }
            if (ok)
            {
                return Ok(new Dictionary<string, object> { { "path", fullPath } });
            }
            int winErr = Marshal.GetLastWin32Error();
            if (winErr == 5) return Error("access_denied", "访问被拒绝");
            if (winErr == 32 || winErr == 33) return Error("in_use", "文件正被另一进程使用");
            if (winErr == 145) return Error("not_empty", "目录不是空的");
            return Error("win32_" + winErr, "删除失败（Win32 错误码 " + winErr + "）");
        }

        // ---------- Handle unlock / service stop ----------

        private static Dictionary<string, object> UnlockPath(string rawPath)
        {
            string fullPath = NormalizePath(rawPath);
            if (string.IsNullOrEmpty(fullPath)) return Error("invalid_path", "无效路径");
            string target = fullPath.TrimEnd('\\').ToLowerInvariant();
            uint attrs;
            long size;
            bool isDir = false;
            if (TryGetAttributes(fullPath, out attrs, out size))
            {
                isDir = (attrs & FILE_ATTRIBUTE_DIRECTORY) != 0;
            }

            int bufferSize = 16 * 1024 * 1024;
            IntPtr buffer = IntPtr.Zero;
            int returnLength = 0;
            int status = 0;
            for (int attempt = 0; attempt < 6; attempt++)
            {
                buffer = Marshal.AllocHGlobal(bufferSize);
                status = Native.NtQuerySystemInformation(64, buffer, bufferSize, out returnLength);
                if (status == 0) break;
                Marshal.FreeHGlobal(buffer);
                buffer = IntPtr.Zero;
                if (status == unchecked((int)0xC0000004) || returnLength > bufferSize)
                {
                    bufferSize = Math.Max(returnLength + 1024 * 1024, bufferSize * 2);
                    continue;
                }
                return Error("handle_scan_failed", "无法枚举系统句柄（状态码 0x" + status.ToString("X8") + "）");
            }
            if (buffer == IntPtr.Zero) return Error("handle_scan_failed", "无法枚举系统句柄");

            var closedByPid = new Dictionary<int, int>();
            var deniedPids = new HashSet<int>();
            var processHandles = new Dictionary<int, IntPtr>();
            int currentPid = Process.GetCurrentProcess().Id;
            int entrySize = Marshal.SizeOf(typeof(Native.SYSTEM_HANDLE_TABLE_ENTRY_INFO_EX));
            var pathBuffer = new StringBuilder(1024);
            try
            {
                long count = Marshal.ReadIntPtr(buffer, 0).ToInt64();
                IntPtr entriesStart = IntPtr.Add(buffer, IntPtr.Size * 2);
                IntPtr self = Native.GetCurrentProcess();
                for (long i = 0; i < count; i++)
                {
                    IntPtr entryPtr = IntPtr.Add(entriesStart, (int)(i * entrySize));
                    var entry = (Native.SYSTEM_HANDLE_TABLE_ENTRY_INFO_EX)Marshal.PtrToStructure(entryPtr, typeof(Native.SYSTEM_HANDLE_TABLE_ENTRY_INFO_EX));
                    int pid = entry.UniqueProcessId.ToInt32();
                    if (pid <= 4 || pid == currentPid) continue;

                    IntPtr hProc;
                    if (!processHandles.TryGetValue(pid, out hProc))
                    {
                        hProc = Native.OpenProcess(0x0040, false, pid);
                        processHandles[pid] = hProc;
                    }
                    if (hProc == IntPtr.Zero)
                    {
                        deniedPids.Add(pid);
                        continue;
                    }

                    IntPtr dup;
                    if (!Native.DuplicateHandle(hProc, entry.HandleValue, self, out dup, 0, false, 0x0002))
                    {
                        continue;
                    }
                    try
                    {
                        if (Native.GetFileType(dup) != 1) continue;
                        pathBuffer.Clear();
                        uint len = Native.GetFinalPathNameByHandle(dup, pathBuffer, (uint)pathBuffer.Capacity, 0);
                        if (len == 0 || len >= pathBuffer.Capacity) continue;
                        string dos = pathBuffer.ToString();
                        if (dos.StartsWith(@"\\?\UNC\", StringComparison.OrdinalIgnoreCase)) dos = @"\\" + dos.Substring(8);
                        else if (dos.StartsWith(@"\\?\", StringComparison.Ordinal)) dos = dos.Substring(4);
                        string lower = dos.ToLowerInvariant();
                        bool match = isDir ? (lower == target || lower.StartsWith(target + "\\")) : (lower == target);
                        if (!match) continue;

                        IntPtr dummy;
                        if (Native.DuplicateHandle(hProc, entry.HandleValue, IntPtr.Zero, out dummy, 0, false, 0x0001))
                        {
                            int c;
                            closedByPid.TryGetValue(pid, out c);
                            closedByPid[pid] = c + 1;
                        }
                    }
                    finally
                    {
                        Native.CloseHandle(dup);
                    }
                }
            }
            finally
            {
                foreach (var kv in processHandles)
                {
                    if (kv.Value != IntPtr.Zero) Native.CloseHandle(kv.Value);
                }
                Marshal.FreeHGlobal(buffer);
            }

            var closed = new List<Dictionary<string, object>>();
            foreach (var kv in closedByPid)
            {
                string pname = "";
                try { pname = Process.GetProcessById(kv.Key).ProcessName; } catch { }
                closed.Add(new Dictionary<string, object> { { "pid", kv.Key }, { "name", pname }, { "count", kv.Value } });
            }
            return Ok(new Dictionary<string, object> { { "closed", closed }, { "deniedCount", deniedPids.Count } });
        }

        private static Dictionary<string, object> StopService(string serviceName)
        {
            serviceName = (serviceName ?? "").Trim();
            if (string.IsNullOrEmpty(serviceName)) return Error("invalid_service", "缺少服务名称");
            if (!IsAdmin()) return Error("need_admin", "停止系统服务需要管理员权限");

            IntPtr scm = Native.OpenSCManager(null, null, 0x0001);
            if (scm == IntPtr.Zero)
            {
                return Error("scm_failed", "无法连接服务控制管理器（错误码 " + Marshal.GetLastWin32Error() + "）");
            }
            try
            {
                IntPtr svc = Native.OpenService(scm, serviceName, 0x0020 | 0x0004);
                if (svc == IntPtr.Zero)
                {
                    int err = Marshal.GetLastWin32Error();
                    if (err == 1060) return Error("not_found", "服务不存在：" + serviceName);
                    if (err == 5) return Error("access_denied", "无法打开服务（访问被拒绝）");
                    return Error("open_service_failed", "无法打开服务（错误码 " + err + "）");
                }
                try
                {
                    var status = new Native.SERVICE_STATUS();
                    if (!Native.QueryServiceStatus(svc, ref status))
                    {
                        return Error("query_failed", "无法查询服务状态（错误码 " + Marshal.GetLastWin32Error() + "）");
                    }
                    if (status.dwCurrentState == 1)
                    {
                        return Ok(new Dictionary<string, object> { { "service", serviceName }, { "state", "stopped" }, { "alreadyStopped", true } });
                    }
                    var status2 = new Native.SERVICE_STATUS();
                    if (!Native.ControlService(svc, 1, ref status2))
                    {
                        int err = Marshal.GetLastWin32Error();
                        if (err == 5) return Error("access_denied", "无法停止服务（访问被拒绝）");
                        if (err == 1062) return Error("not_stoppable", "服务未启用停止控制");
                        return Error("stop_failed", "停止服务失败（错误码 " + err + "）");
                    }
                    DateTime deadline = DateTime.UtcNow.AddSeconds(6);
                    while (DateTime.UtcNow < deadline)
                    {
                        Thread.Sleep(250);
                        var st = new Native.SERVICE_STATUS();
                        if (Native.QueryServiceStatus(svc, ref st) && st.dwCurrentState == 1)
                        {
                            return Ok(new Dictionary<string, object> { { "service", serviceName }, { "state", "stopped" } });
                        }
                    }
                    return Error("timeout", "服务停止超时：" + serviceName);
                }
                finally
                {
                    Native.CloseServiceHandle(svc);
                }
            }
            finally
            {
                Native.CloseServiceHandle(scm);
            }
        }

        // ---------- Elevation / worker ----------

        private static Dictionary<string, object> StartServer(string jobDir, string parentPidArg, string parentStartArg)
        {
            int parentPid;
            if (!int.TryParse(parentPidArg, out parentPid))
            {
                return Error("invalid_args", "参数无效");
            }
            long parentStart = 0;
            if (!long.TryParse(parentStartArg, out parentStart) || parentStart <= 0)
            {
                try
                {
                    parentStart = Process.GetProcessById(parentPid).StartTime.ToUniversalTime().ToFileTimeUtc();
                }
                catch
                {
                    return Error("invalid_parent", "无法读取父进程信息");
                }
            }
            if (string.IsNullOrWhiteSpace(jobDir)) return Error("invalid_args", "缺少工作目录");
            Directory.CreateDirectory(jobDir);
            string exePath = Process.GetCurrentProcess().MainModule.FileName;
            var sei = new Native.SHELLEXECUTEINFO();
            sei.cbSize = Marshal.SizeOf(typeof(Native.SHELLEXECUTEINFO));
            sei.fMask = Native.SEE_MASK_NOCLOSEPROCESS | Native.SEE_MASK_NOASYNC;
            sei.lpVerb = "runas";
            sei.lpFile = exePath;
            sei.lpParameters = "elevate-server \"" + jobDir + "\" " + parentPid + " " + parentStart;
            sei.nShow = Native.SW_HIDE;
            if (!Native.ShellExecuteEx(ref sei))
            {
                int err = Marshal.GetLastWin32Error();
                if (err == Native.ERROR_CANCELLED) return Error("cancelled", "已取消管理员授权");
                return Error("elevate_failed", "无法请求管理员权限（错误码 " + err + "）");
            }
            if (sei.hProcess != IntPtr.Zero) Native.CloseHandle(sei.hProcess);
            return Ok(new Dictionary<string, object> { { "started", true } });
        }

        private static bool IsParentAlive(int pid, long startTicks)
        {
            try
            {
                Process p = Process.GetProcessById(pid);
                if (p.HasExited) return false;
                if (startTicks > 0)
                {
                    long actual = p.StartTime.ToUniversalTime().ToFileTimeUtc();
                    if (Math.Abs(actual - startTicks) > TimeSpan.TicksPerSecond) return false;
                }
                return true;
            }
            catch
            {
                return false;
            }
        }

        private static int ElevateServer(string jobDir, string parentPidArg, string parentStartArg)
        {
            int parentPid;
            long parentStart;
            if (!int.TryParse(parentPidArg, out parentPid) || !long.TryParse(parentStartArg, out parentStart)) return 2;
            if (string.IsNullOrWhiteSpace(jobDir)) return 2;
            try { Directory.CreateDirectory(jobDir); } catch { return 2; }
            while (true)
            {
                if (!IsParentAlive(parentPid, parentStart)) break;
                string[] files;
                try { files = Directory.GetFiles(jobDir, "job-*.json"); }
                catch { files = new string[0]; }
                Array.Sort(files, StringComparer.Ordinal);
                foreach (string file in files)
                {
                    bool shutdown = ProcessServerJob(file);
                    try { File.Delete(file); } catch { }
                    if (shutdown) return 0;
                }
                Thread.Sleep(80);
            }
            return 0;
        }

        private static bool ProcessServerJob(string jobFile)
        {
            bool shutdown = false;
            string resultFile = null;
            var results = new List<Dictionary<string, object>>();
            try
            {
                string json = File.ReadAllText(jobFile, Encoding.UTF8);
                Job job = Json.Deserialize<Job>(json);
                resultFile = job != null ? job.resultFile : null;
                var actions = job != null && job.actions != null ? job.actions : new List<JobAction>();
                for (int i = 0; i < actions.Count; i++)
                {
                    JobAction action = actions[i];
                    if (action != null && string.Equals(action.type, "shutdown", StringComparison.OrdinalIgnoreCase))
                    {
                        shutdown = true;
                        results.Add(Ok(new Dictionary<string, object> { { "type", "shutdown" } }));
                        break;
                    }
                    Dictionary<string, object> result;
                    try { result = ExecuteAction(action); }
                    catch (Exception ex) { result = Error("exception", ex.Message); }
                    result["type"] = action != null ? action.type : "";
                    result["path"] = action != null ? (action.path ?? "") : "";
                    result["pid"] = action != null ? action.pid : 0;
                    results.Add(result);
                    AppendProgress(job != null ? job.progressFile : null, i, result);
                }
            }
            catch (Exception ex)
            {
                results.Add(Error("worker_failed", ex.Message));
            }
            if (!string.IsNullOrEmpty(resultFile))
            {
                try
                {
                    string tmp = resultFile + ".tmp";
                    File.WriteAllText(tmp, Json.Serialize(new Dictionary<string, object> { { "results", results } }), new UTF8Encoding(false));
                    if (File.Exists(resultFile)) File.Delete(resultFile);
                    File.Move(tmp, resultFile);
                }
                catch
                {
                }
            }
            return shutdown;
        }

        private static Dictionary<string, object> Elevate(string jobFile, string resultFile)
        {
            string exePath = Process.GetCurrentProcess().MainModule.FileName;
            var sei = new Native.SHELLEXECUTEINFO();
            sei.cbSize = Marshal.SizeOf(typeof(Native.SHELLEXECUTEINFO));
            sei.fMask = Native.SEE_MASK_NOCLOSEPROCESS | Native.SEE_MASK_NOASYNC;
            sei.lpVerb = "runas";
            sei.lpFile = exePath;
            sei.lpParameters = "worker \"" + jobFile + "\" \"" + resultFile + "\"";
            sei.nShow = Native.SW_HIDE;

            if (!Native.ShellExecuteEx(ref sei))
            {
                int err = Marshal.GetLastWin32Error();
                if (err == Native.ERROR_CANCELLED)
                {
                    return Error("cancelled", "已取消管理员授权");
                }
                return Error("elevate_failed", "无法请求管理员权限（错误码 " + err + "）");
            }
            try
            {
                if (sei.hProcess != IntPtr.Zero)
                {
                    Native.WaitForSingleObject(sei.hProcess, 0xFFFFFFFF);
                    uint exitCode;
                    Native.GetExitCodeProcess(sei.hProcess, out exitCode);
                    return Ok(new Dictionary<string, object> { { "exitCode", (int)exitCode } });
                }
                return Ok(new Dictionary<string, object> { { "exitCode", 0 } });
            }
            finally
            {
                if (sei.hProcess != IntPtr.Zero) Native.CloseHandle(sei.hProcess);
            }
        }

        public class JobAction
        {
            public string type;
            public int pid;
            public long startTime;
            public string path;
            public string index;
            public string service;
            public bool allowSystem;
        }

        public class Job
        {
            public List<JobAction> actions;
            public string progressFile;
            public string resultFile;
        }

        private static void AppendProgress(string progressFile, int index, Dictionary<string, object> result)
        {
            if (string.IsNullOrEmpty(progressFile)) return;
            try
            {
                var line = new Dictionary<string, object>
                {
                    { "i", index },
                    { "result", result }
                };
                string text = Json.Serialize(line) + "\n";
                using (var fs = new FileStream(progressFile, FileMode.Append, FileAccess.Write, FileShare.ReadWrite))
                using (var writer = new StreamWriter(fs, new UTF8Encoding(false)))
                {
                    writer.Write(text);
                    writer.Flush();
                }
            }
            catch
            {
            }
        }

        private static int Worker(string jobFile, string resultFile)
        {
            var results = new List<Dictionary<string, object>>();
            try
            {
                string json = File.ReadAllText(jobFile, Encoding.UTF8);
                Job job = Json.Deserialize<Job>(json);
                var actions = job != null && job.actions != null ? job.actions : new List<JobAction>();
                for (int i = 0; i < actions.Count; i++)
                {
                    JobAction action = actions[i];
                    Dictionary<string, object> result;
                    try
                    {
                        result = ExecuteAction(action);
                    }
                    catch (Exception ex)
                    {
                        result = Error("exception", ex.Message);
                    }
                    result["type"] = action != null ? action.type : "";
                    result["path"] = action != null ? (action.path ?? "") : "";
                    result["pid"] = action != null ? action.pid : 0;
                    results.Add(result);
                    AppendProgress(job != null ? job.progressFile : null, i, result);
                }
            }
            catch (Exception ex)
            {
                results.Add(Error("worker_failed", ex.Message));
            }

            try
            {
                File.WriteAllText(resultFile, Json.Serialize(new Dictionary<string, object> { { "results", results } }), new UTF8Encoding(false));
            }
            catch
            {
            }
            return 0;
        }

        private static Dictionary<string, object> ExecuteAction(JobAction action)
        {
            if (action == null) return Error("invalid_action", "无效操作");
            switch ((action.type ?? "").ToLowerInvariant())
            {
                case "kill":
                    return KillProcess(action.pid.ToString(), action.startTime.ToString());
                case "delete":
                    return DeletePath(action.path ?? "", action.allowSystem);
                case "registerpending":
                    return RegisterPending(action.path ?? "", action.allowSystem);
                case "pendingcancel":
                    return PendingCancel(action.index ?? "");
                case "closeexplorer":
                    return Ok(new Dictionary<string, object> { { "closed", CloseExplorerWindows(action.path ?? "") } });
                case "unlock":
                    return UnlockPath(action.path ?? "");
                case "stopservice":
                    return StopService(action.service ?? "");
                case "deleteorpending":
                {
                    var del = DeletePath(action.path ?? "", action.allowSystem);
                    if (del["ok"] is bool && (bool)del["ok"])
                    {
                        return Ok(new Dictionary<string, object> { { "deleted", true }, { "pending", false } });
                    }
                    var pending = RegisterPending(action.path ?? "", action.allowSystem);
                    if (pending["ok"] is bool && (bool)pending["ok"])
                    {
                        return Ok(new Dictionary<string, object>
                        {
                            { "deleted", false },
                            { "pending", true },
                            { "verified", pending.ContainsKey("verified") && (bool)pending["verified"] },
                            { "deleteError", del.ContainsKey("error") ? del["error"] : "" }
                        });
                    }
                    return Error(
                        pending.ContainsKey("error") ? Convert.ToString(pending["error"]) : "pending_failed",
                        "删除失败且无法登记重启删除：" + (pending.ContainsKey("message") ? Convert.ToString(pending["message"]) : ""));
                }
                default:
                    return Error("unknown_action", "未知操作：" + action.type);
            }
        }

        // ---------- Self test ----------

        private static Dictionary<string, object> SelfTest()
        {
            int passed = 0;
            Action<bool, string> check = (cond, name) =>
            {
                if (!cond) throw new Exception("selftest failed: " + name);
                passed++;
            };

            string[] raw = { @"\??\C:\a.txt", "", @"\??\C:\b.txt", @"\??\C:\b-moved.txt", @"\??\C:\c.txt", "" };
            var pairs = ParsePairs(raw);
            check(pairs.Count == 3, "pair count");
            var deletes = pairs.Where(IsDeletePair).ToList();
            check(deletes.Count == 2, "delete count");
            check(DisplayPendingPath(deletes[0].Key) == @"C:\a.txt", "display strip prefix");
            check(!IsDeletePair(pairs[1]), "move pair preserved");

            // Simulate removing index 1 (a.txt), keeping move pair and c.txt
            var remaining = new List<string>();
            int deleteIndex = 0;
            foreach (var pair in pairs)
            {
                if (IsDeletePair(pair))
                {
                    deleteIndex++;
                    if (deleteIndex == 1) continue;
                }
                remaining.Add(pair.Key);
                remaining.Add(pair.Value);
            }
            check(remaining.Count == 4, "remaining pair count");
            check(remaining.Contains(@"\??\C:\b.txt") && remaining.Contains(@"\??\C:\b-moved.txt") && remaining.Contains(@"\??\C:\c.txt"), "remaining content");

            check(IsProtectedSystemPath(@"C:\Windows\System32\drivers\etc\hosts", false), "protect windows dir");
            check(!IsProtectedSystemPath(@"C:\Windows\System32\drivers\etc\hosts", true), "allow windows dir when enabled");
            check(IsProtectedSystemPath(@"C:\", true), "always protect drive root");
            check(IsProtectedSystemPath(@"C:\Windows", true), "always protect windows root");
            check(IsProtectedSystemPath(@"C:\pagefile.sys", true), "always protect pagefile");
            check(IsProtectedSystemPath(@"C:\$Recycle.Bin\x", true), "always protect recycle bin");
            check(!IsProtectedSystemPath(@"C:\Users\LEGION\Desktop\test.txt", false), "allow user file");
            check(ClassifyProtectedPath(@"C:\Windows\win.ini") == "system", "classify system");
            check(ClassifyProtectedPath(@"C:\Windows") == "always", "classify windows root");
            check(ClassifyProtectedPath(@"C:\Users\LEGION\Desktop\test.txt") == null, "classify normal");
            check(ToLongPath(@"C:\x\y.txt") == @"\\?\C:\x\y.txt", "long path prefix");

            return Ok(new Dictionary<string, object> { { "passed", passed } });
        }
    }
}
