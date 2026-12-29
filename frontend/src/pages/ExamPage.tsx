import React, { useCallback, useEffect, useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import {
  Bot,
  CheckCircle2,
  Clock,
  Download,
  FileUp,
  Play,
  Plus,
  RotateCw,
  Sparkles,
  Trash2,
  XCircle,
} from 'lucide-react'
import { apiRequest, downloadFileWithAuth, QuestionItem } from '../api/client'
import { MarkdownRenderer } from '../components/MarkdownRenderer'
import { useTutor } from '../contexts/TutorContext'

const Q_TYPE_LABELS: Record<string, string> = {
  single: '单选',
  multiple: '多选',
  indefinite: '不定项',
  judge: '判断',
  fill: '填空',
  essay: '简答/论述/翻译',
}

interface GradedResult {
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
}

export function ExamPage() {
  const [searchParams] = useSearchParams()
  const { openTutorWithContext } = useTutor()

  const [tab, setTab] = useState<'bank' | 'review' | 'arena'>('bank')
  const [questions, setQuestions] = useState<QuestionItem[]>([])
  const [subjects, setSubjects] = useState<string[]>([])
  const [filterSubject, setFilterSubject] = useState('')
  const [filterType, setFilterType] = useState('')
  const [onlyWrong, setOnlyWrong] = useState(false)
  const [msg, setMsg] = useState('')

  // 录题/导题弹窗展开态
  const [panelMode, setPanelMode] = useState<'none' | 'import' | 'ai' | 'manual'>('none')
  const [busy, setBusy] = useState(false)

  // AI 出题表单
  const [aiSubject, setAiSubject] = useState('考研综合')
  const [aiSourceText, setAiSourceText] = useState('')
  const [aiCount, setAiCount] = useState(4)
  const [aiIncludeGroup, setAiIncludeGroup] = useState(false)
  const [aiQTypes, setAiQTypes] = useState<string[]>(['single', 'essay'])

  // 手动添题表单
  const [mSubject, setMSubject] = useState('考研综合')
  const [mType, setMType] = useState<QuestionItem['q_type']>('single')
  const [mStem, setMStem] = useState('')
  const [mOptA, setMOptA] = useState('')
  const [mOptB, setMOptB] = useState('')
  const [mOptC, setMOptC] = useState('')
  const [mOptD, setMOptD] = useState('')
  const [mAnswer, setMAnswer] = useState('A')
  const [mAnalysis, setMAnalysis] = useState('')
  const [mRubric, setMRubric] = useState('')

  // FSRS 错题复习队列
  const [reviewQueue, setReviewQueue] = useState<QuestionItem[]>([])
  const [showReviewAnswer, setShowReviewAnswer] = useState(false)

  // 仿真考场状态
  const [attemptId, setAttemptId] = useState<number | null>(null)
  const [examTitle, setExamTitle] = useState('')
  const [examMode, setExamMode] = useState<'practice' | 'exam'>('practice')
  const [arenaQuestions, setArenaQuestions] = useState<QuestionItem[]>([])
  const [curIdx, setCurIdx] = useState(0)
  const [userAnswers, setUserAnswers] = useState<Record<number, string | string[]>>({})
  const [remainingSec, setRemainingSec] = useState(0)
  const [gradedPayload, setGradedPayload] = useState<{
    obtained_score: number
    total_score: number
    results: GradedResult[]
  } | null>(null)

  const nodeFilter = searchParams.get('node_id')

  const loadBank = useCallback(async () => {
    const params = new URLSearchParams()
    if (filterSubject) params.set('subject', filterSubject)
    if (filterType) params.set('q_type', filterType)
    if (onlyWrong) params.set('only_wrong', 'true')
    if (nodeFilter) params.set('node_id', nodeFilter)
    const res = await apiRequest<{ items: QuestionItem[]; subjects: string[] }>(
      `/api/questions?${params.toString()}`,
    )
    setQuestions(res.items)
    setSubjects(res.subjects)
  }, [filterSubject, filterType, onlyWrong, nodeFilter])

  const loadReviewQueue = useCallback(async () => {
    const res = await apiRequest<{ items: QuestionItem[] }>('/api/questions/review-queue')
    setReviewQueue(res.items)
  }, [])

  useEffect(() => {
    loadBank().catch(() => {})
    loadReviewQueue().catch(() => {})
  }, [loadBank, loadReviewQueue])

  // 模考倒计时
  useEffect(() => {
    if (tab !== 'arena' || examMode !== 'exam' || gradedPayload || remainingSec <= 0) return
    const timer = window.setInterval(() => {
      setRemainingSec((s) => (s <= 1 ? 0 : s - 1))
    }, 1000)
    return () => window.clearInterval(timer)
  }, [tab, examMode, gradedPayload, remainingSec])

  const handleImportFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]
    if (!file) return
    setBusy(true)
    setMsg('')
    try {
      const fd = new FormData()
      fd.append('file', file)
      fd.append('subject', aiSubject || '真题导入')
      const res = await apiRequest<{ imported_count: number }>('/api/questions/import-file', {
        method: 'POST',
        body: fd,
      })
      setMsg(`成功导入 ${res.imported_count} 道真题！`)
      setPanelMode('none')
      await loadBank()
      await loadReviewQueue()
    } catch (err) {
      setMsg(err instanceof Error ? err.message : '导入失败')
    } finally {
      setBusy(false)
      e.target.value = ''
    }
  }

  const handleAiGenerate = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!aiSourceText.trim() || busy) return
    setBusy(true)
    setMsg('')
    try {
      const res = await apiRequest<{ saved_ids: number[] }>('/api/questions/ai-generate', {
        method: 'POST',
        body: JSON.stringify({
          source_text: aiSourceText,
          subject: aiSubject,
          q_types: aiQTypes,
          count: aiCount,
          include_group: aiIncludeGroup,
          save_directly: true,
        }),
      })
      setMsg(`AI 已生成并入库 ${res.saved_ids.length} 道题目！`)
      setPanelMode('none')
      await loadBank()
      await loadReviewQueue()
    } catch (err) {
      setMsg(err instanceof Error ? err.message : 'AI 出题失败')
    } finally {
      setBusy(false)
    }
  }

  const handleManualCreate = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!mStem.trim()) return
    const opts =
      mType === 'judge'
        ? [
            { key: 'A', text: '正确' },
            { key: 'B', text: '错误' },
          ]
        : ['single', 'multiple', 'indefinite'].includes(mType)
          ? [
              { key: 'A', text: mOptA },
              { key: 'B', text: mOptB },
              { key: 'C', text: mOptC },
              { key: 'D', text: mOptD },
            ].filter((o) => o.text.trim())
          : []

    const ansList =
      mType === 'multiple' || mType === 'indefinite'
        ? mAnswer.toUpperCase().match(/[A-F]/g) || [mAnswer]
        : [mAnswer.trim()]

    await apiRequest('/api/questions', {
      method: 'POST',
      body: JSON.stringify({
        subject: mSubject,
        q_type: mType,
        stem: mStem,
        options: opts,
        answer: ansList,
        analysis: mAnalysis,
        rubric: mRubric
          .split('\n')
          .map((s) => s.trim())
          .filter(Boolean),
      }),
    })
    setMStem('')
    setMAnalysis('')
    setPanelMode('none')
    setMsg('题目已保存到题库')
    await loadBank()
    await loadReviewQueue()
  }

  const startExamSession = async (mode: 'practice' | 'exam') => {
    setBusy(true)
    setMsg('')
    try {
      const res = await apiRequest<{
        attempt_id: number
        title: string
        duration_sec: number
        questions: QuestionItem[]
      }>('/api/exams/quick-start', {
        method: 'POST',
        body: JSON.stringify({
          title: `${filterSubject || '全科'} · ${mode === 'exam' ? '仿真模考' : '专项练习'}`,
          subject: filterSubject,
          mode,
          only_wrong: onlyWrong,
          duration_sec: 45 * 60,
          limit: 30,
        }),
      })
      setAttemptId(res.attempt_id)
      setExamTitle(res.title)
      setExamMode(mode)
      setArenaQuestions(res.questions)
      setCurIdx(0)
      setUserAnswers({})
      setRemainingSec(res.duration_sec)
      setGradedPayload(null)
      setTab('arena')
    } catch (err) {
      setMsg(err instanceof Error ? err.message : '开启练习失败')
    } finally {
      setBusy(false)
    }
  }

  const handleSubmitAttempt = async () => {
    if (!attemptId || busy) return
    setBusy(true)
    try {
      const payloadAnswers = arenaQuestions.map((q) => ({
        question_id: q.id,
        user_answer: userAnswers[q.id] ?? '',
      }))
      const res = await apiRequest<NonNullable<typeof gradedPayload>>(
        `/api/attempts/${attemptId}/submit`,
        {
          method: 'POST',
          body: JSON.stringify({ answers: payloadAnswers, use_ai_for_essay: true }),
        },
      )
      setGradedPayload(res)
      await loadBank()
      await loadReviewQueue()
    } catch (err) {
      setMsg(err instanceof Error ? err.message : '交卷判分失败')
    } finally {
      setBusy(false)
    }
  }

  const handleLookupWordFromMaterial = async () => {
    const sel = window.getSelection()?.toString().trim() || ''
    if (!/^[A-Za-z][A-Za-z\-']{1,35}$/.test(sel)) {
      setMsg('请先在左侧阅读材料中划选一个英文单词')
      return
    }
    const lookup = await apiRequest<{ exact: { word: string; phonetic: string; meaning: string } | null }>(
      `/api/vocab/dict/lookup?word=${encodeURIComponent(sel)}`,
    )
    await apiRequest('/api/vocab/words', {
      method: 'POST',
      body: JSON.stringify({
        word: sel,
        phonetic: lookup.exact?.phonetic || '',
        meaning: lookup.exact?.meaning || '',
        source_tag: '考场阅读划词',
      }),
    })
    setMsg(`已收藏生词「${sel}」(${lookup.exact?.meaning || '已记录'}) 到单词监督中心`)
  }

  const currentArenaQ = arenaQuestions[curIdx] || null
  const currentReviewQ = reviewQueue[0] || null

  const toggleMultiChoice = (qId: number, letter: string) => {
    const prev = Array.isArray(userAnswers[qId]) ? (userAnswers[qId] as string[]) : []
    const next = prev.includes(letter) ? prev.filter((x) => x !== letter) : [...prev, letter]
    setUserAnswers({ ...userAnswers, [qId]: next })
  }

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-xl font-bold text-slate-900">题库与仿真考场</h2>
          <p className="text-xs text-slate-500">
            支持批量真题导入、阅读材料左右分屏答题、主观题 AI 按踩分点批改与 Obsidian 错题复盘导出
          </p>
        </div>

        <div className="flex rounded-xl border border-slate-200 bg-white p-0.5 text-xs">
          <button
            onClick={() => setTab('bank')}
            className={`rounded-lg px-3 py-1.5 font-medium ${tab === 'bank' ? 'bg-slate-900 text-white' : 'text-slate-600'}`}
          >
            题库与出题 ({questions.length})
          </button>
          <button
            onClick={() => setTab('review')}
            className={`rounded-lg px-3 py-1.5 font-medium ${tab === 'review' ? 'bg-slate-900 text-white' : 'text-slate-600'}`}
          >
            FSRS 错题复习 ({reviewQueue.length})
          </button>
          {arenaQuestions.length > 0 && (
            <button
              onClick={() => setTab('arena')}
              className={`rounded-lg px-3 py-1.5 font-medium ${tab === 'arena' ? 'bg-brand-600 text-white' : 'text-brand-600'}`}
            >
              当前考场
            </button>
          )}
        </div>
      </div>

      {msg && (
        <div className="rounded-xl border border-brand-200 bg-brand-50 px-4 py-2 text-xs text-brand-800">
          {msg}
        </div>
      )}

      {/* Tab 1: 题库管理 */}
      {tab === 'bank' && (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
            <div className="flex flex-wrap items-center gap-2 text-xs">
              <select
                value={filterSubject}
                onChange={(e) => setFilterSubject(e.target.value)}
                className="rounded-xl border border-slate-200 px-3 py-1.5"
              >
                <option value="">全部专题</option>
                {subjects.map((s) => (
                  <option key={s} value={s}>
                    {s}
                  </option>
                ))}
              </select>
              <select
                value={filterType}
                onChange={(e) => setFilterType(e.target.value)}
                className="rounded-xl border border-slate-200 px-3 py-1.5"
              >
                <option value="">全部题型</option>
                {Object.entries(Q_TYPE_LABELS).map(([k, v]) => (
                  <option key={k} value={k}>
                    {v}
                  </option>
                ))}
              </select>
              <label className="flex cursor-pointer items-center gap-1.5 rounded-xl border border-slate-200 px-3 py-1.5">
                <input
                  type="checkbox"
                  checked={onlyWrong}
                  onChange={(e) => setOnlyWrong(e.target.checked)}
                />
                仅看错题
              </label>
            </div>

            <div className="flex flex-wrap items-center gap-2 text-xs">
              <button
                onClick={() => setPanelMode(panelMode === 'import' ? 'none' : 'import')}
                className="flex items-center gap-1 rounded-xl border border-slate-200 px-3 py-2 font-medium hover:bg-slate-50"
              >
                <FileUp className="h-3.5 w-3.5" />
                批量导入试卷
              </button>
              <button
                onClick={() => setPanelMode(panelMode === 'ai' ? 'none' : 'ai')}
                className="flex items-center gap-1 rounded-xl bg-indigo-50 px-3 py-2 font-medium text-indigo-700 hover:bg-indigo-100"
              >
                <Sparkles className="h-3.5 w-3.5" />
                AI 智能出题
              </button>
              <button
                onClick={() => setPanelMode(panelMode === 'manual' ? 'none' : 'manual')}
                className="flex items-center gap-1 rounded-xl border border-slate-200 px-3 py-2 font-medium hover:bg-slate-50"
              >
                <Plus className="h-3.5 w-3.5" />
                手动添题
              </button>
              <button
                onClick={() =>
                  downloadFileWithAuth(
                    `/api/obsidian/export/wrong-questions?subject=${encodeURIComponent(filterSubject)}`,
                    `${filterSubject || '全科'}错题复盘集.md`,
                  )
                }
                className="flex items-center gap-1 rounded-xl border border-slate-200 px-3 py-2 font-medium hover:bg-slate-50"
              >
                <Download className="h-3.5 w-3.5" />
                导出错题集.md
              </button>
              <button
                onClick={() => startExamSession('practice')}
                disabled={busy}
                className="flex items-center gap-1 rounded-xl bg-brand-600 px-3.5 py-2 font-medium text-white hover:bg-brand-700"
              >
                <Play className="h-3.5 w-3.5" />
                开始练习
              </button>
              <button
                onClick={() => startExamSession('exam')}
                disabled={busy}
                className="flex items-center gap-1 rounded-xl bg-slate-900 px-3.5 py-2 font-medium text-white hover:bg-slate-800"
              >
                <Clock className="h-3.5 w-3.5" />
                仿真模考
              </button>
            </div>
          </div>

          {panelMode === 'import' && (
            <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
              <h4 className="mb-2 text-sm font-semibold text-slate-900">
                批量导入真题（Excel .xlsx / Word .docx / PDF / Markdown / TXT）
              </h4>
              <p className="mb-3 text-xs text-slate-500">
                Excel 表头支持：题型、题干、A、B、C、D、答案、解析、专题；文本/PDF/Word 若格式不规整会自动启用 AI 兜底提取。
              </p>
              <div className="flex flex-wrap items-center gap-3">
                <input
                  value={aiSubject}
                  onChange={(e) => setAiSubject(e.target.value)}
                  placeholder="默认归属专题"
                  className="rounded-xl border border-slate-200 px-3 py-2 text-xs"
                />
                <label className="cursor-pointer rounded-xl bg-brand-600 px-4 py-2 text-xs font-medium text-white hover:bg-brand-700">
                  {busy ? '正在解析导入…' : '选择试卷文件上传'}
                  <input
                    type="file"
                    accept=".xlsx,.docx,.pdf,.md,.txt"
                    onChange={handleImportFile}
                    className="hidden"
                  />
                </label>
                <button
                  type="button"
                  onClick={() =>
                    downloadFileWithAuth('/api/questions/template.xlsx', '霁岫题库批量导入模板.xlsx')
                  }
                  className="flex items-center gap-1 rounded-xl border border-slate-200 px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50"
                >
                  <Download className="h-3.5 w-3.5" />
                  下载 Excel 导入模板
                </button>
              </div>
            </div>
          )}

          {panelMode === 'ai' && (
            <form onSubmit={handleAiGenerate} className="space-y-3 rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
              <h4 className="text-sm font-semibold text-slate-900">粘贴文本或考纲要求，由 AI 智能出题</h4>
              <div className="flex flex-wrap items-center gap-3 text-xs">
                <input
                  value={aiSubject}
                  onChange={(e) => setAiSubject(e.target.value)}
                  placeholder="专题名称"
                  className="rounded-xl border border-slate-200 px-3 py-1.5"
                />
                <input
                  type="number"
                  min={1}
                  max={15}
                  value={aiCount}
                  onChange={(e) => setAiCount(Number(e.target.value))}
                  className="w-20 rounded-xl border border-slate-200 px-3 py-1.5"
                />
                <span>题</span>
                <label className="flex items-center gap-1">
                  <input
                    type="checkbox"
                    checked={aiIncludeGroup}
                    onChange={(e) => setAiIncludeGroup(e.target.checked)}
                  />
                  生成「左材料右多题」阅读/案例题组
                </label>
                <div className="flex gap-2">
                  {(['single', 'multiple', 'judge', 'fill', 'essay'] as const).map((t) => (
                    <label key={t} className="flex items-center gap-1">
                      <input
                        type="checkbox"
                        checked={aiQTypes.includes(t)}
                        onChange={(e) =>
                          setAiQTypes((prev) =>
                            e.target.checked ? [...prev, t] : prev.filter((x) => x !== t),
                          )
                        }
                      />
                      {Q_TYPE_LABELS[t]}
                    </label>
                  ))}
                </div>
              </div>
              <textarea
                rows={4}
                value={aiSourceText}
                onChange={(e) => setAiSourceText(e.target.value)}
                placeholder="在这里粘贴教材章节、政治背诵要点、英文阅读短文或法考案情素材…"
                className="w-full rounded-xl border border-slate-200 px-3 py-2 text-xs"
              />
              <button
                type="submit"
                disabled={busy}
                className="rounded-xl bg-brand-600 px-4 py-2 text-xs font-medium text-white hover:bg-brand-700"
              >
                {busy ? 'AI 正在命题中…' : '立即生成并存入题库'}
              </button>
            </form>
          )}

          {panelMode === 'manual' && (
            <form onSubmit={handleManualCreate} className="space-y-3 rounded-2xl border border-slate-200 bg-white p-5 shadow-sm text-xs">
              <div className="flex flex-wrap gap-2">
                <input
                  value={mSubject}
                  onChange={(e) => setMSubject(e.target.value)}
                  placeholder="专题"
                  className="rounded-xl border border-slate-200 px-3 py-1.5"
                />
                <select
                  value={mType}
                  onChange={(e) => setMType(e.target.value as QuestionItem['q_type'])}
                  className="rounded-xl border border-slate-200 px-3 py-1.5"
                >
                  {Object.entries(Q_TYPE_LABELS).map(([k, v]) => (
                    <option key={k} value={k}>
                      {v}
                    </option>
                  ))}
                </select>
              </div>
              <textarea
                rows={3}
                value={mStem}
                onChange={(e) => setMStem(e.target.value)}
                placeholder="题干内容（支持 Markdown 与 LaTeX 公式）"
                className="w-full rounded-xl border border-slate-200 px-3 py-2"
              />
              {['single', 'multiple', 'indefinite'].includes(mType) && (
                <div className="grid gap-2 sm:grid-cols-2">
                  <input value={mOptA} onChange={(e) => setMOptA(e.target.value)} placeholder="选项 A" className="rounded-xl border border-slate-200 px-3 py-1.5" />
                  <input value={mOptB} onChange={(e) => setMOptB(e.target.value)} placeholder="选项 B" className="rounded-xl border border-slate-200 px-3 py-1.5" />
                  <input value={mOptC} onChange={(e) => setMOptC(e.target.value)} placeholder="选项 C" className="rounded-xl border border-slate-200 px-3 py-1.5" />
                  <input value={mOptD} onChange={(e) => setMOptD(e.target.value)} placeholder="选项 D" className="rounded-xl border border-slate-200 px-3 py-1.5" />
                </div>
              )}
              <input
                value={mAnswer}
                onChange={(e) => setMAnswer(e.target.value)}
                placeholder="标准答案（单选填 A，多选填 ABC，主观题填参考答案）"
                className="w-full rounded-xl border border-slate-200 px-3 py-1.5"
              />
              <textarea
                rows={2}
                value={mAnalysis}
                onChange={(e) => setMAnalysis(e.target.value)}
                placeholder="详细解析"
                className="w-full rounded-xl border border-slate-200 px-3 py-2"
              />
              {mType === 'essay' && (
                <textarea
                  rows={2}
                  value={mRubric}
                  onChange={(e) => setMRubric(e.target.value)}
                  placeholder="主观题采分点（每行一个采分点，供 AI 批改对照）"
                  className="w-full rounded-xl border border-slate-200 px-3 py-2"
                />
              )}
              <button type="submit" className="rounded-xl bg-slate-900 px-4 py-2 font-medium text-white">
                保存题目
              </button>
            </form>
          )}

          {/* 题目列表 */}
          <div className="space-y-3">
            {questions.length === 0 ? (
              <div className="rounded-2xl border border-slate-200 bg-white py-16 text-center text-sm text-slate-400">
                当前筛选下暂无题目，可点击上方「批量导入试卷」「AI 智能出题」或「手动添题」
              </div>
            ) : (
              questions.map((q) => (
                <div key={q.id} className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
                  <div className="mb-2 flex items-center justify-between text-xs">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="rounded bg-brand-50 px-2 py-0.5 font-medium text-brand-700">
                        {Q_TYPE_LABELS[q.q_type] || q.q_type}
                      </span>
                      <span className="rounded bg-slate-100 px-2 py-0.5 text-slate-600">{q.subject}</span>
                      {q.group_title && (
                        <span className="rounded bg-indigo-50 px-2 py-0.5 text-indigo-700">
                          材料：{q.group_title}
                        </span>
                      )}
                      {q.wrong_count > 0 && (
                        <span className="rounded bg-rose-50 px-2 py-0.5 text-rose-700">
                          曾错 {q.wrong_count} 次
                        </span>
                      )}
                    </div>
                    <button
                      onClick={async () => {
                        await apiRequest(`/api/questions/${q.id}`, { method: 'DELETE' })
                        loadBank()
                      }}
                      className="text-slate-400 hover:text-rose-600"
                    >
                      <Trash2 className="h-4 w-4" />
                    </button>
                  </div>
                  <MarkdownRenderer content={q.stem} />
                </div>
              ))
            )}
          </div>
        </div>
      )}

      {/* Tab 2: FSRS 错题复习 */}
      {tab === 'review' && (
        <div className="mx-auto max-w-3xl rounded-2xl border border-slate-200 bg-white p-6 shadow-sm">
          {!currentReviewQ ? (
            <div className="py-12 text-center">
              <CheckCircle2 className="mx-auto mb-2 h-10 w-10 text-emerald-500" />
              <p className="font-semibold text-slate-900">今日到期题目与错题已全部复习完成！</p>
            </div>
          ) : (
            <div className="space-y-4">
              <div className="flex items-center justify-between text-xs text-slate-500">
                <span>
                  {currentReviewQ.subject} · {Q_TYPE_LABELS[currentReviewQ.q_type]}
                </span>
                <span>队列剩余 {reviewQueue.length} 题</span>
              </div>
              {currentReviewQ.group_material_text && (
                <div className="max-h-48 overflow-y-auto rounded-xl bg-slate-50 p-3 text-xs">
                  <MarkdownRenderer content={currentReviewQ.group_material_text} />
                </div>
              )}
              <MarkdownRenderer content={currentReviewQ.stem} />
              {currentReviewQ.options.length > 0 && (
                <div className="space-y-1.5 text-sm">
                  {currentReviewQ.options.map((o) => (
                    <div key={o.key} className="rounded-lg border border-slate-200 px-3 py-2">
                      <span className="font-bold">{o.key}.</span> {o.text}
                    </div>
                  ))}
                </div>
              )}

              {!showReviewAnswer ? (
                <button
                  onClick={() => setShowReviewAnswer(true)}
                  className="rounded-xl bg-slate-900 px-6 py-2 text-xs font-medium text-white"
                >
                  显示答案与解析
                </button>
              ) : (
                <div className="space-y-4">
                  <div className="rounded-xl border border-emerald-200 bg-emerald-50 p-4 text-xs">
                    <div className="font-bold text-emerald-900">
                      参考答案：{currentReviewQ.answer.join('、')}
                    </div>
                    <p className="mt-1 whitespace-pre-wrap text-slate-700">
                      {currentReviewQ.analysis || '暂无额外解析'}
                    </p>
                  </div>
                  <div className="grid grid-cols-4 gap-2 text-xs font-medium">
                    {[
                      [1, '1. 不会重来', 'border-rose-200 bg-rose-50 text-rose-700'],
                      [2, '2. 较模糊', 'border-amber-200 bg-amber-50 text-amber-700'],
                      [3, '3. 掌握良好', 'border-brand-200 bg-brand-50 text-brand-700'],
                      [4, '4. 秒杀熟练', 'border-emerald-200 bg-emerald-50 text-emerald-700'],
                    ].map(([rate, label, cls]) => (
                      <button
                        key={String(rate)}
                        onClick={async () => {
                          await apiRequest(`/api/questions/${currentReviewQ.id}/review`, {
                            method: 'POST',
                            body: JSON.stringify({ rating: rate }),
                          })
                          setShowReviewAnswer(false)
                          loadReviewQueue()
                        }}
                        className={`rounded-xl border py-2.5 ${cls}`}
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {/* Tab 3: 沉浸考场（支持长材料左右分屏） */}
      {tab === 'arena' && (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-slate-200 bg-white px-5 py-3 shadow-sm">
            <div className="flex items-center gap-3">
              <span className="font-bold text-slate-900">{examTitle}</span>
              {examMode === 'exam' && !gradedPayload && (
                <span className="flex items-center gap-1 rounded-full bg-rose-50 px-3 py-1 text-xs font-semibold text-rose-700">
                  <Clock className="h-3.5 w-3.5" />
                  剩余 {Math.floor(remainingSec / 60)}:{String(remainingSec % 60).padStart(2, '0')}
                </span>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-2">
              {arenaQuestions.map((q, idx) => (
                <button
                  key={q.id}
                  onClick={() => setCurIdx(idx)}
                  className={`h-7 w-7 rounded-lg text-xs font-medium ${
                    idx === curIdx
                      ? 'bg-brand-600 text-white'
                      : userAnswers[q.id]
                        ? 'bg-emerald-100 text-emerald-800'
                        : 'bg-slate-100 text-slate-600'
                  }`}
                >
                  {idx + 1}
                </button>
              ))}
              {!gradedPayload && (
                <button
                  onClick={handleSubmitAttempt}
                  disabled={busy}
                  className="ml-2 rounded-xl bg-slate-900 px-4 py-1.5 text-xs font-semibold text-white hover:bg-slate-800"
                >
                  {busy ? 'AI 阅卷批改中…' : '交卷判分'}
                </button>
              )}
            </div>
          </div>

          {!gradedPayload && currentArenaQ && (
            <div className={`grid gap-5 ${currentArenaQ.group_material_text ? 'lg:grid-cols-12' : ''}`}>
              {currentArenaQ.group_material_text && (
                <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm lg:col-span-6">
                  <div className="mb-3 flex items-center justify-between border-b border-slate-100 pb-2">
                    <h4 className="text-sm font-bold text-slate-900">
                      {currentArenaQ.group_title || '阅读/案例材料'}
                    </h4>
                    <button
                      onClick={handleLookupWordFromMaterial}
                      className="rounded-lg bg-emerald-50 px-2.5 py-1 text-xs font-medium text-emerald-700 hover:bg-emerald-100"
                    >
                      划词加入生词本
                    </button>
                  </div>
                  <div className="max-h-[60vh] overflow-y-auto pr-2">
                    <MarkdownRenderer content={currentArenaQ.group_material_text} />
                  </div>
                </div>
              )}

              <div
                className={`rounded-2xl border border-slate-200 bg-white p-6 shadow-sm ${
                  currentArenaQ.group_material_text ? 'lg:col-span-6' : 'mx-auto w-full max-w-3xl'
                }`}
              >
                <div className="mb-3 flex items-center justify-between text-xs text-slate-500">
                  <span>
                    第 {curIdx + 1} / {arenaQuestions.length} 题 · {Q_TYPE_LABELS[currentArenaQ.q_type]}
                  </span>
                  <button
                    onClick={() =>
                      openTutorWithContext(
                        `考题 #${currentArenaQ.id}`,
                        `${currentArenaQ.group_material_text || ''}\n\n题干：${currentArenaQ.stem}`,
                      )
                    }
                    className="flex items-center gap-1 text-brand-600 hover:underline"
                  >
                    <Bot className="h-3.5 w-3.5" />
                    问 AI 助教思路
                  </button>
                </div>

                <MarkdownRenderer content={currentArenaQ.stem} />

                <div className="mt-4 space-y-2.5">
                  {['single', 'judge'].includes(currentArenaQ.q_type) &&
                    currentArenaQ.options.map((opt) => {
                      const selected = userAnswers[currentArenaQ.id] === opt.key
                      return (
                        <button
                          key={opt.key}
                          onClick={() => setUserAnswers({ ...userAnswers, [currentArenaQ.id]: opt.key })}
                          className={`flex w-full items-start gap-2 rounded-xl border px-4 py-3 text-left text-sm transition ${
                            selected
                              ? 'border-brand-500 bg-brand-50 text-brand-900'
                              : 'border-slate-200 hover:bg-slate-50'
                          }`}
                        >
                          <span className="font-bold">{opt.key}.</span>
                          <span>{opt.text}</span>
                        </button>
                      )
                    })}

                  {['multiple', 'indefinite'].includes(currentArenaQ.q_type) &&
                    currentArenaQ.options.map((opt) => {
                      const arr = Array.isArray(userAnswers[currentArenaQ.id])
                        ? (userAnswers[currentArenaQ.id] as string[])
                        : []
                      const checked = arr.includes(opt.key)
                      return (
                        <button
                          key={opt.key}
                          onClick={() => toggleMultiChoice(currentArenaQ.id, opt.key)}
                          className={`flex w-full items-start gap-2 rounded-xl border px-4 py-3 text-left text-sm transition ${
                            checked
                              ? 'border-brand-500 bg-brand-50 text-brand-900'
                              : 'border-slate-200 hover:bg-slate-50'
                          }`}
                        >
                          <span className="font-bold">{opt.key}.</span>
                          <span>{opt.text}</span>
                        </button>
                      )
                    })}

                  {currentArenaQ.q_type === 'fill' && (
                    <input
                      value={String(userAnswers[currentArenaQ.id] || '')}
                      onChange={(e) => setUserAnswers({ ...userAnswers, [currentArenaQ.id]: e.target.value })}
                      placeholder="请输入填空答案…"
                      className="w-full rounded-xl border border-slate-200 px-4 py-2.5 text-sm"
                    />
                  )}

                  {currentArenaQ.q_type === 'essay' && (
                    <textarea
                      rows={6}
                      value={String(userAnswers[currentArenaQ.id] || '')}
                      onChange={(e) => setUserAnswers({ ...userAnswers, [currentArenaQ.id]: e.target.value })}
                      placeholder="请输入简答、论述、翻译或写作作答（交卷后将调用 AI 按采分点批改）…"
                      className="w-full rounded-xl border border-slate-200 px-4 py-2.5 text-sm"
                    />
                  )}
                </div>

                <div className="mt-6 flex justify-between text-xs">
                  <button
                    disabled={curIdx === 0}
                    onClick={() => setCurIdx((i) => Math.max(0, i - 1))}
                    className="rounded-xl border border-slate-200 px-4 py-2 disabled:opacity-40"
                  >
                    上一题
                  </button>
                  <button
                    disabled={curIdx >= arenaQuestions.length - 1}
                    onClick={() => setCurIdx((i) => Math.min(arenaQuestions.length - 1, i + 1))}
                    className="rounded-xl bg-brand-600 px-4 py-2 text-white disabled:opacity-40"
                  >
                    下一题
                  </button>
                </div>
              </div>
            </div>
          )}

          {/* 交卷解析大盘 */}
          {gradedPayload && (
            <div className="space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-4 rounded-2xl border border-emerald-200 bg-emerald-50 p-5">
                <div>
                  <h3 className="text-lg font-bold text-emerald-900">
                    交卷完成！总得分：{gradedPayload.obtained_score} / {gradedPayload.total_score}
                  </h3>
                  <p className="text-xs text-emerald-700">
                    错题已自动更新至错题库并调整知识节点掌握度与 FSRS 下次复习时间
                  </p>
                </div>
                <button
                  onClick={() => setTab('bank')}
                  className="flex items-center gap-1 rounded-xl bg-slate-900 px-4 py-2 text-xs font-medium text-white"
                >
                  <RotateCw className="h-3.5 w-3.5" />
                  返回题库
                </button>
              </div>

              {gradedPayload.results.map((r, idx) => {
                let parsedAi: {
                  hit_points?: string[]
                  missing_points?: string[]
                  feedback?: string
                } | null = null
                if (r.ai_feedback) {
                  try {
                    parsedAi = JSON.parse(r.ai_feedback)
                  } catch {
                    parsedAi = { feedback: r.ai_feedback }
                  }
                }
                return (
                  <div key={r.question_id} className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
                    <div className="mb-2 flex items-center justify-between text-xs">
                      <div className="flex items-center gap-2 font-semibold">
                        {r.is_correct ? (
                          <CheckCircle2 className="h-4 w-4 text-emerald-600" />
                        ) : (
                          <XCircle className="h-4 w-4 text-rose-600" />
                        )}
                        <span>
                          第 {idx + 1} 题 · 得分 {r.score} / {r.max_score}
                        </span>
                      </div>
                      <button
                        onClick={() =>
                          openTutorWithContext(
                            `错题复盘 #${r.question_id}`,
                            `题干：${r.stem}\n标准答案：${r.standard_answer.join('、')}\n我的答案：${JSON.stringify(r.user_answer)}\n原解析：${r.analysis}`,
                          )
                        }
                        className="text-brand-600 hover:underline"
                      >
                        呼出 AI 助教深挖
                      </button>
                    </div>
                    <MarkdownRenderer content={r.stem} />
                    <div className="mt-3 rounded-xl bg-slate-50 p-3 text-xs space-y-1">
                      <div>
                        <span className="font-semibold">你的作答：</span>
                        {Array.isArray(r.user_answer) ? r.user_answer.join('、') : String(r.user_answer || '未作答')}
                      </div>
                      <div className="text-emerald-700">
                        <span className="font-semibold">参考答案：</span>
                        {r.standard_answer.join('、')}
                      </div>
                      {r.analysis && <div className="text-slate-600">解析：{r.analysis}</div>}
                      {parsedAi && (
                        <div className="mt-2 border-t border-slate-200 pt-2 text-indigo-800">
                          <div className="font-semibold">AI 主观题踩分点评：</div>
                          {parsedAi.hit_points && parsedAi.hit_points.length > 0 && (
                            <div>命中要点：{parsedAi.hit_points.join('；')}</div>
                          )}
                          {parsedAi.missing_points && parsedAi.missing_points.length > 0 && (
                            <div className="text-rose-700">
                              遗漏要点：{parsedAi.missing_points.join('；')}
                            </div>
                          )}
                          {parsedAi.feedback && <div>{parsedAi.feedback}</div>}
                        </div>
                      )}
                    </div>
                  </div>
                )
              })}
            </div>
          )}
        </div>
      )}
    </div>
  )
}
