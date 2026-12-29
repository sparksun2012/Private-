# 免费私有云 / NAS 正式上线与 GitHub 同步指南

本指南适用于将 **「霁岫 E-Learning 工作台」** 免费部署在**家里的 Windows 常开主机、闲置旧电脑或家用 NAS（群晖 / 飞牛 fnOS / 极空间 / 威联通）**，实现手机、平板、外地电脑随时随地安全访问，并配置自动防丢热备份。

---

## 第一步：先同步代码到你的 GitHub 仓库（不含个人数据）

工作区已配置完善的 `.gitignore`，会自动排除 `data/`（数据库、密钥、资料与音频）、`.env`、`backups/` 与编译产物。

1. 在 GitHub 网页新建一个 **Private（私有）仓库**（例如 `jixiu-elearning-workbench`）。
2. 在项目根目录执行（将 `<你的仓库地址>` 替换为你的 GitHub 仓库 HTTPS 或 SSH 地址）：

```powershell
cd "d:\个人文档\霁岫E-Learning工作台"
git init
git branch -M main
git status   # 确认输出中不含 data/、.env 或 *.db 文件
git add .
git commit -m "feat: 初始化霁岫 E-Learning 工作台"
git remote add origin <你的仓库地址>
git push -u origin main
```

---

## 第二步：选择免费远程上线路线

### 路线 A（最推荐 · 免域名 · 零公网暴露）：Tailscale 免费组网

**原理**：Tailscale 个人版永久免费，为你的家用主机/NAS 和手机/平板组建一张虚拟加密局域网，无需公网 IP、无需买域名，也无需在公网暴露端口。

#### 场景 1：直接用当前 Windows 电脑作私有云主机（一键配置）
在项目根目录运行我们预置的自动化脚本，可自动完成**开机无黑框后台自启、每日凌晨热备份、放行 8000 防火墙端口及拉起官方 Tailscale 安装**：

```powershell
cd "d:\个人文档\霁岫E-Learning工作台"
.\deploy\setup_windows_private_cloud.ps1
```

若手动操作分步方式：
1. 在这台 Windows 电脑和你的手机/平板/办公电脑上安装 **Tailscale** 并登录同一账号。
2. 在电脑运行工作台并开启局域网/组网监听：
   ```powershell
   cd "d:\个人文档\霁岫E-Learning工作台"
   .\start_local.ps1 -Lan
   ```
   *(若 Windows 防火墙弹窗询问是否允许 Python 接入专用网络，点击“允许”；或运行管理员 PowerShell 放行 8000 端口：`New-NetFirewallRule -DisplayName "JixiuElearning8000" -Direction Inbound -Protocol TCP -LocalPort 8000 -Action Allow`)*
3. 终端会打印你的 Tailscale IPv4（通常为 `100.x.y.z`），外地手机/平板开启 Tailscale 后直接在浏览器访问 **`http://100.x.y.z:8000`** 即可。

#### 场景 2：部署到家用 NAS 或 Linux 闲置主机（Docker）
1. 在 NAS/主机通过 SSH 克隆你的 GitHub 仓库：
   ```bash
   git clone <你的仓库地址> jixiu-elearning
   cd jixiu-elearning
   ```
2. **无损迁移现有数据与 Gemini 配置**：
   * 在目前这台 Windows 电脑的网页 **「设置与自建歌单」→「数据安全与一键备份」** 下载全量备份包 `.zip`（或者直接拷贝整个 `data/` 文件夹，务必包含隐藏文件 `data/.jwt_secret` 才能继续解密已保存的 AI API Key！）。
   * 将 `data/` 内容解压放到 NAS 项目的 `./data/` 目录中。
3. 启动单容器服务：
   ```bash
   docker compose -f deploy/nas-docker-compose.yml up -d --build
   ```
4. 在 NAS/主机安装 Tailscale（或同局域网直接访问），手机端打开 `http://你的NAS_Tailscale_IP:8000` 即可随时学习刷题。

---

### 路线 B（免客户端直达浏览器）：Cloudflare Tunnel 免费穿透

如果你希望外地手机/任何电脑**不用安装 Tailscale 客户端**，直接在浏览器输入一个 `https://...` 域名访问（成本仅一个普通域名年费，Cloudflare Tunnel 本身免费且自带 HTTPS 证书）：

1. 将域名托管到 Cloudflare，进入 **Cloudflare Zero Trust → Networks → Tunnels** 创建一个新 Tunnel，将 Public Hostname 指向 `http://jixiu-elearning:8000`（Docker 内部访问）或 `http://127.0.0.1:8000`（Windows 本机直接装 `cloudflared`）。
2. 复制生成的 `TUNNEL_TOKEN`，写入 `.env` 中的 `CLOUDFLARE_TUNNEL_TOKEN=...`。
3. 使用带 Tunnel 的编排命令一键拉起：
   ```bash
   docker compose -f deploy/nas-docker-compose.yml --profile tunnel up -d --build
   ```
4. 注意：暴露公网域名后，工作台自带的登录口令锁会自动拦截未授权访问，请确保在「设置」中设置了足够强度的登录口令。

---

## 第三步：配置自动防丢热备份（强烈建议）

SQLite 在 WAL 模式下不建议直接复制文件，请使用我们提供的在线一致性热备份脚本 [backup_data.py](../deploy/backup_data.py)（或在网页随时点击「一键下载全量备份」）：

* **手动/定时备份命令（保留最近 7 份滚动清理）**：
  ```powershell
  d:\个人文档\霁岫E-Learning工作台\backend\.venv\Scripts\python.exe "d:\个人文档\霁岫E-Learning工作台\deploy\backup_data.py" --output-dir "D:\Backups\Jixiu" --keep 7
  ```
* **Linux / NAS 每日凌晨 3 点定时热备份 (`crontab -e`)**：
  ```cron
  0 3 * * * python3 /path/to/jixiu-elearning/deploy/backup_data.py --output-dir /path/to/nas_backups --keep 7 >> /var/log/jixiu_backup.log 2>&1
  ```
* **Windows 自动开机与定时备份**：
  在 Windows「任务计划程序」中新建任务，分别配置“登录时启动 `pwsh -ExecutionPolicy Bypass -File d:\个人文档\霁岫E-Learning工作台\start_local.ps1 -Lan`”与“每日定时执行 `backup_data.py`”即可实现无人值守稳定运行。
