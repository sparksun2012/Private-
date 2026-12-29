import React, { useCallback, useEffect, useState } from 'react'
import {
  CheckCircle2,
  Download,
  Flame,
  Plus,
  Search,
  Sparkles,
  Trash2,
  Upload,
  Volume2,
} from 'lucide-react'
import { apiRequest, downloadFileWithAuth, VocabWord } from '../api/client'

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

export function VocabPage() {
  const [tab, setTab] = useState<'review' | 'apply' | 'list'>('review')
  const [stats, setStats] = useState<VocabStats | null>(null)
  const [queue, setQueue] = useState<{ items: VocabWord[]; isNewMap: Record<number, boolean> }>({
    items: [],
    isNewMap: {},
  })
  const [showMeaning, setShowMeaning] = useState(false)
  const [wordsList, setWordsList] = useState<VocabWord[]>([])
  const [searchQ, setSearchQ] = useState('')
  const [dictResult, setDictResult] = useState<{ word: string; phonetic: string; meaning: string } | null>(null)

  // 手动添加单词
  const [newWord, setNewWord] = useState('')
  const [newMeaning, setNewMeaning] = useState('')
  const [newTag, setNewTag] = useState('考研核心')
  const [msg, setMsg] = useState('')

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
    const [st, qRes, wRes] = await Promise.all([
      apiRequest<VocabStats>('/api/vocab/stats'),
      apiRequest<{ due_items: VocabWord[]; new_items: VocabWord[] }>('/api/vocab/review-queue'),
      apiRequest<{ items: VocabWord[] }>(`/api/vocab/words?q=${encodeURIComponent(searchQ)}`),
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
  }, [searchQ])

  useEffect(() => {
    refreshAll().catch(() => {})
  }, [refreshAll])

  const currentCard = queue.items[0] || null

  const handleRateCard = async (rating: number) => {
    if (!currentCard) return
    await apiRequest(`/api/vocab/words/${currentCard.id}/review`, {
      method: 'POST',
      body: JSON.stringify({
        rating,
        is_new_today: Boolean(queue.isNewMap[currentCard.id]),
      }),
    })
    setShowMeaning(false)
    await refreshAll()
  }

  const handleAddWord = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!newWord.trim()) return
    const res = await apiRequest<{ item: VocabWord }>('/api/vocab/words', {
      method: 'POST',
      body: JSON.stringify({
        word: newWord.trim(),
        meaning: newMeaning.trim(),
        source_tag: newTag.trim() || '手动添加',
      }),
    })
    setMsg(`已加入单词「${res.item.word}」：${res.item.meaning}`)
    setNewWord('')
    setNewMeaning('')
    await refreshAll()
  }

  const handleLookupDict = async (val: string) => {
    setSearchQ(val)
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
    const fd = new FormData()
    fd.append('file', file)
    fd.append('source_tag', newTag.trim() || '导入词书')
    const res = await apiRequest<{ imported_count: number; total_parsed: number }>('/api/vocab/import', {
      method: 'POST',
      body: fd,
    })
    setMsg(`词书导入完成：解析 ${res.total_parsed} 词，新增入库 ${res.imported_count} 词！`)
    e.target.value = ''
    await refreshAll()
  }

  const handleSaveGoal = async () => {
    await apiRequest('/api/vocab/daily-goal', {
      method: 'POST',
      body: JSON.stringify({ target_new: goalNew, target_review: goalReview }),
    })
    setMsg('今日背词监督目标已更新')
    await refreshAll()
  }

  const handleGeneratePractice = async () => {
    setPracticeBusy(true)
    setGradeResult(null)
    setMsg('')
    try {
      const res = await apiRequest<NonNullable<typeof practiceData>>('/api/vocab/practice/generate', {
        method: 'POST',
        body: JSON.stringify({ limit: 8 }),
      })
      setPracticeData(res)
    } catch (err) {
      setMsg(err instanceof Error ? err.message : '生成微阅读失败')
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
      await refreshAll()
    } catch (err) {
      setMsg(err instanceof Error ? err.message : 'AI 批改失败')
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
            内置离线词典 {stats?.dict_total ?? 0} 词（查词零消耗）· FSRS 记忆调度 + AI 语境造句应用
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
            AI 语境应用检验
          </button>
          <button
            onClick={() => setTab('list')}
            className={`rounded-lg px-3 py-1.5 font-medium ${
              tab === 'list' ? 'bg-slate-900 text-white' : 'text-slate-600'
            }`}
          >
            词库查词与导入
          </button>
        </div>
      </div>

      {msg && (
        <div className="rounded-xl border border-brand-200 bg-brand-50 px-4 py-2 text-xs text-brand-800">
          {msg}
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
                  <span>新学单词：{stats.today.new_count} / {stats.today.target_new}</span>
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
                  <span>复习巩固：{stats.today.review_count} / {stats.today.target_review}</span>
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

            <div className="mt-3 flex items-center gap-2 border-t border-slate-100 pt-3 text-xs">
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
            <div className="mb-3 flex items-center justify-between text-xs">
              <span className="font-medium text-slate-500">
                总词汇量：{stats.total_words} 词（掌握度分布与每日记录趋势）
              </span>
              <div className="flex gap-3">
                <span className="text-slate-500">未学 {stats.mastery_breakdown.new}</span>
                <span className="text-amber-600">初识 {stats.mastery_breakdown.learning}</span>
                <span className="text-brand-600">巩固 {stats.mastery_breakdown.review}</span>
                <span className="text-emerald-600 font-semibold">熟词 {stats.mastery_breakdown.mastered}</span>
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
                    <div key={d.log_date} className="flex flex-1 flex-col items-center gap-1" title={`${d.log_date}: 新学${d.new_count} / 复习${d.review_count}`}>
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
        <div className="mx-auto max-w-2xl rounded-2xl border border-slate-200 bg-white p-8 shadow-sm">
          {!currentCard ? (
            <div className="py-10 text-center">
              <CheckCircle2 className="mx-auto mb-3 h-10 w-10 text-emerald-500" />
              <h3 className="text-base font-bold text-slate-900">今日待学与到期单词已全部清零！</h3>
              <p className="mt-1 text-xs text-slate-500">
                可去「AI 语境应用检验」做造句练手，或在「词库查词与导入」添加新词书。
              </p>
            </div>
          ) : (
            <div className="text-center">
              <div className="mb-2 flex items-center justify-center gap-2 text-xs text-slate-400">
                <span className="rounded bg-slate-100 px-2 py-0.5">{currentCard.source_tag}</span>
                <span>队列剩余 {queue.items.length} 词</span>
              </div>

              <div className="my-6 flex items-center justify-center gap-3">
                <span className="text-4xl font-bold tracking-tight text-slate-900">
                  {currentCard.word}
                </span>
                <button
                  onClick={() => speakWord(currentCard.word)}
                  className="rounded-full bg-brand-50 p-2 text-brand-600 hover:bg-brand-100"
                  title="朗读单词"
                >
                  <Volume2 className="h-5 w-5" />
                </button>
              </div>
              {currentCard.phonetic && (
                <p className="text-sm text-slate-500">{currentCard.phonetic}</p>
              )}

              {!showMeaning ? (
                <button
                  onClick={() => setShowMeaning(true)}
                  className="mt-8 rounded-xl bg-slate-900 px-8 py-2.5 text-sm font-medium text-white hover:bg-slate-800"
                >
                  点击查看释义与例句
                </button>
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

                  <div className="grid grid-cols-4 gap-2 text-xs font-medium">
                    <button
                      onClick={() => handleRateCard(1)}
                      className="rounded-xl border border-rose-200 bg-rose-50 py-2.5 text-rose-700 hover:bg-rose-100"
                    >
                      1. 忘记重来
                    </button>
                    <button
                      onClick={() => handleRateCard(2)}
                      className="rounded-xl border border-amber-200 bg-amber-50 py-2.5 text-amber-700 hover:bg-amber-100"
                    >
                      2. 模糊困难
                    </button>
                    <button
                      onClick={() => handleRateCard(3)}
                      className="rounded-xl border border-brand-200 bg-brand-50 py-2.5 text-brand-700 hover:bg-brand-100"
                    >
                      3. 记得良好
                    </button>
                    <button
                      onClick={() => handleRateCard(4)}
                      className="rounded-xl border border-emerald-200 bg-emerald-50 py-2.5 text-emerald-700 hover:bg-emerald-100"
                    >
                      4. 秒记熟练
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
                拒绝死记硬背！抽取你近期生词编成考研难度短文，并由 AI 批改你的英文造句搭配
              </p>
            </div>
            <button
              onClick={handleGeneratePractice}
              disabled={practiceBusy}
              className="flex items-center gap-1.5 rounded-xl bg-brand-600 px-4 py-2 text-xs font-medium text-white hover:bg-brand-700 disabled:opacity-50"
            >
              <Sparkles className="h-4 w-4" />
              {practiceBusy ? 'AI 生成中…' : '生成今日单词应用挑战'}
            </button>
          </div>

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

      {/* Tab 3: 词库查词与导入 */}
      {tab === 'list' && (
        <div className="grid gap-6 lg:grid-cols-12">
          <div className="space-y-4 lg:col-span-4">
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
                  placeholder="词书/来源标签，如 考研5500"
                  className="w-full rounded-xl border border-slate-200 px-3 py-2 text-xs"
                />
                <button
                  type="submit"
                  className="flex w-full items-center justify-center gap-1 rounded-xl bg-brand-600 py-2 text-xs font-medium text-white hover:bg-brand-700"
                >
                  <Plus className="h-3.5 w-3.5" />
                  加入个人词库
                </button>
              </form>
            </div>

            <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
              <div className="mb-1 flex items-center justify-between">
                <h4 className="text-sm font-semibold text-slate-900">批量导入 CSV / TXT 词书</h4>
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
                支持 `word,meaning` 表头 CSV 或每行一个单词的 TXT（会自动用内置词典补全释义）
              </p>
              <label className="flex cursor-pointer items-center justify-center gap-1.5 rounded-xl border border-dashed border-slate-300 py-3 text-xs font-medium text-slate-700 hover:border-brand-400 hover:bg-brand-50/40">
                <Upload className="h-4 w-4" />
                选择词书文件导入
                <input type="file" accept=".csv,.txt" onChange={handleImportVocab} className="hidden" />
              </label>
            </div>
          </div>

          <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm lg:col-span-8">
            <div className="relative mb-3">
              <Search className="absolute left-3 top-2.5 h-4 w-4 text-slate-400" />
              <input
                value={searchQ}
                onChange={(e) => handleLookupDict(e.target.value)}
                placeholder="输入英文检索个人词库或即时查阅本地词典…"
                className="w-full rounded-xl border border-slate-200 bg-slate-50 py-2 pl-9 pr-3 text-xs focus:border-brand-500 focus:outline-none"
              />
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
                    setMsg(`已添加 ${dictResult.word}`)
                    refreshAll()
                  }}
                  className="rounded-lg bg-indigo-600 px-2.5 py-1 text-white"
                >
                  + 加入学习
                </button>
              </div>
            )}

            <div className="max-h-[420px] divide-y divide-slate-100 overflow-y-auto">
              {wordsList.map((w) => (
                <div key={w.id} className="flex items-center justify-between py-2.5 text-xs">
                  <div className="min-w-0 flex-1 pr-3">
                    <div className="flex items-center gap-2">
                      <span className="font-bold text-slate-900">{w.word}</span>
                      <span className="text-slate-400">{w.phonetic}</span>
                      <button onClick={() => speakWord(w.word)} className="text-slate-400 hover:text-brand-600">
                        <Volume2 className="h-3.5 w-3.5" />
                      </button>
                      <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[10px] text-slate-500">
                        {w.mastery_level}
                      </span>
                    </div>
                    <p className="mt-0.5 truncate text-slate-600">{w.meaning}</p>
                  </div>
                  <button
                    onClick={async () => {
                      await apiRequest(`/api/vocab/words/${w.id}`, { method: 'DELETE' })
                      refreshAll()
                    }}
                    className="rounded p-1 text-slate-400 hover:text-rose-600"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
