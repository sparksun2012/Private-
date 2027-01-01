import { useCallback, useEffect, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import {
  AlertCircle,
  AlertTriangle,
  ArrowRight,
  BookOpen,
  CalendarClock,
  CheckCircle2,
  Download,
  Flame,
  GraduationCap,
  Languages,
  Play,
  Sparkles,
  Target,
  Timer,
  X,
  XCircle,
} from 'lucide-react'
import { apiRequest, downloadTextAsFile } from '../api/client'
import { MarkdownRenderer } from '../components/MarkdownRenderer'
import { useToast } from '../contexts/ToastContext'

interface MissionItem {
  key: string
  title: string
  subtitle: string
  current: number
  target: number
  done: boolean
  pct: number
  action_path: string
  action_label: string
}

interface WeakNode {
  id: number
  title: string
  subject: string
  mastery: number
  source_material_id: number | null
  q_count: number
  wrong_count: number
}

interface OverviewData {
  counts: {
    materials: number
    knowledge_nodes: number
    questions: number
    wrong_questions: number
    due_questions: number
    due_vocab: number
    vocab_total: number
    vocab_mastered: number
    ai_providers: number
  }
  goal: {
    title: string
    deadline: string
    days_left: number | null
  }
  today_focus_min: number
  today_questions_done: number
  today_sessions: Array<{
    id: number
    session_type: string
    duration_sec: number
    subject: string
    summary: string
    created_at: string
  }>
  streak_days: number
  streak_at_risk: boolean
  mission_pct: number
  daily_mission: MissionItem[]
  weak_nodes: WeakNode[]
  today_vocab: {
    log_date: string
    new_count: number
    review_count: number
    practice_count: number
    target_new: number
    target_review: number
  }
  recent_materials: Array<{
    id: number
    title: string
    subject: string
    file_type: string
    is_scanned: number
    updated_at: string
  }>
  recent_attempts: Array<{
    id: number
    title: string
    mode: string
    status: string
    total_score: number
    obtained_score: number
    started_at: string
  }>
  activity_heatmap: Array<{ day: string; cnt: number }>
}

interface AttemptDetailModal {
  attempt: { id: number; title: string; total_score: number; obtained_score: number; started_at: string }
  results: Array<{
    question_id: number
    q_type: string
    stem: string
    standard_answer: string[]
    analysis: string
    user_answer: unknown
    is_correct: boolean
    score: number
    max_score: number
    ai_feedback: string
    node_title?: string | null
  }>
}

interface DailyCoachReview {
  review: {
    headline: string
    completion_comment: string
    weak_advice: string[]
    tomorrow_steps: string[]
    model_used?: string
  }
  diary_markdown: string
  filename: string
}

export function DashboardPage() {
  const navigate = useNavigate()
  const toast = useToast()
  const [data, setData] = useState<OverviewData | null>(null)
  const [err, setErr] = useState('')
  const [reviewBusy, setReviewBusy] = useState(false)
  const [coachData, setCoachData] = useState<DailyCoachReview | null>(null)
  const [attemptModal, setAttemptModal] = useState<AttemptDetailModal | null>(null)

  const loadOverview = useCallback(() => {
    apiRequest<OverviewData>('/api/dashboard/overview')
      .then((res) => {
        setData(res)
        setErr('')
      })
      .catch((e) => setErr(e instanceof Error ? e.message : '加载概览失败'))
  }, [])

  useEffect(() => {
    loadOverview()
    const onRefresh = () => loadOverview()
    window.addEventListener('jixiu:study-updated', onRefresh)
    window.addEventListener('jixiu:settings-updated', onRefresh)
    return () => {
      window.removeEventListener('jixiu:study-updated', onRefresh)
      window.removeEventListener('jixiu:settings-updated', onRefresh)
    }
  }, [loadOverview])

  const handleMissionClick = (m: MissionItem) => {
    if (m.action_path === '#pomodoro') {
      window.dispatchEvent(new CustomEvent('jixiu:start-pomodoro'))
      return
    }
    navigate(m.action_path)
  }

  const handleGenerateCoachReview = async () => {
    if (reviewBusy) return
    setReviewBusy(true)
    try {
      const res = await apiRequest<DailyCoachReview>('/api/dashboard/daily-review', { method: 'POST' })
      setCoachData(res)
      toast.success('今日 AI 督导简报已生成')
    } catch (e) {
      toast.error(e instanceof Error ? e.message : '生成督导简报失败')
    } finally {
      setReviewBusy(false)
    }
  }

  const handleOpenAttemptDetail = async (attemptId: number) => {
    try {
      const res = await apiRequest<AttemptDetailModal>(`/api/attempts/${attemptId}`)
      setAttemptModal(res)
    } catch (e) {
      toast.error(e instanceof Error ? e.message : '读取历史试卷失败')
    }
  }

  if (err) {
    return (
      <div className="rounded-2xl border border-rose-200 bg-rose-50 p-4 text-sm text-rose-700">
        {err}
      </div>
    )
  }

  if (!data) {
    return <div className="py-12 text-center text-sm text-slate-400">正在加载今日学习工作台…</div>
  }

  const { counts, today_vocab } = data

  // 构造近 30 天综合活跃热力格子
  const heatMap = new Map(data.activity_heatmap.map((h) => [h.day, h.cnt]))
  const days30: Array<{ day: string; cnt: number }> = []
  for (let i = 29; i >= 0; i--) {
    const d = new Date()
    d.setDate(d.getDate() - i)
    const iso = d.toISOString().slice(0, 10)
    days30.push({ day: iso, cnt: heatMap.get(iso) || 0 })
  }

  return (
    <div className="space-y-6">
      {/* 顶部：主动学习督促指挥台 */}
      <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="text-xl font-bold text-slate-900">今日学习督促指挥台</h2>
              <span className="inline-flex items-center gap-1 rounded-full bg-orange-50 px-2.5 py-0.5 text-xs font-semibold text-orange-700">
                <Flame className="h-3.5 w-3.5" />
                连续学习 {data.streak_days} 天
              </span>
              {data.goal.days_left !== null && (
                <button
                  onClick={() => navigate('/settings')}
                  className="inline-flex items-center gap-1 rounded-full bg-indigo-50 px-2.5 py-0.5 text-xs font-semibold text-indigo-700 hover:bg-indigo-100"
                >
                  <CalendarClock className="h-3.5 w-3.5" />
                  {data.goal.title} · {data.goal.days_left >= 0 ? `还剩 ${data.goal.days_left} 天` : '已达目标日'}
                </button>
              )}
            </div>
            <p className="mt-1 text-xs text-slate-500">
              {data.goal.days_left === null
                ? '可在「设置」中设定考试/学习目标日期与每日计划时长，获得持续倒计时牵引'
                : `今日已完成专注 ${data.today_focus_min} 分钟 · 刷题 ${data.today_questions_done} 道 · 背词 ${today_vocab.new_count + today_vocab.review_count} 个`}
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {counts.ai_providers === 0 && (
              <button
                onClick={() => navigate('/settings')}
                className="flex items-center gap-1.5 rounded-xl border border-amber-300 bg-amber-50 px-3 py-1.5 text-xs font-medium text-amber-800 hover:bg-amber-100"
              >
                <AlertCircle className="h-3.5 w-3.5" />
                配置免费 AI 模型
              </button>
            )}
            <button
              onClick={handleGenerateCoachReview}
              disabled={reviewBusy}
              className="flex items-center gap-1.5 rounded-xl bg-brand-600 px-3.5 py-2 text-xs font-medium text-white shadow-sm hover:bg-brand-700 disabled:opacity-50"
            >
              <Sparkles className="h-3.5 w-3.5" />
              {reviewBusy ? 'AI 督导复盘中…' : '生成今日 AI 督导简报'}
            </button>
          </div>
        </div>

        {data.streak_at_risk && (
          <div className="mt-3 flex items-center gap-2 rounded-xl border border-amber-200 bg-amber-50 px-3.5 py-2 text-xs text-amber-900">
            <AlertTriangle className="h-4 w-4 shrink-0 text-amber-600" />
            <span>
              <strong>连胜保护提醒：</strong>你已连续学习 {data.streak_days} 天，今天尚未产生学习记录！完成下方任意 1 项背词、刷题或番茄专注即可保住连续打卡。
            </span>
          </div>
        )}

        {/* 综合达成度进度条 */}
        <div className="mt-4">
          <div className="mb-1.5 flex items-center justify-between text-xs">
            <span className="font-semibold text-slate-700">今日必做任务综合达成率</span>
            <span className="font-bold text-brand-700">{data.mission_pct}%</span>
          </div>
          <div className="h-2.5 overflow-hidden rounded-full bg-slate-100">
            <div
              className="h-full rounded-full bg-gradient-to-r from-brand-500 to-emerald-500 transition-all duration-500"
              style={{ width: `${data.mission_pct}%` }}
            />
          </div>
        </div>

        {/* 今日必做 4 项可执行督促清单 */}
        <div className="mt-4 grid gap-3 md:grid-cols-2">
          {data.daily_mission.map((m) => (
            <div
              key={m.key}
              className={`flex flex-col justify-between rounded-xl border p-3.5 transition ${
                m.done
                  ? 'border-emerald-200 bg-emerald-50/50'
                  : 'border-slate-200 bg-slate-50/60 hover:border-brand-300'
              }`}
            >
              <div>
                <div className="flex items-start justify-between gap-2">
                  <div className="flex items-center gap-2">
                    {m.done ? (
                      <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-600" />
                    ) : (
                      <Target className="h-4 w-4 shrink-0 text-brand-600" />
                    )}
                    <span className="text-xs font-bold text-slate-900">{m.title}</span>
                  </div>
                  <span className="shrink-0 text-[11px] font-semibold text-slate-500">{m.pct}%</span>
                </div>
                <p className="mt-1 pl-6 text-[11px] text-slate-500">{m.subtitle}</p>
              </div>
              <div className="mt-3 flex items-center gap-3 pl-6">
                <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-slate-200/80">
                  <div
                    className={`h-full rounded-full ${m.done ? 'bg-emerald-500' : 'bg-brand-600'}`}
                    style={{ width: `${m.pct}%` }}
                  />
                </div>
                <button
                  onClick={() => handleMissionClick(m)}
                  className="inline-flex shrink-0 items-center gap-1 rounded-lg bg-white px-2.5 py-1 text-[11px] font-medium text-brand-700 ring-1 ring-slate-200 hover:bg-brand-50"
                >
                  {m.action_path === '#pomodoro' ? <Play className="h-3 w-3" /> : <ArrowRight className="h-3 w-3" />}
                  {m.action_label}
                </button>
              </div>
            </div>
          ))}
        </div>
      </div>

      {/* AI 今日督导复盘简报（按需展开） */}
      {coachData && (
        <div className="rounded-2xl border border-indigo-200 bg-indigo-50/50 p-5 shadow-sm">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <span className="rounded bg-indigo-100 px-2 py-0.5 text-[11px] font-semibold text-indigo-800">
                AI 督导教练复盘
              </span>
              <h3 className="mt-1 text-base font-bold text-slate-900">{coachData.review.headline}</h3>
            </div>
            <div className="flex items-center gap-2">
              <button
                onClick={() => {
                  downloadTextAsFile(coachData.diary_markdown, coachData.filename)
                  toast.success(`已导出 Obsidian 日记：${coachData.filename}`)
                }}
                className="flex items-center gap-1 rounded-xl border border-indigo-200 bg-white px-3 py-1.5 text-xs font-medium text-indigo-700 hover:bg-indigo-50"
              >
                <Download className="h-3.5 w-3.5" />
                导出 Obsidian 学习日记
              </button>
              <button onClick={() => setCoachData(null)} className="rounded-lg p-1 text-slate-400 hover:text-slate-700">
                <X className="h-4 w-4" />
              </button>
            </div>
          </div>
          <p className="mt-2 text-xs leading-relaxed text-slate-700">{coachData.review.completion_comment}</p>
          <div className="mt-3 grid gap-4 md:grid-cols-2">
            <div className="rounded-xl bg-white/80 p-3 text-xs">
              <div className="mb-1.5 font-semibold text-amber-800">薄弱点与改进建议</div>
              <ul className="space-y-1 text-slate-600">
                {(coachData.review.weak_advice || []).map((item, i) => (
                  <li key={i}>• {item}</li>
                ))}
              </ul>
            </div>
            <div className="rounded-xl bg-white/80 p-3 text-xs">
              <div className="mb-1.5 font-semibold text-emerald-800">明日推荐行动步奏</div>
              <ul className="space-y-1 text-slate-600">
                {(coachData.review.tomorrow_steps || []).map((item, i) => (
                  <li key={i}>
                    {i + 1}. {item}
                  </li>
                ))}
              </ul>
            </div>
          </div>
        </div>
      )}

      {/* 四大核心指标卡 */}
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <div
          onClick={() => navigate('/vocab')}
          className="cursor-pointer rounded-2xl border border-slate-200 bg-white p-4 shadow-sm transition hover:border-brand-300"
        >
          <div className="flex items-center justify-between text-xs text-slate-500">
            <span>英语词汇进度</span>
            <Languages className="h-4 w-4 text-brand-600" />
          </div>
          <div className="mt-2 flex items-baseline gap-2">
            <span className="text-2xl font-bold text-slate-900">{counts.vocab_total}</span>
            <span className="text-xs text-emerald-600">已熟记 {counts.vocab_mastered} 词</span>
          </div>
          <p className="mt-2 text-xs text-slate-500">
            今日新学 {today_vocab.new_count}/{today_vocab.target_new} · 到期 {counts.due_vocab} 词
          </p>
        </div>

        <div
          onClick={() => navigate('/exam')}
          className="cursor-pointer rounded-2xl border border-slate-200 bg-white p-4 shadow-sm transition hover:border-brand-300"
        >
          <div className="flex items-center justify-between text-xs text-slate-500">
            <span>题库与待复习错题</span>
            <GraduationCap className="h-4 w-4 text-indigo-600" />
          </div>
          <div className="mt-2 flex items-baseline gap-2">
            <span className="text-2xl font-bold text-slate-900">{counts.due_questions}</span>
            <span className="text-xs text-rose-600">错题 {counts.wrong_questions} 道</span>
          </div>
          <p className="mt-2 text-xs text-slate-500">累计题库 {counts.questions} 道 · 今日已练 {data.today_questions_done} 道</p>
        </div>

        <div
          onClick={() => navigate('/library')}
          className="cursor-pointer rounded-2xl border border-slate-200 bg-white p-4 shadow-sm transition hover:border-brand-300"
        >
          <div className="flex items-center justify-between text-xs text-slate-500">
            <span>资料库与知识网络</span>
            <BookOpen className="h-4 w-4 text-emerald-600" />
          </div>
          <div className="mt-2 flex items-baseline gap-2">
            <span className="text-2xl font-bold text-slate-900">{counts.materials}</span>
            <span className="text-xs text-slate-500">份资料 · {counts.knowledge_nodes} 个考点</span>
          </div>
          <p className="mt-2 text-xs text-slate-500">支持 PDF/PPTX/Word/Excel/Obsidian</p>
        </div>

        <div
          onClick={() => window.dispatchEvent(new CustomEvent('jixiu:start-pomodoro'))}
          className="cursor-pointer rounded-2xl border border-slate-200 bg-white p-4 shadow-sm transition hover:border-brand-300"
        >
          <div className="flex items-center justify-between text-xs text-slate-500">
            <span>今日累计专注学时</span>
            <Timer className="h-4 w-4 text-amber-600" />
          </div>
          <div className="mt-2 flex items-baseline gap-2">
            <span className="text-2xl font-bold text-slate-900">{data.today_focus_min}</span>
            <span className="text-xs text-slate-500">分钟</span>
          </div>
          <p className="mt-2 text-xs text-slate-500">点击卡片立即拉起顶栏番茄钟</p>
        </div>
      </div>

      {/* 近 30 天综合活跃热力图 & 薄弱知识点警示 */}
      <div className="grid gap-6 lg:grid-cols-12">
        <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm lg:col-span-7">
          <div className="mb-3 flex items-center justify-between">
            <div className="flex items-center gap-2">
              <Flame className="h-4 w-4 text-orange-500" />
              <h3 className="text-sm font-semibold text-slate-900">近 30 天全站学习活跃热力图</h3>
            </div>
            <span className="text-xs text-slate-400">综合背词 · 刷题交卷 · 番茄专注 · 资料摘录</span>
          </div>
          <div className="grid grid-cols-10 gap-2 sm:grid-cols-15">
            {days30.map((d) => {
              const cls =
                d.cnt === 0
                  ? 'bg-slate-100'
                  : d.cnt < 8
                    ? 'bg-emerald-200'
                    : d.cnt < 25
                      ? 'bg-emerald-400'
                      : 'bg-emerald-600'
              return (
                <div
                  key={d.day}
                  title={`${d.day}：综合活跃度 ${d.cnt}`}
                  className={`h-6 rounded-md ${cls} transition hover:ring-2 hover:ring-brand-400`}
                />
              )
            })}
          </div>

          {data.today_sessions.length > 0 && (
            <div className="mt-4 border-t border-slate-100 pt-3">
              <div className="mb-2 text-xs font-medium text-slate-500">今日学习足迹</div>
              <div className="flex flex-wrap gap-1.5">
                {data.today_sessions.map((s) => (
                  <span
                    key={s.id}
                    className="rounded-lg bg-slate-50 px-2.5 py-1 text-[11px] text-slate-600 ring-1 ring-slate-100"
                  >
                    {s.summary}
                  </span>
                ))}
              </div>
            </div>
          )}
        </div>

        <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm lg:col-span-5">
          <div className="mb-3 flex items-center justify-between">
            <h3 className="text-sm font-semibold text-slate-900">薄弱知识点警示（优先攻克）</h3>
            <button
              onClick={() => navigate('/library?tab=graph')}
              className="text-xs text-brand-600 hover:underline"
            >
              看全图谱
            </button>
          </div>
          {data.weak_nodes.length === 0 ? (
            <p className="py-8 text-center text-xs text-slate-400">
              暂无薄弱节点，上传资料并拆解知识树后会自动追踪每个考点掌握度
            </p>
          ) : (
            <div className="space-y-2.5">
              {data.weak_nodes.map((nd) => (
                <div
                  key={nd.id}
                  className="flex items-center justify-between gap-2 rounded-xl border border-slate-100 bg-slate-50 px-3 py-2 text-xs"
                >
                  <div className="min-w-0 flex-1">
                    <div className="truncate font-semibold text-slate-900">{nd.title}</div>
                    <div className="mt-0.5 text-[11px] text-slate-500">
                      {nd.subject} · 掌握度{' '}
                      <span className={nd.mastery < 30 ? 'font-bold text-rose-600' : 'font-semibold text-amber-600'}>
                        {nd.mastery}%
                      </span>
                      {nd.wrong_count > 0 ? ` · 错 ${nd.wrong_count} 次` : ''}
                    </div>
                  </div>
                  <div className="flex shrink-0 gap-1.5">
                    {nd.q_count > 0 ? (
                      <button
                        onClick={() => navigate(`/exam?node_id=${nd.id}`)}
                        className="rounded-lg bg-brand-50 px-2.5 py-1 font-medium text-brand-700 hover:bg-brand-100"
                      >
                        刷考点题 ({nd.q_count})
                      </button>
                    ) : (
                      <button
                        onClick={() => navigate(`/library?tab=graph&node=${nd.id}`)}
                        className="rounded-lg bg-white px-2.5 py-1 font-medium text-slate-700 ring-1 ring-slate-200 hover:bg-slate-100"
                      >
                        去学/出题
                      </button>
                    )}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>

      {/* 最近资料与最近考试（支持点击回看历史试卷！） */}
      <div className="grid gap-6 lg:grid-cols-2">
        <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
          <h3 className="mb-3 text-sm font-semibold text-slate-900">最近学习资料</h3>
          {data.recent_materials.length === 0 ? (
            <p className="py-6 text-center text-xs text-slate-400">
              尚未上传学习资料，去「资料与知识图谱」拖入 PDF / PPTX / Word / Obsidian 笔记吧
            </p>
          ) : (
            <div className="divide-y divide-slate-100">
              {data.recent_materials.map((m) => (
                <button
                  key={m.id}
                  onClick={() => navigate(`/library?material=${m.id}`)}
                  className="flex w-full items-center justify-between py-2.5 text-left hover:text-brand-600"
                >
                  <div className="min-w-0 flex-1 pr-2">
                    <div className="truncate text-sm font-medium">{m.title}</div>
                    <div className="text-[11px] text-slate-400">专题：{m.subject || '默认专题'}</div>
                  </div>
                  <span className="ml-2 shrink-0 rounded bg-slate-100 px-2 py-0.5 text-[11px] uppercase text-slate-500">
                    {m.file_type}
                  </span>
                </button>
              ))}
            </div>
          )}
        </div>

        <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
          <h3 className="mb-3 text-sm font-semibold text-slate-900">近期测验与模考记录（点击回看复盘）</h3>
          {data.recent_attempts.length === 0 ? (
            <p className="py-6 text-center text-xs text-slate-400">暂无交卷记录，去「题库与仿真考场」开启第一次练习</p>
          ) : (
            <div className="divide-y divide-slate-100">
              {data.recent_attempts.map((a) => (
                <button
                  key={a.id}
                  onClick={() => handleOpenAttemptDetail(a.id)}
                  className="flex w-full items-center justify-between py-2.5 text-left text-sm hover:text-brand-700"
                >
                  <div className="flex min-w-0 items-center gap-2">
                    <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-500" />
                    <span className="truncate font-medium text-slate-800">{a.title}</span>
                  </div>
                  <span className="ml-2 shrink-0 text-xs font-semibold text-brand-600">
                    {a.status === 'submitted' ? `${a.obtained_score} / ${a.total_score} 分` : '进行中'}
                  </span>
                </button>
              ))}
            </div>
          )}
        </div>
      </div>

      {/* 历史交卷复盘抽屉弹窗 */}
      {attemptModal && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4"
          onClick={() => setAttemptModal(null)}
        >
          <div
            className="flex max-h-[85vh] w-full max-w-3xl flex-col rounded-2xl bg-white shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between border-b border-slate-200 px-5 py-4">
              <div>
                <h3 className="text-base font-bold text-slate-900">{attemptModal.attempt.title}</h3>
                <p className="text-xs text-slate-500">
                  得分：{attemptModal.attempt.obtained_score} / {attemptModal.attempt.total_score} 分 · 共{' '}
                  {attemptModal.results.length} 题
                </p>
              </div>
              <button
                onClick={() => setAttemptModal(null)}
                className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700"
              >
                <X className="h-5 w-5" />
              </button>
            </div>
            <div className="flex-1 space-y-3 overflow-y-auto p-5">
              {attemptModal.results.length === 0 ? (
                <p className="py-8 text-center text-xs text-slate-400">该次记录无逐题作答明细（可能原题已被删除）</p>
              ) : (
                attemptModal.results.map((r, idx) => {
                  let aiObj: { hit_points?: string[]; missing_points?: string[]; feedback?: string } | null = null
                  if (r.ai_feedback) {
                    try {
                      aiObj = JSON.parse(r.ai_feedback)
                    } catch {
                      aiObj = { feedback: r.ai_feedback }
                    }
                  }
                  return (
                    <div key={`${r.question_id}-${idx}`} className="rounded-xl border border-slate-200 p-4 text-xs">
                      <div className="mb-2 flex items-center justify-between">
                        <span className="flex items-center gap-1.5 font-semibold">
                          {r.is_correct ? (
                            <CheckCircle2 className="h-4 w-4 text-emerald-600" />
                          ) : (
                            <XCircle className="h-4 w-4 text-rose-600" />
                          )}
                          第 {idx + 1} 题 · {r.score}/{r.max_score} 分
                        </span>
                        {r.node_title && (
                          <span className="rounded bg-indigo-50 px-2 py-0.5 text-[11px] text-indigo-700">
                            考点：{r.node_title}
                          </span>
                        )}
                      </div>
                      <MarkdownRenderer content={r.stem} />
                      <div className="mt-2 space-y-1 rounded-lg bg-slate-50 p-3">
                        <div>
                          <strong>你的作答：</strong>
                          {Array.isArray(r.user_answer) ? r.user_answer.join('、') : String(r.user_answer || '未作答')}
                        </div>
                        <div className="text-emerald-700">
                          <strong>标准答案：</strong>
                          {r.standard_answer.join('、')}
                        </div>
                        {r.analysis && <div className="text-slate-600">解析：{r.analysis}</div>}
                        {aiObj?.feedback && <div className="text-indigo-700">AI 点评：{aiObj.feedback}</div>}
                      </div>
                    </div>
                  )
                })
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
