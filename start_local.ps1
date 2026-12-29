param(
    [switch]$Lan
)

# 霁岫 E-Learning 工作台 — Windows 本地一键启动脚本
$ErrorActionPreference = "Stop"
$RootDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$BackendDir = Join-Path $RootDir "backend"
$FrontendDir = Join-Path $RootDir "frontend"
$VenvPython = Join-Path $BackendDir ".venv\Scripts\python.exe"
$DistIndex = Join-Path $FrontendDir "dist\index.html"

if (-not (Test-Path $VenvPython)) {
    Write-Error "未检测到后端虚拟环境，请先在 backend 目录创建 .venv 并安装 requirements.txt"
}

if (-not (Test-Path $DistIndex)) {
    Write-Host "正在编译前端生产资源..." -ForegroundColor Cyan
    npm --prefix $FrontendDir run build
}

$ListenHost = if ($Lan) { "0.0.0.0" } elseif ($env:HOST) { $env:HOST } else { "127.0.0.1" }
$ListenPort = if ($env:PORT) { $env:PORT } else { "8000" }

Write-Host "正在启动 霁岫 E-Learning 工作台..." -ForegroundColor Green
Write-Host "本机访问: http://127.0.0.1:$ListenPort" -ForegroundColor Yellow

if ($ListenHost -eq "0.0.0.0") {
    $Ips = Get-NetIPAddress -AddressFamily IPv4 -ErrorAction SilentlyContinue |
        Where-Object { $_.IPAddress -ne "127.0.0.1" -and $_.PrefixOrigin -ne "WellKnown" } |
        Select-Object -ExpandProperty IPAddress
    foreach ($ip in $Ips) {
        Write-Host "局域网 / Tailscale 远程访问: http://$ip`:$ListenPort" -ForegroundColor Cyan
    }
}

Write-Host "数据目录: $RootDir\data" -ForegroundColor Gray

$env:PYTHONPATH = $BackendDir
& $VenvPython -m uvicorn app.main:app --host $ListenHost --port $ListenPort
