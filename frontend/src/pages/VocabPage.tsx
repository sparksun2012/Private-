import React, { useCallback, useEffect, useState } from 'react'
import { useNavigate, useSearchParams } from 'react-router-dom'
import {
  BookOpen,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Download,
  ExternalLink,
  Flame,
  Plus,
  Search,
  Sparkles,
  Trash2,
  Upload,
  Volume2,
  X,
} from 'lucide-react'
import { apiRequest, downloadFileWithAuth, VocabWord } from '../api/client'
import { useToast } from '../contexts/ToastContext'

interface VocabStats {
  total_words: number
  dict_total: number
  due_now: number
  mastery_breakdown: { new: number; learning: number; review: number; mastered: number }
  today: {
    log_date: string
    new_count: number
    review_count: number
    practice_count: number
    target_new: number
    target_review: number
  }
  streak_days: number
  daily_history: Array<{
    log_date: string
    new_count: number
    review_count: number
    practice_count: number
  }>
}

function speakWord(text: string) {
  if ('speechSynthesis' in window) {
    window.speechSynthesis.cancel()
    const utter = new SpeechSynthesisUtterance(text)
    utter.lang = 'en-US'
    utter.rate = 0.92
    window.speechSynthesis.speak(utter)
  }
}

const MASTERY_LABELS: Record<string, string> = {
  new: '未学',
  learning: '初识',
  review: '巩固',
  mastered: '熟词',
}

export function VocabPage() {
  const [searchParams, setSearchParams] = useSearchParams()
  const navigate = useNavigate()
  const toast = useToast()

  const materialFilter = searchParams.get('material_id')

  const [tab, setTab] = useState<'review' | 'apply' | 'list'>('review')
  const [stats, setStats] = useState<VocabStats | null>(null)
  const [queue, setQueue] = useState<{ items: VocabWord[]; isNewMap: Record<number, boolean> }>({
    items: [],
    isNewMap: {},
  })
  const [showMeaning, setShowMeaning] = useState(false)
  const [wordsList, setWordsList] = useState<VocabWord[]>([])
  const [wordsTotal, setWordsTotal] = useState(0)
  const [sourceCounts, setSourceCounts] = useState<Array<{ source_tag: string; count: number }>>([])
  const [searchQ, setSearchQ] = useState('')
  const [filterSource, setFilterSource] = useState('')
  const [filterMastery, setFilterMastery] = useState('')
  const [pageOffset, setPageOffset] = useState(0)
  const pageSize = 50
  const [dictResult, setDictResult] = useState<{ word: string; phonetic: string; meaning: string } | null>(null)

  // 手动添加单词
  const [newWord, setNewWord] = useState('')
  const [newMeaning, setNewMeaning] = useState('')
  const [newTag, setNewTag] = useState('我的生词本')

  // 一键导入内置词书参数
  const [seedTag, setSeedTag] = useState('')
  const [seedLimit, setSeedLimit] = useState(100)
  const [seeding, setSeeding] = useState(false)

  // 每日目标修改
  const [goalNew, setGoalNew] = useState(20)
  const [goalReview, setGoalReview] = useState(40)

  // AI 语境应用
  const [practiceBusy, setPracticeBusy] = useState(false)
  const [practiceData, setPracticeData] = useState<{
    passage_en: string
    passage_zh: string
    target_words: string[]
    challenge_prompt: string
    model_used?: string
  } | null>(null)
  const [userSentence, setUserSentence] = useState('')
  const [gradeResult, setGradeResult] = useState<{
    score: number
    used_correctly: string[]
    grammar_issues: string[]
    better_version: string
    feedback: string
  } | null>(null)

  const refreshAll = useCallback(async () => {
    const qParams = new URLSearchParams()
    if (materialFilter) qParams.set('material_id', materialFilter)
    if (filterSource) qParams.set('source_tag', filterSource)

    const wParams = new URLSearchParams()
    if (searchQ) wParams.set('q', searchQ)
    if (filterSource) wParams.set('source_tag', filterSource)
    if (filterMastery) wParams.set('mastery_level', filterMastery)
    if (materialFilter) wParams.set('material_id', materialFilter)
    wParams.set('limit', String(pageSize))
    wParams.set('offset', String(pageOffset))

    const [st, qRes, wRes] = await Promise.all([
      apiRequest<VocabStats>('/api/vocab/stats'),
      apiRequest<{ due_items: VocabWord[]; new_items: VocabWord[] }>(
        `/api/vocab/review-queue?${qParams.toString()}`,
      ),
      apiRequest<{
        total: number
        items: VocabWord[]
        source_counts: Array<{ source_tag: string; count: number }>
      }>(`/api/vocab/words?${wParams.toString()}`),
    ])
    setStats(st)
    setGoalNew(st.today.target_new)
    setGoalReview(st.today.target_review)

    const isNewMap: Record<number, boolean> = {}
    qRes.new_items.forEach((w) => {
      isNewMap[w.id] = true
    })
    setQueue({ items: [...qRes.due_items, ...qRes.new_items], isNewMap })
    setWordsList(wRes.items)
    setWordsTotal(wRes.total)
    setSourceCounts(wRes.source_counts || [])
  }, [searchQ, filterSource, filterMastery, materialFilter, pageOffset])

  useEffect(() => {
    refreshAll().catch((e) => toast.error(e instanceof Error ? e.message : '加载词库数据失败'))
  }, [refreshAll, toast])

  const currentCard = queue.items[0] || null

  const handleRateCard = useCallback(
    async (rating: number) => {
      if (!currentCard) return
      try {
        await apiRequest(`/api/vocab/words/${currentCard.id}/review`, {
          method: 'POST',
          body: JSON.stringify({
            rating,
            is_new_today: Boolean(queue.isNewMap[currentCard.id]),
          }),
        })
        setShowMeaning(false)
        window.dispatchEvent(new CustomEvent('jixiu:study-updated'))
        await refreshAll()
      } catch (err) {
        toast.error(err instanceof Error ? err.message : '记录评分失败')
      }
    },
    [currentCard, queue.isNewMap, refreshAll, toast],
  )

  // FSRS 背词键盘快捷键支持（Space 翻面，1~4 打分，R 朗读）
  useEffect(() => {
    if (tab !== 'review' || !currentCard) return
    const onKeyDown = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement)?.tagName
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return
      if (e.code === 'Space') {
        e.preventDefault()
        setShowMeaning((v) => !v)
      } else if (e.key === 'r' || e.key === 'R') {
        speakWord(currentCard.word)
      } else if (showMeaning && ['1', '2', '3', '4'].includes(e.key)) {
        handleRateCard(Number(e.key))
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [tab, currentCard, showMeaning, handleRateCard])

  const handleSeedFromDict = async (overrideTag?: string, overrideLimit?: number) => {
    if (seeding) return
    setSeeding(true)
    const t = overrideTag !== undefined ? overrideTag : seedTag
    const lim = overrideLimit !== undefined ? overrideLimit : seedLimit
    const label = t ? `内置${t}高频词` : '内置考研核心词'
    try {
      const res = await apiRequest<{ imported_count: number; candidates: number; source_tag: string }>(
        '/api/vocab/words/seed-from-dict',
        {
          method: 'POST',
          body: JSON.stringify({ tag_filter: t, limit: lim, source_tag: label }),
        },
      )
      toast.success(`已从内置离线词典导入 ${res.imported_count} 个高频核心词到「${res.source_tag}」！`)
      window.dispatchEvent(new CustomEvent('jixiu:study-updated'))
      await refreshAll()
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '导入内置词书失败')
    } finally {
      setSeeding(false)
    }
  }

  const handleAddWord = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!newWord.trim()) return
    try {
      const res = await apiRequest<{ item: VocabWord }>('/api/vocab/words', {
        method: 'POST',
        body: JSON.stringify({
          word: newWord.trim(),
          meaning: newMeaning.trim(),
          source_tag: newTag.trim() || '手动添加',
        }),
      })
      toast.success(`已加入单词「${res.item.word}」：${res.item.meaning}`)
      setNewWord('')
      setNewMeaning('')
      window.dispatchEvent(new CustomEvent('jixiu:study-updated'))
      await refreshAll()
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '添加单词失败')
    }
  }

  const handleLookupDict = async (val: string) => {
    setSearchQ(val)
    setPageOffset(0)
    if (!val.trim()) {
      setDictResult(null)
      return
    }
    try {
      const res = await apiRequest<{ exact: { word: string; phonetic: string; meaning: string } | null }>(
        `/api/vocab/dict/lookup?word=${encodeURIComponent(val.trim())}`,
      )
      setDictResult(res.exact)
    } catch {
      setDictResult(null)
    }
  }

  const handleImportVocab = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]
    if (!file) return
    try {
      const fd = new FormData()
      fd.append('file', file)
      fd.append('source_tag', newTag.trim() || '导入词书')
      const res = await apiRequest<{ imported_count: number; total_parsed: number; skipped_invalid: number }>(
        '/api/vocab/import',
        { method: 'POST', body: fd },
      )
      toast.success(
        `词书导入成功：解析 ${res.total_parsed} 词，新增 ${res.imported_count} 词${
          res.skipped_invalid > 0 ? `（已自动过滤 ${res.skipped_invalid} 条无效行）` : ''
        }`,
      )
      window.dispatchEvent(new CustomEvent('jixiu:study-updated'))
      await refreshAll()
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '词书导入失败')
    } finally {
      e.target.value = ''
    }
  }

  const handleDeleteBySource = async (tag: string, count: number) => {
    if (!window.confirm(`确定清空来源为「${tag}」的全部 ${count} 个单词吗？此操作不可恢复。`)) return
    try {
      const res = await apiRequest<{ deleted_count: number }>(
        `/api/vocab/words/by-source?source_tag=${encodeURIComponent(tag)}`,
        { method: 'DELETE' },
      )
      toast.success(`已批量清空「${tag}」下的 ${res.deleted_count} 个单词`)
      if (filterSource === tag) setFilterSource('')
      window.dispatchEvent(new CustomEvent('jixiu:study-updated'))
      await refreshAll()
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '批量删除失败')
    }
  }

  const handleSaveGoal = async () => {
    try {
      await apiRequest('/api/vocab/daily-goal', {
        method: 'POST',
        body: JSON.stringify({ target_new: goalNew, target_review: goalReview }),
      })
      toast.success('今日背词监督目标已更新')
      window.dispatchEvent(new CustomEvent('jixiu:settings-updated'))
      await refreshAll()
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '保存目标失败')
    }
  }

  const handleGeneratePractice = async () => {
    if ((stats?.total_words ?? 0) < 2) {
      toast.warning('个人词库至少需要 2 个单词，可先点击一键导入内置高频词！')
      return
    }
    setPracticeBusy(true)
    setGradeResult(null)
    try {
      const res = await apiRequest<NonNullable<typeof practiceData>>('/api/vocab/practice/generate', {
        method: 'POST',
        body: JSON.stringify({ limit: 8 }),
      })
      setPracticeData(res)
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '生成微阅读失败')
    } finally {
      setPracticeBusy(false)
    }
  }

  const handleGradePractice = async () => {
    if (!practiceData || !userSentence.trim()) return
    setPracticeBusy(true)
    try {
      const res = await apiRequest<NonNullable<typeof gradeResult>>('/api/vocab/practice/grade', {
        method: 'POST',
        body: JSON.stringify({
          target_words: practiceData.target_words,
          prompt_text: practiceData.challenge_prompt,
          user_answer: userSentence,
        }),
      })
      setGradeResult(res)
      toast.success(`AI 批改完成，本次语境应用得分 ${res.score} 分！`)
      window.dispatchEvent(new CustomEvent('jixiu:study-updated'))
      await refreshAll()
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'AI 批改失败')
    } finally {
      setPracticeBusy(false)
    }
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-xl font-bold text-slate-900">英语单词量统计与监督中心</h2>
          <p className="text-xs text-slate-500">
            内置离线高频学术词典 {stats?.dict_total ?? 0} 词（零 AI 消耗）· 支持一键开背、FSRS 调度与资料划词溯源
          </p>
        </div>

        <div className="flex rounded-xl border border-slate-200 bg-white p-0.5 text-xs">
          <button
            onClick={() => setTab('review')}
            className={`rounded-lg px-3 py-1.5 font-medium ${
              tab === 'review' ? 'bg-slate-900 text-white' : 'text-slate-600'
            }`}
          >
            FSRS 背词 ({queue.items.length})
          </button>
          <button
            onClick={() => setTab('apply')}
            className={`rounded-lg px-3 py-1.5 font-medium ${
              tab === 'apply' ? 'bg-slate-900 text-white' : 'text-slate-600'
            }`}
          >
            AI 语境应用
          </button>
          <button
            onClick={() => setTab('list')}
            className={`rounded-lg px-3 py-1.5 font-medium ${
              tab === 'list' ? 'bg-slate-900 text-white' : 'text-slate-600'
            }`}
          >
            词库与导词 ({stats?.total_words ?? 0})
          </button>
        </div>
      </div>

      {materialFilter && (
        <div className="flex items-center justify-between rounded-xl border border-indigo-200 bg-indigo-50 px-4 py-2 text-xs text-indigo-900">
          <span className="flex items-center gap-1.5">
            <BookOpen className="h-3.5 w-3.5" />
            当前正在定向背诵「资料 #{materialFilter}」中划词收藏的专属生词
          </span>
          <button
            onClick={() => setSearchParams({}, { replace: true })}
            className="flex items-center gap-1 font-medium text-indigo-700 hover:underline"
          >
            <X className="h-3.5 w-3.5" />
            切回全部词库
          </button>
        </div>
      )}

      {/* 单词量统计与每日监督看板 */}
      {stats && (
        <div className="grid gap-4 lg:grid-cols-12">
          <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm lg:col-span-5">
            <div className="flex items-center justify-between">
              <span className="text-xs font-medium text-slate-500">今日监督打卡进度</span>
              <span className="flex items-center gap-1 rounded-full bg-orange-50 px-2.5 py-0.5 text-xs font-semibold text-orange-700">
                <Flame className="h-3.5 w-3.5" />
                连续 {stats.streak_days} 天
              </span>
            </div>

            <div className="mt-3 space-y-2.5 text-xs">
              <div>
                <div className="mb-1 flex justify-between">
                  <span>
                    新学单词：{stats.today.new_count} / {stats.today.target_new}
                  </span>
                  <span>应用练句：{stats.today.practice_count} 次</span>
                </div>
                <div className="h-2 overflow-hidden rounded-full bg-slate-100">
                  <div
                    className="h-full bg-brand-600"
                    style={{
                      width: `${Math.min(100, (stats.today.new_count / Math.max(1, stats.today.target_new)) * 100)}%`,
                    }}
                  />
                </div>
              </div>

              <div>
                <div className="mb-1 flex justify-between">
                  <span>
                    复习巩固：{stats.today.review_count} / {stats.today.target_review}
                  </span>
                  <span>当前到期：{stats.due_now} 词</span>
                </div>
                <div className="h-2 overflow-hidden rounded-full bg-slate-100">
                  <div
                    className="h-full bg-emerald-500"
                    style={{
                      width: `${Math.min(100, (stats.today.review_count / Math.max(1, stats.today.target_review)) * 100)}%`,
                    }}
                  />
                </div>
              </div>
            </div>

            <div className="mt-3 flex flex-wrap items-center gap-2 border-t border-slate-100 pt-3 text-xs">
              <span className="text-slate-500">目标：新学</span>
              <input
                type="number"
                value={goalNew}
                onChange={(e) => setGoalNew(Number(e.target.value))}
                className="w-14 rounded-lg border border-slate-200 px-2 py-1"
              />
              <span className="text-slate-500">复习</span>
              <input
                type="number"
                value={goalReview}
                onChange={(e) => setGoalReview(Number(e.target.value))}
                className="w-14 rounded-lg border border-slate-200 px-2 py-1"
              />
              <button
                onClick={handleSaveGoal}
                className="ml-auto rounded-lg bg-slate-900 px-2.5 py-1 text-white hover:bg-slate-800"
              >
                保存目标
              </button>
            </div>
          </div>

          <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm lg:col-span-7">
            <div className="mb-3 flex flex-wrap items-center justify-between gap-2 text-xs">
              <span className="font-medium text-slate-500">
                个人总词库：{stats.total_words} 词（掌握度分布与每日趋势）
              </span>
              <div className="flex gap-3">
                <span className="text-slate-500">未学 {stats.mastery_breakdown.new}</span>
                <span className="text-amber-600">初识 {stats.mastery_breakdown.learning}</span>
                <span className="text-brand-600">巩固 {stats.mastery_breakdown.review}</span>
                <span className="font-semibold text-emerald-600">熟词 {stats.mastery_breakdown.mastered}</span>
              </div>
            </div>

            <div className="flex h-24 items-end gap-1.5 border-b border-slate-100 pb-1">
              {stats.daily_history.length === 0 ? (
                <div className="w-full text-center text-xs text-slate-400">完成今天第一轮背词即可点亮趋势图</div>
              ) : (
                stats.daily_history.slice(-20).map((d) => {
                  const sum = d.new_count + d.review_count
                  const h = Math.max(8, Math.min(84, sum * 2))
                  return (
                    <div
                      key={d.log_date}
                      className="flex flex-1 flex-col items-center gap-1"
                      title={`${d.log_date}: 新学${d.new_count} / 复习${d.review_count}`}
                    >
                      <div className="w-full rounded-t bg-brand-500/80" style={{ height: `${h}px` }} />
                      <span className="text-[9px] text-slate-400">{d.log_date.slice(8)}</span>
                    </div>
                  )
                })
              )}
            </div>
          </div>
        </div>
      )}

      {/* Tab 1: FSRS 背词 */}
      {tab === 'review' && (
        <div className="mx-auto max-w-2xl rounded-2xl border border-slate-200 bg-white p-6 shadow-sm sm:p-8">
          {!currentCard ? (
            <div className="py-8 text-center">
              <CheckCircle2 className="mx-auto mb-3 h-10 w-10 text-emerald-500" />
              <h3 className="text-base font-bold text-slate-900">
                {stats && stats.total_words === 0
                  ? '你的个人词库还没有词，一键导入内置高频词即可开背！'
                  : '当前队列待学与到期单词已全部清零！'}
              </h3>
              <p className="mt-1.5 text-xs text-slate-500">
                内置离线词典已收录 {stats?.dict_total ?? 1900} 个考研 / CET4 / CET6 高频学术核心词，支持直接按批导入开背。
              </p>
              <div className="mt-5 flex flex-wrap items-center justify-center gap-2">
                <button
                  onClick={() => handleSeedFromDict('', 100)}
                  disabled={seeding}
                  className="inline-flex items-center gap-1.5 rounded-xl bg-brand-600 px-4 py-2 text-xs font-medium text-white shadow-sm hover:bg-brand-700 disabled:opacity-50"
                >
                  <Sparkles className="h-3.5 w-3.5" />
                  {seeding ? '正在导入…' : '一键导入 100 个内置考研/四六级高频词'}
                </button>
                <button
                  onClick={() => setTab('list')}
                  className="rounded-xl border border-slate-200 px-4 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50"
                >
                  自选考纲或导入 CSV
                </button>
              </div>
            </div>
          ) : (
            <div className="text-center">
              <div className="mb-2 flex flex-wrap items-center justify-center gap-2 text-xs text-slate-400">
                <span className="rounded bg-slate-100 px-2 py-0.5 text-slate-600">{currentCard.source_tag}</span>
                {currentCard.material_id && (
                  <button
                    onClick={() => navigate(`/library?material=${currentCard.material_id}`)}
                    className="inline-flex items-center gap-1 rounded bg-indigo-50 px-2 py-0.5 text-indigo-700 hover:bg-indigo-100"
                    title="回到原文语境查看该词"
                  >
                    <ExternalLink className="h-3 w-3" />
                    源自：{currentCard.material_title || `资料 #${currentCard.material_id}`}
                  </button>
                )}
                <span>队列剩余 {queue.items.length} 词</span>
              </div>

              <div className="my-6 flex items-center justify-center gap-3">
                <span className="text-3xl font-bold tracking-tight text-slate-900 sm:text-4xl">
                  {currentCard.word}
                </span>
                <button
                  onClick={() => speakWord(currentCard.word)}
                  className="rounded-full bg-brand-50 p-2 text-brand-600 hover:bg-brand-100"
                  title="朗读单词 (快捷键 R)"
                >
                  <Volume2 className="h-5 w-5" />
                </button>
              </div>
              {currentCard.phonetic && <p className="text-sm text-slate-500">{currentCard.phonetic}</p>}

              {!showMeaning ? (
                <div className="mt-8 space-y-2">
                  <button
                    onClick={() => setShowMeaning(true)}
                    className="rounded-xl bg-slate-900 px-8 py-2.5 text-sm font-medium text-white hover:bg-slate-800"
                  >
                    查看释义与例句
                  </button>
                  <p className="text-[11px] text-slate-400">桌面端快捷键：空格翻面 · R 朗读 · 数字 1-4 打分</p>
                </div>
              ) : (
                <div className="mt-6 space-y-6">
                  <div className="rounded-xl bg-slate-50 p-4 text-left text-sm">
                    <p className="font-semibold text-slate-900">{currentCard.meaning}</p>
                    {currentCard.example_en && (
                      <p className="mt-2 text-xs text-slate-600">
                        {currentCard.example_en}
                        {currentCard.example_zh ? ` —— ${currentCard.example_zh}` : ''}
                      </p>
                    )}
                  </div>

                  <div className="grid grid-cols-2 gap-2 text-xs font-medium sm:grid-cols-4">
                    <button
                      onClick={() => handleRateCard(1)}
                      className="rounded-xl border border-rose-200 bg-rose-50 py-2.5 text-rose-700 hover:bg-rose-100"
                    >
                      1. 忘记重来
                      <div className="mt-0.5 text-[10px] opacity-75">很快再现</div>
                    </button>
                    <button
                      onClick={() => handleRateCard(2)}
                      className="rounded-xl border border-amber-200 bg-amber-50 py-2.5 text-amber-700 hover:bg-amber-100"
                    >
                      2. 模糊困难
                      <div className="mt-0.5 text-[10px] opacity-75">短间隔巩固</div>
                    </button>
                    <button
                      onClick={() => handleRateCard(3)}
                      className="rounded-xl border border-brand-200 bg-brand-50 py-2.5 text-brand-700 hover:bg-brand-100"
                    >
                      3. 记得良好
                      <div className="mt-0.5 text-[10px] opacity-75">正常延后</div>
                    </button>
                    <button
                      onClick={() => handleRateCard(4)}
                      className="rounded-xl border border-emerald-200 bg-emerald-50 py-2.5 text-emerald-700 hover:bg-emerald-100"
                    >
                      4. 秒记熟练
                      <div className="mt-0.5 text-[10px] opacity-75">长周期记忆</div>
                    </button>
                  </div>
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {/* Tab 2: AI 语境应用 */}
      {tab === 'apply' && (
        <div className="rounded-2xl border border-slate-200 bg-white p-6 shadow-sm">
          <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="text-base font-bold text-slate-900">AI 微阅读与造句实战应用</h3>
              <p className="text-xs text-slate-500">
                抽取你近期生词编成考研难度短文，并由 AI 批改你的英文造句搭配与语法
              </p>
            </div>
            <button
              onClick={handleGeneratePractice}
              disabled={practiceBusy || (stats?.total_words ?? 0) < 2}
              className="flex items-center gap-1.5 rounded-xl bg-brand-600 px-4 py-2 text-xs font-medium text-white hover:bg-brand-700 disabled:opacity-50"
            >
              <Sparkles className="h-4 w-4" />
              {practiceBusy ? 'AI 生成中…' : '生成今日单词应用挑战'}
            </button>
          </div>

          {(stats?.total_words ?? 0) < 2 && (
            <div className="rounded-xl border border-amber-200 bg-amber-50 p-5 text-center text-xs text-amber-900">
              <p className="font-semibold">个人词库目前不足 2 个单词，暂无法生成语境挑战</p>
              <p className="mt-1 text-amber-700">先从内置高频词库一键导入一批单词，马上即可开始微阅读与 AI 造句！</p>
              <button
                onClick={() => handleSeedFromDict('', 50)}
                disabled={seeding}
                className="mt-3 rounded-xl bg-brand-600 px-4 py-2 font-medium text-white hover:bg-brand-700"
              >
                {seeding ? '正在导入…' : '一键导入 50 个考研高频词'}
              </button>
            </div>
          )}

          {practiceData && (
            <div className="grid gap-6 lg:grid-cols-2">
              <div className="space-y-3 rounded-xl bg-slate-50 p-4 text-sm">
                <div className="flex items-center justify-between">
                  <span className="font-semibold text-slate-900">语境微阅读</span>
                  <button
                    onClick={() => speakWord(practiceData.passage_en)}
                    className="flex items-center gap-1 text-xs text-brand-600 hover:underline"
                  >
                    <Volume2 className="h-3.5 w-3.5" />
                    朗读短文
                  </button>
                </div>
                <p className="leading-relaxed text-slate-800">{practiceData.passage_en}</p>
                <p className="border-t border-slate-200 pt-2 text-xs leading-relaxed text-slate-600">
                  {practiceData.passage_zh}
                </p>
              </div>

              <div className="space-y-3">
                <div className="rounded-xl border border-indigo-100 bg-indigo-50/70 p-3 text-xs text-indigo-900">
                  <p className="font-semibold">应用挑战任务：</p>
                  <p className="mt-1">{practiceData.challenge_prompt}</p>
                </div>
                <textarea
                  rows={4}
                  value={userSentence}
                  onChange={(e) => setUserSentence(e.target.value)}
                  placeholder="在这里用目标词汇写出你的英文句子或翻译…"
                  className="w-full rounded-xl border border-slate-200 px-3 py-2 text-sm"
                />
                <button
                  onClick={handleGradePractice}
                  disabled={practiceBusy || !userSentence.trim()}
                  className="w-full rounded-xl bg-slate-900 py-2 text-xs font-medium text-white hover:bg-slate-800 disabled:opacity-40"
                >
                  提交 AI 批改并记录今日应用打卡
                </button>

                {gradeResult && (
                  <div className="space-y-1.5 rounded-xl border border-emerald-200 bg-emerald-50 p-4 text-xs">
                    <div className="font-bold text-emerald-900">得分：{gradeResult.score} / 100</div>
                    <p className="text-slate-700">点评：{gradeResult.feedback}</p>
                    <p className="text-emerald-800">地道表达参考：{gradeResult.better_version}</p>
                  </div>
                )}
              </div>
            </div>
          )}
        </div>
      )}

      {/* Tab 3: 词库查词、内置词书一键导入与管理 */}
      {tab === 'list' && (
        <div className="grid gap-6 lg:grid-cols-12">
          <div className="space-y-4 lg:col-span-4">
            {/* 一键导入内置高频词书 */}
            <div className="rounded-2xl border border-brand-200 bg-brand-50/40 p-4 shadow-sm">
              <div className="mb-1 flex items-center gap-1.5">
                <Sparkles className="h-4 w-4 text-brand-600" />
                <h4 className="text-sm font-bold text-slate-900">一键导入内置考研/四六级高频词</h4>
              </div>
              <p className="mb-3 text-xs text-slate-600">
                内置离线词典共 {stats?.dict_total ?? 0} 个高频核心词，全部自带音标与精准中文释义。
              </p>
              <div className="space-y-2 text-xs">
                <div className="grid grid-cols-2 gap-2">
                  <select
                    value={seedTag}
                    onChange={(e) => setSeedTag(e.target.value)}
                    className="rounded-xl border border-slate-200 bg-white px-2.5 py-2"
                  >
                    <option value="">全部高频学术词</option>
                    <option value="CET4">考研 / CET4 核心</option>
                    <option value="CET6">考研 / CET6 进阶</option>
                  </select>
                  <select
                    value={seedLimit}
                    onChange={(e) => setSeedLimit(Number(e.target.value))}
                    className="rounded-xl border border-slate-200 bg-white px-2.5 py-2"
                  >
                    <option value={50}>导入 50 词</option>
                    <option value={100}>导入 100 词</option>
                    <option value={300}>导入 300 词</option>
                    <option value={1000}>导入 1000 词</option>
                    <option value={2000}>导入全部词库</option>
                  </select>
                </div>
                <button
                  type="button"
                  disabled={seeding}
                  onClick={() => handleSeedFromDict()}
                  className="flex w-full items-center justify-center gap-1.5 rounded-xl bg-brand-600 py-2 font-medium text-white hover:bg-brand-700 disabled:opacity-50"
                >
                  <Plus className="h-3.5 w-3.5" />
                  {seeding ? '正在导入词库…' : '一键加入我的背词计划'}
                </button>
              </div>
            </div>

            <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
              <h4 className="mb-2 text-sm font-semibold text-slate-900">添加单个生词（自动查离线词典）</h4>
              <form onSubmit={handleAddWord} className="space-y-2">
                <input
                  value={newWord}
                  onChange={(e) => setNewWord(e.target.value)}
                  placeholder="英文单词，如 paradigm"
                  className="w-full rounded-xl border border-slate-200 px-3 py-2 text-xs"
                />
                <input
                  value={newMeaning}
                  onChange={(e) => setNewMeaning(e.target.value)}
                  placeholder="释义（若内置词典已收录可留空自动补全）"
                  className="w-full rounded-xl border border-slate-200 px-3 py-2 text-xs"
                />
                <input
                  value={newTag}
                  onChange={(e) => setNewTag(e.target.value)}
                  placeholder="词书/来源标签，如 我的生词本"
                  className="w-full rounded-xl border border-slate-200 px-3 py-2 text-xs"
                />
                <button
                  type="submit"
                  className="flex w-full items-center justify-center gap-1 rounded-xl bg-slate-900 py-2 text-xs font-medium text-white hover:bg-slate-800"
                >
                  <Plus className="h-3.5 w-3.5" />
                  加入个人词库
                </button>
              </form>
            </div>

            <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
              <div className="mb-1 flex items-center justify-between">
                <h4 className="text-sm font-semibold text-slate-900">导入 CSV / TXT 纯文本词书</h4>
                <button
                  type="button"
                  onClick={() => downloadFileWithAuth('/api/vocab/template.csv', 'vocab-template.csv')}
                  className="flex items-center gap-1 text-[11px] font-medium text-brand-600 hover:underline"
                >
                  <Download className="h-3 w-3" />
                  下载 CSV 模板
                </button>
              </div>
              <p className="mb-3 text-xs text-slate-500">
                仅限 `.csv` 或 `.txt` 纯文本词表（会自动校验拦截误传的 PPT/PDF 二进制文件，防污染词库）。
              </p>
              <label className="flex cursor-pointer items-center justify-center gap-1.5 rounded-xl border border-dashed border-slate-300 py-3 text-xs font-medium text-slate-700 hover:border-brand-400 hover:bg-brand-50/40">
                <Upload className="h-4 w-4" />
                选择 .csv / .txt 词书文件
                <input type="file" accept=".csv,.txt" onChange={handleImportVocab} className="hidden" />
              </label>
            </div>

            {/* 按来源标签批量管理词书 */}
            {sourceCounts.length > 0 && (
              <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
                <h4 className="mb-2 text-sm font-semibold text-slate-900">词书来源管理（支持批量清空）</h4>
                <div className="space-y-1.5 text-xs">
                  {sourceCounts.map((sc) => (
                    <div
                      key={sc.source_tag}
                      className="flex items-center justify-between rounded-lg bg-slate-50 px-3 py-1.5"
                    >
                      <button
                        onClick={() => {
                          setFilterSource(filterSource === sc.source_tag ? '' : sc.source_tag)
                          setPageOffset(0)
                        }}
                        className={`truncate text-left font-medium ${
                          filterSource === sc.source_tag ? 'text-brand-700 underline' : 'text-slate-700'
                        }`}
                      >
                        {sc.source_tag} ({sc.count})
                      </button>
                      <button
                        onClick={() => handleDeleteBySource(sc.source_tag, sc.count)}
                        className="ml-2 shrink-0 text-[11px] text-rose-600 hover:underline"
                      >
                        批量清空
                      </button>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>

          <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm lg:col-span-8">
            <div className="mb-3 flex flex-wrap gap-2">
              <div className="relative min-w-[200px] flex-1">
                <Search className="absolute left-3 top-2.5 h-4 w-4 text-slate-400" />
                <input
                  value={searchQ}
                  onChange={(e) => handleLookupDict(e.target.value)}
                  placeholder="输入英文检索个人词库或即时查阅本地 1900+ 词典…"
                  className="w-full rounded-xl border border-slate-200 bg-slate-50 py-2 pl-9 pr-3 text-xs focus:border-brand-500 focus:outline-none"
                />
              </div>
              <select
                value={filterMastery}
                onChange={(e) => {
                  setFilterMastery(e.target.value)
                  setPageOffset(0)
                }}
                className="rounded-xl border border-slate-200 px-3 py-2 text-xs"
              >
                <option value="">全部掌握度</option>
                <option value="new">未学</option>
                <option value="learning">初识</option>
                <option value="review">巩固</option>
                <option value="mastered">熟词</option>
              </select>
            </div>

            {dictResult && (
              <div className="mb-3 flex items-center justify-between rounded-xl border border-indigo-200 bg-indigo-50 px-3 py-2 text-xs">
                <div>
                  <span className="font-bold text-indigo-900">离线词典命中：{dictResult.word}</span>{' '}
                  <span className="text-indigo-700">{dictResult.phonetic}</span> — {dictResult.meaning}
                </div>
                <button
                  onClick={async () => {
                    await apiRequest('/api/vocab/words', {
                      method: 'POST',
                      body: JSON.stringify({ word: dictResult.word, source_tag: '词典快查' }),
                    })
                    toast.success(`已添加 ${dictResult.word}`)
                    refreshAll()
                  }}
                  className="shrink-0 rounded-lg bg-indigo-600 px-2.5 py-1 text-white"
                >
                  + 加入学习
                </button>
              </div>
            )}

            <div className="max-h-[460px] divide-y divide-slate-100 overflow-y-auto">
              {wordsList.length === 0 ? (
                <p className="py-12 text-center text-xs text-slate-400">
                  暂无符合条件的单词，可在左侧一键导入内置高频词书或手动添加
                </p>
              ) : (
                wordsList.map((w) => (
                  <div key={w.id} className="flex items-center justify-between py-2.5 text-xs">
                    <div className="min-w-0 flex-1 pr-3">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-bold text-slate-900">{w.word}</span>
                        <span className="text-slate-400">{w.phonetic}</span>
                        <button onClick={() => speakWord(w.word)} className="text-slate-400 hover:text-brand-600">
                          <Volume2 className="h-3.5 w-3.5" />
                        </button>
                        <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[10px] text-slate-600">
                          {MASTERY_LABELS[w.mastery_level] || w.mastery_level}
                        </span>
                        <span className="rounded bg-brand-50 px-1.5 py-0.5 text-[10px] text-brand-700">
                          {w.source_tag}
                        </span>
                        {w.material_id && (
                          <button
                            onClick={() => navigate(`/library?material=${w.material_id}`)}
                            className="inline-flex items-center gap-0.5 text-[10px] text-indigo-600 hover:underline"
                          >
                            <ExternalLink className="h-2.5 w-2.5" />
                            {w.material_title || '查看原文'}
                          </button>
                        )}
                      </div>
                      <p className="mt-0.5 truncate text-slate-600">{w.meaning}</p>
                    </div>
                    <button
                      onClick={async () => {
                        await apiRequest(`/api/vocab/words/${w.id}`, { method: 'DELETE' })
                        toast.info(`已删除「${w.word}」`)
                        refreshAll()
                      }}
                      className="rounded p-1.5 text-slate-400 hover:bg-rose-50 hover:text-rose-600"
                      title="删除单词"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                ))
              )}
            </div>

            {wordsTotal > pageSize && (
              <div className="mt-3 flex items-center justify-between border-t border-slate-100 pt-3 text-xs text-slate-500">
                <span>
                  共 {wordsTotal} 词 · 第 {Math.floor(pageOffset / pageSize) + 1} /{' '}
                  {Math.ceil(wordsTotal / pageSize)} 页
                </span>
                <div className="flex gap-2">
                  <button
                    disabled={pageOffset === 0}
                    onClick={() => setPageOffset((p) => Math.max(0, p - pageSize))}
                    className="inline-flex items-center gap-1 rounded-lg border border-slate-200 px-2.5 py-1 disabled:opacity-40"
                  >
                    <ChevronLeft className="h-3.5 w-3.5" />
                    上一页
                  </button>
                  <button
                    disabled={pageOffset + pageSize >= wordsTotal}
                    onClick={() => setPageOffset((p) => p + pageSize)}
                    className="inline-flex items-center gap-1 rounded-lg border border-slate-200 px-2.5 py-1 disabled:opacity-40"
                  >
                    下一页
                    <ChevronRight className="h-3.5 w-3.5" />
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  )
}
