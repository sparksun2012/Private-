# 霁岫 E-Learning 工作台 — 系统架构与共创设计文档

> **项目定位**：纯个人自主学习、仿真考试、英语词汇监督与 Obsidian 个人知识体系构建的一体化私有云/NAS 工作台。

## 1. 核心架构选型

- **部署架构**：单一 Docker 容器一体化交付（`FastAPI` 托管后端 API、音频流及编译后的 `React` 静态前端），仅暴露单一端口，数据全部持久化在宿主挂载目录 `./data`。
- **后端栈**：Python 3.11+、FastAPI、Uvicorn、SQLite（开启 `WAL` 日志模式与 `FTS5` 全文索引）、`fsrs`、`pymupdf`、`python-docx`、`openpyxl`、`httpx`。
- **前端栈**：React 18、TypeScript、Vite、Tailwind CSS、React Router、Lucide Icons、`react-markdown`、`remark-gfm`、`remark-math`、`rehype-katex`、`echarts` / 自定义知识图谱画布。
- **AI 适配层**：统一 OpenAI 兼容协议 + Google Gemini 原生协议 + 外部 Ollama 服务，支持配置多个免费/本地模型 Profile，并按“日常解析 / 出题拆解 / 主观批改 / 词汇应用”场景进行任务路由。
- **Obsidian 联动模式**：纯网页手动导入与导出。支持拖入 `.md` / `.zip` 解析 YAML Frontmatter、标题树、`[[双链]]`、Callout 与公式；支持一键导出包含双链索引、错题复盘与关联学习资料直达链接的标准 Markdown 包。

---

## 2. 数据库模型设计（SQLite）

所有业务表均保存在 `./data/jixiu.db` 中：

1. **鉴权与配置**
   - `app_settings`：键值存储（系统初始化口令哈希、JWT 密钥盐、每日背词目标、当前路由策略等）。
   - `ai_providers`：AI 引擎配置（名称、协议类型 `openai_compat` / `gemini` / `ollama`、Base URL、API Key 密文或环境变量引用、模型名、默认任务场景标签、连通测试状态）。
2. **学习资料与知识图谱**
   - `materials`：学习资料（标题、文件类型 `pdf`/`docx`/`md`/`txt`、原始文件相对路径、提取纯文本/分段结构、字数/页数、关联知识节点 ID、创建时间）。
   - `knowledge_nodes`：知识树节点（父节点 ID、专题名、标题、摘要、掌握度 `0~100`、来源 Obsidian 文件名、Tags JSON）。
   - `knowledge_links`：图谱有向关联（源节点/资料、目标节点、关系类型 `wikilink` / `related` / `derived`）。
   - `study_notes`：工作台随手笔记（关联资料 ID 或知识节点 ID、Markdown 正文、引用页码/片段）。
3. **英语单词量统计与监督**
   - `vocab_dict`：内置精简离线词典表（单词、音标、简明中文释义、词频/考纲标签，由内置开源词表初始化）。
   - `vocab_words`：个人词库（单词、音标、自定义释义、例句、来源标签如词书名/真题划词、FSRS 状态字段 `state`/`stability`/`difficulty`/`due_at`/`reps`/`lapses`、掌握度级别 `new`/`learning`/`review`/`mastered`）。
   - `vocab_daily_logs`：每日单词监督记录（日期 `YYYY-MM-DD`、新学词数、复习词数、AI 造句/语境应用通过数、目标是否达成）。
   - `vocab_practice_logs`：语境应用练习记录（参与单词列表、AI 生成的微阅读或造句题、用户作答、AI 点评与得分）。
4. **题库、仿真考场与 FSRS 闭环**
   - `question_groups`：复合材料/阅读理解题组（材料标题、长文本正文、材料来源/年份、难度、关联知识节点）。
   - `questions`：题目主表（所属题组 ID 选填、题型 `single`/`multiple`/`indefinite`/`judge`/`fill`/`essay`、题干 Markdown、选项 JSON、标准答案 JSON、官方/AI 解析、采分点 JSON、关联知识节点 ID、来源、FSRS 状态字段、累计做题与错题次数）。
   - `exams`：试卷与练习配置（标题、模式 `memorize`/`practice`/`exam`、时长秒数、题目 ID 列表 JSON、总分）。
   - `exam_attempts`：考试/刷题交卷记录（关联试卷、开始/结束时间、总得分、AI 整体复盘、是否已归并错题）。
   - `attempt_answers`：单题作答明细（用户答案 JSON、是否客观正确、AI 主观题得分与踩分点评价 JSON、个人错因笔记）。
   - `fsrs_review_logs`：全局 FSRS 复习日志（对象类型 `question`/`vocab`、目标 ID、评分 `1~4`、复习耗时）。
5. **媒体与休息歌单**
   - `playlists`：歌单（名称、描述、是否休息默认歌单、创建时间）。
   - `tracks`：曲目（所属歌单 ID、标题、歌手/来源、音频类型 `local`/`stream_url`/`builtin_noise`、文件相对路径或在线流 URL、时长秒数、排序权重）。

---

## 3. 全局安全与持久化约束

- **密钥安全**：绝不硬编码任何真实 API Key 或固定弱密码。系统支持首次部署时通过环境变量 `APP_PASSWORD`（或首次启动控制台/网页初始化向导）设定访问密码，并在首次启动时自动生成随机 `JWT_SECRET` 持久化至 `./data/.jwt_secret`。
- **AI 接口密钥存储**：用户在界面配置免费云端 API Key 时，数据库使用基于本地密钥派生的对称加密存放（或支持读取环境变量引用），接口返回前端时一律做脱敏掩码展示（如 `sk-****1234`）。
- **数据备份**：`./data` 目录包含 `jixiu.db`、上传的 `materials/`、`music/` 及自动生成的安全配置，备份与跨机器迁移仅需整体打包 `./data`。
