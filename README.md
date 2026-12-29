# 霁岫 E-Learning 工作台

集**自主学习资料管理、Obsidian 个人知识图谱联动、英语单词量统计与监督、多题型仿真考场、FSRS 抗遗忘调度、免费 AI 多模型助教及自建休息歌单**于一体的个人私有云/NAS 一体化学习工作台。

## 核心能力

1. **今日工作台 (`Dashboard`)**：每日背词目标进度、今日 FSRS 待复习题数、连续打卡与近 30 天复习热力图、番茄专注/休息自动切换。
2. **学习资料与 Obsidian 知识图谱 (`Library`)**：支持上传 PDF、Word (`.docx`)、Obsidian `.md` 或 `.zip` 笔记包，自动解析 `[[双链]]` 与标签构建知识网络；AI 一键拆解知识树与出题；一键导出标准 Obsidian 索引卡与专题 MOC 笔记。
3. **单词量统计与监督中心 (`Vocab`)**：内置精简开源学术/考研离线词典（毫秒查词不耗 AI 额度）；支持导入 CSV/TXT 词书与资料/阅读划词收集；FSRS 背词 + 掌握度漏斗统计；AI 抽取当天生词生成考研微阅读与造句批改。
4. **题库与仿真考场 (`Exam`)**：支持批量导入 Excel/Word/PDF/TXT 真题、AI 智能出题、背题/刷题/倒计时仿真模考；阅读理解与案例分析题自动进入**左材料右小题分屏界面**；主观题 AI 按采分点批改，错题自动回流知识节点与 FSRS；支持导出 Obsidian 错题复盘包。
5. **免费 AI 多模型路由 & 自建音乐歌单 (`Settings`)**：支持接入智谱 GLM-4-Flash、硅基流动、Google Gemini 免费层、Groq 与本地/局域网 Ollama；支持上传 MP3/M4A/FLAC 自建歌单、合法在线音频流及零体积内置白噪音（全站切页不断连播放）。

---

## 快速启动

### 方式一：私有云服务器 / NAS Docker 单容器部署（推荐）

```bash
cp .env.example .env
# 可按需编辑 .env 中的 APP_PASSWORD（若留空，首次打开网页会引导设定初始口令）
docker compose up -d --build
```

启动后浏览器访问 `http://你的服务器IP:8000` 即可使用。所有数据持久化在 `./data` 目录中，迁移或备份仅需复制 `./data`。

### 方式二：Windows 本机一键启动（直接运行正式版）

双击或在 PowerShell 运行根目录脚本 [start_local.ps1](start_local.ps1)：

```powershell
.\start_local.ps1
```

首次访问 `http://127.0.0.1:8000` 会引导设置个人登录口令，所有数据默认持久化在 `./data` 目录。

### 方式三：手动前后端开发调试运行

1. **后端（Python 3.11+）**：
   ```powershell
   cd backend
   python -m venv .venv
   .venv\Scripts\python.exe -m pip install -r requirements.txt
   .venv\Scripts\python.exe -m uvicorn app.main:app --reload --port 8000
   ```
2. **前端（Node.js 20+）**：
   ```powershell
   cd frontend
   npm install
   npm run build    # 编译静态文件，即可由 FastAPI 8000 端口一体托管
   # 或开发热重载模式：npm run dev（访问 http://localhost:5173）
   ```

---

## 免费 AI 模型接入参考

在工作台「设置与自建歌单」页面点击预设模板即可一键填充配置（需自行前往对应官网申请免费 API Key 或启动本地 Ollama）：

- **智谱开放平台 (`glm-4-flash`)**：国内直连稳定，免费额度充足。
- **硅基流动 (`Qwen/Qwen2.5-7B-Instruct`)**：国内直连，提供永久免费开源模型，并可按需低价切换 DeepSeek。
- **Google Gemini (`gemini-2.5-flash`)**：长文本资料拆解、复杂真题提取与作文批改能力极强（需服务器具备海外网络）。
- **Groq (`llama-3.3-70b-versatile`)**：高速免费推理，适合单词造句批改与即时助教问答。
- **本地 Ollama**：Docker 内可填写 `http://host.docker.internal:11434` 直连宿主机 Ollama，完全离线零费用。
