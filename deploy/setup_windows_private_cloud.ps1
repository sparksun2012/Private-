param(
    [switch]$RegisterTasksOnly,
    [switch]$SkipTailscaleInstall,
    [string]$BackupDir = ""
)

# 霁岫 E-Learning 工作台 — Windows 本机私有云一键配置脚本
$ErrorActionPreference = "Stop"
$DeployDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$RootDir = Split-Path -Parent $DeployDir
$PythonExe = Join-Path $RootDir "backend\.venv\Scripts\python.exe"
$PythonwExe = Join-Path $RootDir "backend\.venv\Scripts\pythonw.exe"
$BgServerPy = Join-Path $DeployDir "run_bg_server.py"
$BackupPy = Join-Path $DeployDir "backup_data.py"

if (-not $BackupDir) {
    $BackupDir = Join-Path $RootDir "backups"
}

Write-Host "=== 霁岫 E-Learning Windows 私有云配置向导 ===" -ForegroundColor Cyan

# 1. 注册用户级后台开机自启与每日热备份计划任务（无需管理员权限）
$ServerTaskName = "JixiuElearningServer"
$BackupTaskName = "JixiuElearningDailyBackup"

$ServerAction = New-ScheduledTaskAction -Execute $PythonwExe -Argument "`"$BgServerPy`"" -WorkingDirectory $RootDir
$ServerTrigger = New-ScheduledTaskTrigger -AtLogOn -User $env:USERNAME
$TaskSettings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit (New-TimeSpan -Hours 0)
Register-ScheduledTask -TaskName $ServerTaskName -Action $ServerAction -Trigger $ServerTrigger -Settings $TaskSettings -Description "霁岫 E-Learning 工作台开机静默后台运行" -Force | Out-Null
Write-Host "[1/4] 已注册开机后台自启任务: $ServerTaskName" -ForegroundColor Green

$BackupAction = New-ScheduledTaskAction -Execute $PythonExe -Argument "`"$BackupPy`" --output-dir `"$BackupDir`" --keep 7" -WorkingDirectory $RootDir
$BackupTrigger = New-ScheduledTaskTrigger -Daily -At 3:00AM
$BackupSettings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -StartWhenAvailable
Register-ScheduledTask -TaskName $BackupTaskName -Action $BackupAction -Trigger $BackupTrigger -Settings $BackupSettings -Description "霁岫 E-Learning 工作台每日一致性热备份" -Force | Out-Null
Write-Host "[2/4] 已注册每日 03:00 自动热备份任务: $BackupTaskName (备份目录: $BackupDir)" -ForegroundColor Green

# 立即执行一次初始热备份验证
& $PythonExe $BackupPy --output-dir $BackupDir --keep 7

if ($RegisterTasksOnly) {
    Write-Host "已完成用户级计划任务配置与首次热备份验证。" -ForegroundColor Yellow
    exit 0
}

# 2. 放行 Windows 入站防火墙 TCP 8000 端口（如非管理员则请求一次 UAC 弹窗）
$IsAdmin = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
$RuleName = "JixiuElearning8000"
$ExistingRule = Get-NetFirewallRule -DisplayName $RuleName -ErrorAction SilentlyContinue
if (-not $ExistingRule) {
    Write-Host "[3/4] 正在放行入站 TCP 8000 端口（如弹出管理员授权框请点击确认）..." -ForegroundColor Yellow
    $FwCmd = "New-NetFirewallRule -DisplayName '$RuleName' -Direction Inbound -Protocol TCP -LocalPort 8000 -Action Allow -Profile Any"
    if ($IsAdmin) {
        Invoke-Expression $FwCmd | Out-Null
    } else {
        Start-Process -FilePath "powershell.exe" -ArgumentList "-NoProfile", "-Command", $FwCmd -Verb RunAs -Wait
    }
    Write-Host "      防火墙入站端口 8000 已放行。" -ForegroundColor Green
} else {
    Write-Host "[3/4] 防火墙规则 $RuleName 已存在，跳过。" -ForegroundColor Green
}

# 3. 检测并安装 Tailscale
$TailscaleExe = "C:\Program Files\Tailscale\tailscale.exe"
$TailscaleGui = "C:\Program Files\Tailscale\tailscale-ipn.exe"
if ((Test-Path $TailscaleExe) -or $SkipTailscaleInstall) {
    Write-Host "[4/4] Tailscale 状态已检查。" -ForegroundColor Green
} else {
    Write-Host "[4/4] 正在下载官方 Tailscale 安装包，请按提示完成安装并使用账号登录..." -ForegroundColor Yellow
    $InstallerPath = Join-Path $env:TEMP "tailscale-setup-latest-amd64.msi"
    Invoke-WebRequest -Uri "https://pkgs.tailscale.com/stable/tailscale-setup-latest-amd64.msi" -OutFile $InstallerPath
    Start-Process -FilePath "msiexec.exe" -ArgumentList "/i", "`"$InstallerPath`"" -Wait
    if (Test-Path $TailscaleGui) {
        Start-Process -FilePath $TailscaleGui
    }
}

Write-Host "`n=== 配置完成！ ===" -ForegroundColor Cyan
Write-Host "1. 如需立即切为后台远程可访问模式：请关闭之前手动开启的终端窗口，再运行:" -ForegroundColor White
Write-Host "   Start-ScheduledTask -TaskName '$ServerTaskName'" -ForegroundColor Yellow
Write-Host "2. 在 Tailscale 客户端点击 Log in（可用 GitHub 或 Google 登录），手机安装 Tailscale 登录同一账号。" -ForegroundColor White
Write-Host "3. 手机访问 http://<本机Tailscale_IP>:8000 即可远程使用！" -ForegroundColor Green
