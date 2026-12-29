import { useEffect, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import {
  AlertCircle,
  ArrowRight,
  BookOpen,
  CheckCircle2,
  Flame,
  GraduationCap,
  Languages,
  Sparkles,
} from 'lucide-react'
import { apiRequest } from '../api/client'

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
  today_vocab: {
    log_date: string
    new_count: number
    review_count: number
    practice_count: number
    target_new: number
    target_review: number
  }
  recent_materials: Array<{ id: number; title: string; file_type: string; updated_at: string }>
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

export function DashboardPage() {
  const navigate = useNavigate()
  const [data, setData] = useState<OverviewData | null>(null)
  const [err, setErr] = useState('')

  useEffect(() => {
    apiRequest<OverviewData>('/api/dashboard/overview')
      .then(setData)
      .catch((e) => setErr(e instanceof Error ? e.message : '加载概览失败'))
  }, [])

  if (err) {
    return (
      <div className="rounded-2xl border border-rose-200 bg-rose-50 p-4 text-sm text-rose-700">
        {err}
      </div>
    )
  }

  if (!data) {
    return <div className="py-12 text-center text-sm text-slate-400">正在加载工作台概览…</div>
  }

  const { counts, today_vocab } = data
  const newPct = Math.min(100, Math.round((today_vocab.new_count / Math.max(1, today_vocab.target_new)) * 100))
  const revPct = Math.min(100, Math.round((today_vocab.review_count / Math.max(1, today_vocab.target_review)) * 100))

  // 构造近 30 天热力格子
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
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h2 className="text-xl font-bold text-slate-900">今日学习工作台</h2>
          <p className="text-sm text-slate-500">
            先定目标再逐个击破：词量监督、FSRS 复习与 Obsidian 知识体系一站串联
          </p>
        </div>
        {counts.ai_providers === 0 && (
          <button
            onClick={() => navigate('/settings')}
            className="flex items-center gap-2 rounded-xl border border-amber-300 bg-amber-50 px-3.5 py-2 text-xs font-medium text-amber-800 hover:bg-amber-100"
          >
            <AlertCircle className="h-4 w-4" />
            尚未配置免费 AI 模型，点击前往设置
          </button>
        )}
      </div>

      {/* 四大核心指标卡 */}
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <div
          onClick={() => navigate('/vocab')}
          className="cursor-pointer rounded-2xl border border-slate-200 bg-white p-4 shadow-sm transition hover:border-brand-300"
        >
          <div className="flex items-center justify-between text-xs text-slate-500">
            <span>今日英语背词进度</span>
            <Languages className="h-4 w-4 text-brand-600" />
          </div>
          <div className="mt-2 flex items-baseline gap-2">
            <span className="text-2xl font-bold text-slate-900">
              {today_vocab.new_count}/{today_vocab.target_new}
            </span>
            <span className="text-xs text-slate-500">新词 · 复习 {today_vocab.review_count}/{today_vocab.target_review}</span>
          </div>
          <div className="mt-3 grid grid-cols-2 gap-2">
            <div className="h-1.5 overflow-hidden rounded-full bg-slate-100">
              <div className="h-full bg-brand-600" style={{ width: `${newPct}%` }} />
            </div>
            <div className="h-1.5 overflow-hidden rounded-full bg-slate-100">
              <div className="h-full bg-emerald-500" style={{ width: `${revPct}%` }} />
            </div>
          </div>
        </div>

        <div
          onClick={() => navigate('/exam')}
          className="cursor-pointer rounded-2xl border border-slate-200 bg-white p-4 shadow-sm transition hover:border-brand-300"
        >
          <div className="flex items-center justify-between text-xs text-slate-500">
            <span>待复习题目 / 错题</span>
            <GraduationCap className="h-4 w-4 text-indigo-600" />
          </div>
          <div className="mt-2 flex items-baseline gap-2">
            <span className="text-2xl font-bold text-slate-900">{counts.due_questions}</span>
            <span className="text-xs text-rose-600">错题库 {counts.wrong_questions} 道</span>
          </div>
          <p className="mt-3 text-xs text-slate-500">累计题库 {counts.questions} 道 · 点击刷题或模考</p>
        </div>

        <div
          onClick={() => navigate('/library')}
          className="cursor-pointer rounded-2xl border border-slate-200 bg-white p-4 shadow-sm transition hover:border-brand-300"
        >
          <div className="flex items-center justify-between text-xs text-slate-500">
            <span>学习资料与知识网络</span>
            <BookOpen className="h-4 w-4 text-emerald-600" />
          </div>
          <div className="mt-2 flex items-baseline gap-2">
            <span className="text-2xl font-bold text-slate-900">{counts.materials}</span>
            <span className="text-xs text-slate-500">份资料 · {counts.knowledge_nodes} 个知识节点</span>
          </div>
          <p className="mt-3 text-xs text-slate-500">支持 Obsidian 双链导入导出与图谱联动</p>
        </div>

        <div
          onClick={() => navigate('/vocab')}
          className="cursor-pointer rounded-2xl border border-slate-200 bg-white p-4 shadow-sm transition hover:border-brand-300"
        >
          <div className="flex items-center justify-between text-xs text-slate-500">
            <span>个人词汇累计掌握</span>
            <Sparkles className="h-4 w-4 text-amber-500" />
          </div>
          <div className="mt-2 flex items-baseline gap-2">
            <span className="text-2xl font-bold text-slate-900">{counts.vocab_total}</span>
            <span className="text-xs text-emerald-600">已掌握 {counts.vocab_mastered} 词</span>
          </div>
          <p className="mt-3 text-xs text-slate-500">待复习词 {counts.due_vocab} 个 · AI 语境造句检验</p>
        </div>
      </div>

      {/* 近 30 天 FSRS 复习热力条 & 快捷任务 */}
      <div className="grid gap-6 lg:grid-cols-3">
        <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm lg:col-span-2">
          <div className="mb-3 flex items-center justify-between">
            <div className="flex items-center gap-2">
              <Flame className="h-4 w-4 text-orange-500" />
              <h3 className="text-sm font-semibold text-slate-900">近 30 天 FSRS 复习活跃热力图</h3>
            </div>
            <span className="text-xs text-slate-400">包含单词与题目复习次数</span>
          </div>
          <div className="grid grid-cols-10 gap-2 sm:grid-cols-15">
            {days30.map((d) => {
              const cls =
                d.cnt === 0
                  ? 'bg-slate-100'
                  : d.cnt < 10
                    ? 'bg-emerald-200'
                    : d.cnt < 30
                      ? 'bg-emerald-400'
                      : 'bg-emerald-600'
              return (
                <div
                  key={d.day}
                  title={`${d.day}：复习 ${d.cnt} 次`}
                  className={`h-6 rounded-md ${cls} transition hover:ring-2 hover:ring-brand-400`}
                />
              )
            })}
          </div>
        </div>

        <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
          <h3 className="mb-3 text-sm font-semibold text-slate-900">今日快速行动</h3>
          <div className="space-y-2.5">
            <button
              onClick={() => navigate('/vocab')}
              className="flex w-full items-center justify-between rounded-xl bg-brand-50 px-4 py-2.5 text-left text-sm font-medium text-brand-700 hover:bg-brand-100"
            >
              <span>开始背诵 & 单词应用打卡</span>
              <ArrowRight className="h-4 w-4" />
            </button>
            <button
              onClick={() => navigate('/library')}
              className="flex w-full items-center justify-between rounded-xl bg-slate-100 px-4 py-2.5 text-left text-sm font-medium text-slate-700 hover:bg-slate-200"
            >
              <span>上传资料 / 导入 Obsidian 笔记</span>
              <ArrowRight className="h-4 w-4" />
            </button>
            <button
              onClick={() => navigate('/exam')}
              className="flex w-full items-center justify-between rounded-xl bg-slate-100 px-4 py-2.5 text-left text-sm font-medium text-slate-700 hover:bg-slate-200"
            >
              <span>进入仿真考场 / 错题复习</span>
              <ArrowRight className="h-4 w-4" />
            </button>
          </div>
        </div>
      </div>

      {/* 最近资料与最近考试 */}
      <div className="grid gap-6 lg:grid-cols-2">
        <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
          <h3 className="mb-3 text-sm font-semibold text-slate-900">最近学习资料</h3>
          {data.recent_materials.length === 0 ? (
            <p className="py-6 text-center text-xs text-slate-400">
              尚未上传学习资料，去「资料与知识图谱」拖入 PDF/Word/Obsidian 笔记吧
            </p>
          ) : (
            <div className="divide-y divide-slate-100">
              {data.recent_materials.map((m) => (
                <button
                  key={m.id}
                  onClick={() => navigate(`/library?material=${m.id}`)}
                  className="flex w-full items-center justify-between py-2.5 text-left hover:text-brand-600"
                >
                  <span className="truncate text-sm font-medium">{m.title}</span>
                  <span className="ml-2 shrink-0 rounded bg-slate-100 px-2 py-0.5 text-[11px] uppercase text-slate-500">
                    {m.file_type}
                  </span>
                </button>
              ))}
            </div>
          )}
        </div>

        <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
          <h3 className="mb-3 text-sm font-semibold text-slate-900">近期测验与模考记录</h3>
          {data.recent_attempts.length === 0 ? (
            <p className="py-6 text-center text-xs text-slate-400">暂无交卷记录，去「题库与仿真考场」开启第一次练习</p>
          ) : (
            <div className="divide-y divide-slate-100">
              {data.recent_attempts.map((a) => (
                <div key={a.id} className="flex items-center justify-between py-2.5 text-sm">
                  <div className="flex items-center gap-2 truncate">
                    <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-500" />
                    <span className="truncate font-medium text-slate-800">{a.title}</span>
                  </div>
                  <span className="ml-2 shrink-0 text-xs font-semibold text-brand-600">
                    {a.status === 'submitted' ? `${a.obtained_score} / ${a.total_score}` : '进行中'}
                  </span>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  )
}
