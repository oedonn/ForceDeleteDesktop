@echo off
chcp 65001 >nul
setlocal
title 强制删除文件工具
color 0A

cls
echo ==============================================================
echo                    强制删除文件工具
echo ==============================================================
echo 路径收集阶段：普通权限（允许从资源管理器拖放）
echo.
echo 注意：
echo   - 保护 Windows 目录、带系统属性的文件和启动/分页等系统文件。
echo   - C 盘上的普通用户文件允许删除；工具本体（bat/ps1/日志）禁止删除。
echo   - 支持多个文件和文件夹；文件夹会递归处理，不会跟随符号链接。
echo   - 删除不会进入回收站。结束占用程序可能丢失其未保存的数据。
echo   - 提交后先显示待删清单，输入 Y 确认才会真正删除。
echo   - 空行提交本批，处理后可继续拖入下一批；输入 EXIT 退出。
echo   - 每批占用进程只需确认一次 KILL；结束进程可能丢失未保存数据。
echo   - Windows、系统服务及关键进程会被跳过，不会强行结束。
echo   - 无法当场删除的文件/文件夹会自动登记为重启后彻底删除（重启电脑生效）。
echo   - 文件夹删不掉时会先自动关闭打开它的资源管理器窗口再重试。
echo   - 输入 LIST 查看待重启删除队列；输入 CANCEL 编号/ALL 取消登记。
echo   - 每次操作记录在工具目录下的「删除记录.log」。
echo.

powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0强制删除进程.ps1"
set "result=%errorlevel%"

echo.
if not "%result%"=="0" echo 工具异常退出，错误代码：%result%
echo 按任意键关闭收集窗口...
pause >nul
exit /b %result%
