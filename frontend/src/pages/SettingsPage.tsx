import React, { useEffect, useState } from 'react'
import {
  Bot,
  Check,
  Download,
  HardDrive,
  Link as LinkIcon,
  Music,
  Palette,
  Play,
  Plus,
  RotateCw,
  Shield,
  Target,
  Trash2,
  Upload,
} from 'lucide-react'
import { AIPreset, AIProviderItem, apiRequest, AppSettings, downloadFileWithAuth } from '../api/client'
import { ThemeSwitcher } from '../components/ThemeSwitcher'
import { useMusic } from '../contexts/MusicContext'
import { useToast } from '../contexts/ToastContext'

export function SettingsPage() {
  const { playlists, refreshPlaylists, playTrack, setPlaylistRole } = useMusic()
  const toast = useToast()

  // 学习督促与番茄钟目标设置
  const [goalTitle, setGoalTitle] = useState('个人自主学习与备考冲刺')
  const [goalDeadline, setGoalDeadline] = useState('')
  const [vocabTargetNew, setVocabTargetNew] = useState(20)
  const [vocabTargetReview, setVocabTargetReview] = useState(40)
  const [dailyFocusMin, setDailyFocusMin] = useState(50)
  const [dailyQuestionTarget, setDailyQuestionTarget] = useState(10)
  const [pomoFocusMin, setPomoFocusMin] = useState(25)
  const [pomoBreakMin, setPomoBreakMin] = useState(5)
  const [savingGoals, setSavingGoals] = useState(false)

  // AI 模型状态
  const [presets, setPresets] = useState<AIPreset[]>([])
  const [providers, setProviders] = useState<AIProviderItem[]>([])
  const [name, setName] = useState('')
  const [providerType, setProviderType] = useState<'openai_compat' | 'gemini' | 'ollama'>('openai_compat')
  const [baseUrl, setBaseUrl] = useState('')
  const [apiKey, setApiKey] = useState('')
  const [modelName, setModelName] = useState('')
  const [sceneTags, setSceneTags] = useState<string[]>(['general', 'vocab', 'exam', 'outline'])
  const [isDefault, setIsDefault] = useState(true)
  const [editingId, setEditingId] = useState<number | null>(null)
  const [testingId, setTestingId] = useState<number | null>(null)

  // 歌单管理状态
  const [plName, setPlName] = useState('')
  const [selectedPlId, setSelectedPlId] = useState<number | null>(null)
  const [streamTitle, setStreamTitle] = useState('')
  const [streamUrl, setStreamUrl] = useState('')

  // 安全口令修改
  const [oldPwd, setOldPwd] = useState('')
  const [newPwd, setNewPwd] = useState('')
  const [backupInfo, setBackupInfo] = useState<{
    db_bytes: number
    materials_bytes: number
    music_bytes: number
  } | null>(null)
  const [backupWithMusic, setBackupWithMusic] = useState(false)
  const [backingUp, setBackingUp] = useState(false)

  const loadAiData = async () => {
    const [pRes, listRes] = await Promise.all([
      apiRequest<{ presets: AIPreset[] }>('/api/ai/presets'),
      apiRequest<{ items: AIProviderItem[] }>('/api/ai/providers'),
    ])
    setPresets(pRes.presets)
    setProviders(listRes.items)
  }

  useEffect(() => {
    loadAiData().catch(() => {})
    apiRequest<AppSettings>('/api/settings')
      .then((cfg) => {
        setGoalTitle(cfg.goal_title)
        setGoalDeadline(cfg.goal_deadline)
        setVocabTargetNew(cfg.vocab_target_new)
        setVocabTargetReview(cfg.vocab_target_review)
        setDailyFocusMin(cfg.daily_focus_target_min)
        setDailyQuestionTarget(cfg.daily_question_target)
        setPomoFocusMin(cfg.pomodoro_focus_min)
        setPomoBreakMin(cfg.pomodoro_break_min)
      })
      .catch(() => {})
    apiRequest<{ db_bytes: number; materials_bytes: number; music_bytes: number }>('/api/backup/info')
      .then(setBackupInfo)
      .catch(() => {})
  }, [])

  useEffect(() => {
    if (playlists.length > 0 && selectedPlId === null) {
      setSelectedPlId(playlists[0].id)
    }
  }, [playlists, selectedPlId])

  const handleSaveStudyGoals = async (e: React.FormEvent) => {
    e.preventDefault()
    setSavingGoals(true)
    try {
      await apiRequest('/api/settings', {
        method: 'PUT',
        body: JSON.stringify({
          goal_title: goalTitle.trim() || '个人自主学习与备考冲刺',
          goal_deadline: goalDeadline.trim(),
          vocab_target_new: vocabTargetNew,
          vocab_target_review: vocabTargetReview,
          daily_focus_target_min: dailyFocusMin,
          daily_question_target: dailyQuestionTarget,
          pomodoro_focus_min: pomoFocusMin,
          pomodoro_break_min: pomoBreakMin,
        }),
      })
      window.dispatchEvent(new CustomEvent('jixiu:settings-updated'))
      toast.success('学习督促目标与番茄钟时长已保存并实时生效！')
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '保存设置失败')
    } finally {
      setSavingGoals(false)
    }
  }

  const applyPreset = (p: AIPreset) => {
    setEditingId(null)
    setName(p.name)
    setProviderType(p.provider_type)
    setBaseUrl(p.base_url)
    setModelName(p.model_name)
    setSceneTags(p.scene_tags)
    toast.info(`已填入「${p.name}」配置模板：${p.notes}`)
  }

  const startEditProvider = (p: AIProviderItem) => {
    setEditingId(p.id)
    setName(p.name)
    setProviderType(p.provider_type)
    setBaseUrl(p.base_url)
    setModelName(p.model_name)
    setSceneTags(p.scene_tags)
    setIsDefault(p.is_default)
    setApiKey('')
    toast.info(`正在编辑「${p.name}」：若不更换密钥，API Key 留空即可保留原有加密密钥`)
  }

  const handleCreateProvider = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!name.trim() || !baseUrl.trim() || !modelName.trim()) {
      toast.warning('请填写完整的配置名称、Base URL 与模型名称')
      return
    }
    try {
      const payload: Record<string, unknown> = {
        name,
        provider_type: providerType,
        base_url: baseUrl,
        model_name: modelName,
        scene_tags: sceneTags,
        is_default: isDefault,
      }
      if (editingId === null || apiKey.trim()) {
        payload.api_key = apiKey
      }
      if (editingId !== null) {
        await apiRequest(`/api/ai/providers/${editingId}`, {
          method: 'PUT',
          body: JSON.stringify(payload),
        })
        toast.success('AI 模型配置已更新')
      } else {
        await apiRequest('/api/ai/providers', {
          method: 'POST',
          body: JSON.stringify(payload),
        })
        toast.success('AI 模型配置已保存（API Key 已加密存储）')
      }
      setEditingId(null)
      setApiKey('')
      await loadAiData()
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '保存模型配置失败')
    }
  }

  const handleTestProvider = async (id: number) => {
    setTestingId(id)
    try {
      const res = await apiRequest<{ ok: boolean; message: string }>(`/api/ai/providers/${id}/test`, {
        method: 'POST',
      })
      if (res.ok) toast.success(`测试通过：${res.message}`)
      else toast.error(`测试失败：${res.message}`)
      await loadAiData()
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '连通性测试异常')
    } finally {
      setTestingId(null)
    }
  }

  const handleCreatePlaylist = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!plName.trim()) return
    try {
      const res = await apiRequest<{ item: { id: number } }>('/api/music/playlists', {
        method: 'POST',
        body: JSON.stringify({ name: plName.trim(), description: '自建休息/学习歌单' }),
      })
      setPlName('')
      setSelectedPlId(res.item.id)
      await refreshPlaylists()
      toast.success('歌单创建成功')
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '创建歌单失败')
    }
  }

  const handleUploadTrack = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]
    if (!file || !selectedPlId) return
    try {
      const fd = new FormData()
      fd.append('playlist_id', String(selectedPlId))
      fd.append('file', file)
      await apiRequest('/api/music/tracks/upload', { method: 'POST', body: fd })
      toast.success(`音频「${file.name}」已加入歌单`)
      await refreshPlaylists()
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '上传音频失败')
    } finally {
      e.target.value = ''
    }
  }

  const handleAddStream = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!selectedPlId || !streamTitle.trim() || !streamUrl.trim()) return
    try {
      await apiRequest('/api/music/tracks/stream', {
        method: 'POST',
        body: JSON.stringify({
          playlist_id: selectedPlId,
          title: streamTitle,
          stream_url: streamUrl,
        }),
      })
      setStreamTitle('')
      setStreamUrl('')
      toast.success('在线音频流已加入歌单')
      await refreshPlaylists()
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '添加在线音频流失败')
    }
  }

  const handleChangePwd = async (e: React.FormEvent) => {
    e.preventDefault()
    try {
      await apiRequest('/api/auth/change-password', {
        method: 'POST',
        body: JSON.stringify({ old_password: oldPwd, new_password: newPwd }),
      })
      setOldPwd('')
      setNewPwd('')
      toast.success('登录口令修改成功')
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '修改口令失败')
    }
  }

  return (
    <div className="space-y-6">
      <div>
        <h2 className="text-xl font-bold text-slate-900">设置、督促目标、AI 路由与自建歌单</h2>
        <p className="text-xs text-slate-500">
          设定每日学习督促指标与倒计时目标；管理云端/本地大模型及专注/休息双轨歌单
        </p>
      </div>

      {/* 学习督促与番茄钟目标配置 */}
      <form onSubmit={handleSaveStudyGoals} className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
        <div className="mb-3 flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Target className="h-4 w-4 text-brand-600" />
            <h3 className="text-sm font-bold text-slate-900">学习督促目标、考试倒计时与番茄钟设置</h3>
          </div>
          <button
            type="submit"
            disabled={savingGoals}
            className="rounded-xl bg-brand-600 px-4 py-1.5 text-xs font-medium text-white hover:bg-brand-700 disabled:opacity-50"
          >
            {savingGoals ? '保存中…' : '保存目标配置'}
          </button>
        </div>

        <div className="grid gap-3 text-xs sm:grid-cols-2 lg:grid-cols-4">
          <label className="space-y-1">
            <span className="text-slate-500">阶段学习 / 考试目标名</span>
            <input
              value={goalTitle}
              onChange={(e) => setGoalTitle(e.target.value)}
              placeholder="如 2027 考研冲刺"
              className="w-full rounded-xl border border-slate-200 px-3 py-2"
            />
          </label>
          <label className="space-y-1">
            <span className="text-slate-500">目标截止日（用于顶部倒计时）</span>
            <input
              type="date"
              value={goalDeadline}
              onChange={(e) => setGoalDeadline(e.target.value)}
              className="w-full rounded-xl border border-slate-200 px-3 py-2"
            />
          </label>
          <label className="space-y-1">
            <span className="text-slate-500">每日专注时长目标（分钟）</span>
            <input
              type="number"
              min={10}
              max={600}
              value={dailyFocusMin}
              onChange={(e) => setDailyFocusMin(Number(e.target.value))}
              className="w-full rounded-xl border border-slate-200 px-3 py-2"
            />
          </label>
          <label className="space-y-1">
            <span className="text-slate-500">每日刷题目标（道）</span>
            <input
              type="number"
              min={1}
              max={300}
              value={dailyQuestionTarget}
              onChange={(e) => setDailyQuestionTarget(Number(e.target.value))}
              className="w-full rounded-xl border border-slate-200 px-3 py-2"
            />
          </label>
          <label className="space-y-1">
            <span className="text-slate-500">每日新学单词目标</span>
            <input
              type="number"
              min={1}
              max={500}
              value={vocabTargetNew}
              onChange={(e) => setVocabTargetNew(Number(e.target.value))}
              className="w-full rounded-xl border border-slate-200 px-3 py-2"
            />
          </label>
          <label className="space-y-1">
            <span className="text-slate-500">每日复习单词目标</span>
            <input
              type="number"
              min={1}
              max={1000}
              value={vocabTargetReview}
              onChange={(e) => setVocabTargetReview(Number(e.target.value))}
              className="w-full rounded-xl border border-slate-200 px-3 py-2"
            />
          </label>
          <label className="space-y-1">
            <span className="text-slate-500">单次番茄专注时长（分钟）</span>
            <input
              type="number"
              min={5}
              max={120}
              value={pomoFocusMin}
              onChange={(e) => setPomoFocusMin(Number(e.target.value))}
              className="w-full rounded-xl border border-slate-200 px-3 py-2"
            />
          </label>
          <label className="space-y-1">
            <span className="text-slate-500">单次番茄休息时长（分钟）</span>
            <input
              type="number"
              min={1}
              max={60}
              value={pomoBreakMin}
              onChange={(e) => setPomoBreakMin(Number(e.target.value))}
              className="w-full rounded-xl border border-slate-200 px-3 py-2"
            />
          </label>
        </div>
      </form>

      {/* 推荐 UI 风格一键切换 */}
      <div className="rounded-2xl border border-jx-border bg-jx-surface p-5 shadow-sm">
        <div className="mb-3 flex items-center gap-2">
          <Palette className="h-4 w-4 text-brand-600" />
          <h3 className="text-sm font-bold text-jx-text">工作台界面风格（4 套精选推荐，实时切换与自动记住）</h3>
        </div>
        <ThemeSwitcher variant="gallery" />
      </div>

      {/* 免费 AI 模型接入 */}
      <div className="grid gap-6 lg:grid-cols-12">
        <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm lg:col-span-6">
          <div className="mb-3 flex items-center gap-2">
            <Bot className="h-4 w-4 text-brand-600" />
            <h3 className="text-sm font-bold text-slate-900">添加免费云端 API 或本地 Ollama</h3>
          </div>

          <div className="mb-4 flex flex-wrap gap-1.5">
            {presets.map((p) => (
              <button
                key={p.id}
                type="button"
                onClick={() => applyPreset(p)}
                className="rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1 text-[11px] font-medium text-slate-700 hover:border-brand-300 hover:bg-brand-50"
              >
                + {p.name.split(' (')[0]}
              </button>
            ))}
          </div>

          <form onSubmit={handleCreateProvider} className="space-y-2.5 text-xs">
            <div className="grid gap-2 sm:grid-cols-2">
              <input
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="配置显示名称"
                className="rounded-xl border border-slate-200 px-3 py-2"
              />
              <select
                value={providerType}
                onChange={(e) => setProviderType(e.target.value as 'openai_compat' | 'gemini' | 'ollama')}
                className="rounded-xl border border-slate-200 px-3 py-2"
              >
                <option value="openai_compat">OpenAI 兼容协议 (智谱/硅基/Groq/DeepSeek)</option>
                <option value="gemini">Google Gemini 原生协议</option>
                <option value="ollama">本地 / 局域网 Ollama</option>
              </select>
            </div>

            <input
              value={baseUrl}
              onChange={(e) => setBaseUrl(e.target.value)}
              placeholder="Base URL，如 https://open.bigmodel.cn/api/paas/v4"
              className="w-full rounded-xl border border-slate-200 px-3 py-2"
            />
            <div className="grid gap-2 sm:grid-cols-2">
              <input
                value={modelName}
                onChange={(e) => setModelName(e.target.value)}
                placeholder="模型名称，如 glm-4-flash"
                className="rounded-xl border border-slate-200 px-3 py-2"
              />
              <input
                type="password"
                value={apiKey}
                onChange={(e) => setApiKey(e.target.value)}
                placeholder={editingId !== null ? '留空保留原 API Key，或粘贴新密钥覆盖' : 'API Key（本地 Ollama 可留空）'}
                className="rounded-xl border border-slate-200 px-3 py-2"
              />
            </div>

            <div className="flex flex-wrap items-center gap-3 pt-1">
              <span className="text-slate-500">分工场景：</span>
              {[
                ['general', '助教对话'],
                ['outline', '大纲拆解'],
                ['exam', '出题批改'],
                ['vocab', '单词应用'],
              ].map(([key, label]) => (
                <label key={key} className="flex items-center gap-1">
                  <input
                    type="checkbox"
                    checked={sceneTags.includes(key)}
                    onChange={(e) =>
                      setSceneTags((prev) =>
                        e.target.checked ? [...prev, key] : prev.filter((x) => x !== key),
                      )
                    }
                  />
                  {label}
                </label>
              ))}
              <label className="ml-auto flex items-center gap-1 font-medium">
                <input
                  type="checkbox"
                  checked={isDefault}
                  onChange={(e) => setIsDefault(e.target.checked)}
                />
                设为默认
              </label>
            </div>

            <div className="flex gap-2">
              <button
                type="submit"
                className="flex-1 rounded-xl bg-brand-600 py-2 font-medium text-white hover:bg-brand-700"
              >
                {editingId !== null ? '更新此 AI 配置' : '保存 AI 模型配置'}
              </button>
              {editingId !== null && (
                <button
                  type="button"
                  onClick={() => {
                    setEditingId(null)
                    setApiKey('')
                  }}
                  className="rounded-xl border border-slate-200 px-4 py-2 text-slate-600 hover:bg-slate-50"
                >
                  取消编辑
                </button>
              )}
            </div>
          </form>
        </div>

        <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm lg:col-span-6">
          <h3 className="mb-3 text-sm font-bold text-slate-900">已配置模型与连通状态 ({providers.length})</h3>
          <div className="space-y-3">
            {providers.length === 0 && (
              <p className="py-10 text-center text-xs text-slate-400">
                暂未配置 AI 模型，请点击左侧预设模板快速填入免费 API 或 Ollama 地址
              </p>
            )}
            {providers.map((p) => (
              <div key={p.id} className="rounded-xl border border-slate-200 bg-slate-50 p-3 text-xs">
                <div className="flex items-center justify-between">
                  <div className="font-semibold text-slate-900">
                    {p.name}{' '}
                    {p.is_default && (
                      <span className="ml-1 rounded bg-brand-100 px-1.5 py-0.5 text-[10px] text-brand-700">默认</span>
                    )}
                  </div>
                  <div className="flex items-center gap-2">
                    <button
                      onClick={() => startEditProvider(p)}
                      className="rounded-lg bg-white px-2.5 py-1 font-medium text-slate-700 ring-1 ring-slate-200 hover:bg-slate-100"
                    >
                      编辑
                    </button>
                    <button
                      onClick={() => handleTestProvider(p.id)}
                      disabled={testingId === p.id}
                      className="rounded-lg bg-white px-2.5 py-1 font-medium text-slate-700 ring-1 ring-slate-200 hover:bg-slate-100"
                    >
                      {testingId === p.id ? '测试中…' : '测试连通'}
                    </button>
                    <button
                      onClick={async () => {
                        if (!window.confirm(`确定删除模型配置「${p.name}」吗？`)) return
                        await apiRequest(`/api/ai/providers/${p.id}`, { method: 'DELETE' })
                        toast.info('已删除模型配置')
                        loadAiData()
                      }}
                      className="text-slate-400 hover:text-rose-600"
                    >
                      <Trash2 className="h-4 w-4" />
                    </button>
                  </div>
                </div>
                <div className="mt-1 text-slate-500">
                  协议：{p.provider_type} · 模型：{p.model_name} · Key：{p.api_key_masked || '无'}
                </div>
                {p.last_test_ok !== null && (
                  <div className={`mt-1 ${p.last_test_ok ? 'text-emerald-600' : 'text-rose-600'}`}>
                    {p.last_test_ok ? <Check className="mr-1 inline h-3.5 w-3.5" /> : null}
                    {p.last_test_msg}
                  </div>
                )}
              </div>
            ))}
          </div>
        </div>
      </div>

      {/* 自建休息歌单与音乐库 */}
      <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
        <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <Music className="h-4 w-4 text-brand-600" />
            <h3 className="text-sm font-bold text-slate-900">自建歌单与音频资源（本地音频 / 合法在线流 / 内置白噪音）</h3>
          </div>
          <form onSubmit={handleCreatePlaylist} className="flex gap-2 text-xs">
            <input
              value={plName}
              onChange={(e) => setPlName(e.target.value)}
              placeholder="新建歌单名，如 考研休息轻音乐"
              className="rounded-xl border border-slate-200 px-3 py-1.5"
            />
            <button type="submit" className="flex items-center gap-1 rounded-xl bg-slate-900 px-3 py-1.5 text-white">
              <Plus className="h-3.5 w-3.5" />
              新建歌单
            </button>
          </form>
        </div>

        <div className="grid gap-6 lg:grid-cols-12">
          <div className="space-y-2 lg:col-span-4">
            {playlists.map((pl) => (
              <div
                key={pl.id}
                onClick={() => setSelectedPlId(pl.id)}
                className={`cursor-pointer rounded-xl px-3.5 py-2.5 text-xs ${
                  selectedPlId === pl.id
                    ? 'bg-brand-50 font-semibold text-brand-700 ring-1 ring-brand-200'
                    : 'bg-slate-50 text-slate-700 hover:bg-slate-100'
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="truncate">
                    {pl.name} ({pl.tracks.length} 首)
                  </span>
                  {!pl.is_rest_default && !pl.is_focus_default && (
                    <button
                      onClick={async (e) => {
                        e.stopPropagation()
                        if (!window.confirm(`确定删除歌单「${pl.name}」吗？`)) return
                        await apiRequest(`/api/music/playlists/${pl.id}`, { method: 'DELETE' })
                        setSelectedPlId(null)
                        refreshPlaylists()
                        toast.info('歌单已删除')
                      }}
                      className="shrink-0 text-slate-400 hover:text-rose-600"
                    >
                      删除
                    </button>
                  )}
                </div>
                <div className="mt-1.5 flex flex-wrap gap-1.5 font-normal">
                  <button
                    type="button"
                    onClick={async (e) => {
                      e.stopPropagation()
                      await setPlaylistRole(pl.id, 'focus')
                      toast.success(`已将「${pl.name}」设为专注期默认歌单`)
                    }}
                    className={`rounded px-2 py-0.5 text-[10px] ${
                      pl.is_focus_default
                        ? 'bg-brand-600 text-white'
                        : 'bg-white text-slate-500 ring-1 ring-slate-200 hover:text-slate-800'
                    }`}
                  >
                    {pl.is_focus_default ? '✓ 专注默认' : '设为专注'}
                  </button>
                  <button
                    type="button"
                    onClick={async (e) => {
                      e.stopPropagation()
                      await setPlaylistRole(pl.id, 'rest')
                      toast.success(`已将「${pl.name}」设为休息期默认歌单`)
                    }}
                    className={`rounded px-2 py-0.5 text-[10px] ${
                      pl.is_rest_default
                        ? 'bg-emerald-600 text-white'
                        : 'bg-white text-slate-500 ring-1 ring-slate-200 hover:text-slate-800'
                    }`}
                  >
                    {pl.is_rest_default ? '✓ 休息默认' : '设为休息'}
                  </button>
                </div>
              </div>
            ))}

            <div className="space-y-2 border-t border-slate-100 pt-3 text-xs">
              <label className="flex cursor-pointer items-center justify-center gap-1.5 rounded-xl border border-dashed border-slate-300 py-2.5 font-medium text-slate-700 hover:border-brand-400">
                <Upload className="h-4 w-4" />
                上传 MP3 / M4A / FLAC 到当前歌单
                <input
                  type="file"
                  accept=".mp3,.wav,.m4a,.ogg,.flac,.aac"
                  onChange={handleUploadTrack}
                  className="hidden"
                />
              </label>

              <button
                type="button"
                onClick={async () => {
                  try {
                    const res = await apiRequest<{ scanned_count: number; added_count: number }>(
                      `/api/music/scan-local${selectedPlId ? `?playlist_id=${selectedPlId}` : ''}`,
                      { method: 'POST' },
                    )
                    toast.success(`扫描音乐目录：发现 ${res.scanned_count} 首，新增收录 ${res.added_count} 首`)
                    refreshPlaylists()
                  } catch (err) {
                    toast.error(err instanceof Error ? err.message : '扫描失败')
                  }
                }}
                className="flex w-full items-center justify-center gap-1.5 rounded-xl border border-slate-200 bg-slate-50 py-2 font-medium text-slate-700 hover:bg-slate-100"
              >
                <RotateCw className="h-3.5 w-3.5" />
                扫描挂载音乐目录 (data/music)
              </button>

              <form onSubmit={handleAddStream} className="space-y-1.5 pt-1">
                <input
                  value={streamTitle}
                  onChange={(e) => setStreamTitle(e.target.value)}
                  placeholder="在线音频/播客标题"
                  className="w-full rounded-xl border border-slate-200 px-3 py-1.5"
                />
                <div className="flex gap-1.5">
                  <input
                    value={streamUrl}
                    onChange={(e) => setStreamUrl(e.target.value)}
                    placeholder="https://... 音频直链或电台流"
                    className="flex-1 rounded-xl border border-slate-200 px-3 py-1.5"
                  />
                  <button type="submit" className="rounded-xl bg-brand-600 px-3 text-white">
                    <LinkIcon className="h-3.5 w-3.5" />
                  </button>
                </div>
              </form>
            </div>
          </div>

          <div className="space-y-2 lg:col-span-8">
            {(playlists.find((p) => p.id === selectedPlId)?.tracks || []).map((t) => (
              <div
                key={t.id}
                className="flex items-center justify-between rounded-xl border border-slate-100 bg-slate-50 px-3.5 py-2 text-xs"
              >
                <div className="flex items-center gap-3">
                  <button
                    onClick={() => playTrack(t)}
                    className="flex h-7 w-7 items-center justify-center rounded-full bg-brand-600 text-white hover:bg-brand-700"
                    title="播放"
                  >
                    <Play className="h-3.5 w-3.5 pl-0.5" />
                  </button>
                  <div>
                    <div className="font-medium text-slate-900">{t.title}</div>
                    <div className="text-[11px] text-slate-400">
                      {t.artist} · {t.source_type}
                    </div>
                  </div>
                </div>
                {t.source_type !== 'builtin_noise' && (
                  <button
                    onClick={async () => {
                      await apiRequest(`/api/music/tracks/${t.id}`, { method: 'DELETE' })
                      refreshPlaylists()
                      toast.info('已移除该曲目')
                    }}
                    className="text-slate-400 hover:text-rose-600"
                  >
                    移除
                  </button>
                )}
              </div>
            ))}
          </div>
        </div>
      </div>

      {/* 修改登录口令与全量备份 */}
      <div className="grid gap-6 lg:grid-cols-2">
        <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
          <div className="mb-3 flex items-center gap-2">
            <Shield className="h-4 w-4 text-slate-700" />
            <h3 className="text-sm font-bold text-slate-900">工作台访问口令安全</h3>
          </div>
          <form onSubmit={handleChangePwd} className="flex flex-wrap gap-2 text-xs">
            <input
              type="password"
              value={oldPwd}
              onChange={(e) => setOldPwd(e.target.value)}
              placeholder="当前口令"
              className="rounded-xl border border-slate-200 px-3 py-2"
            />
            <input
              type="password"
              value={newPwd}
              onChange={(e) => setNewPwd(e.target.value)}
              placeholder="新口令（至少 6 位）"
              className="rounded-xl border border-slate-200 px-3 py-2"
            />
            <button type="submit" className="rounded-xl bg-slate-900 px-4 py-2 font-medium text-white">
              更新访问口令
            </button>
          </form>
        </div>

        <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
          <div className="mb-2 flex items-center gap-2">
            <HardDrive className="h-4 w-4 text-brand-600" />
            <h3 className="text-sm font-bold text-slate-900">数据安全与一致性全量备份</h3>
          </div>
          <p className="mb-3 text-xs text-slate-500">
            在线生成 SQLite 一致性快照（含密钥加密盐 .jwt_secret 与上传资料），可直接用于 NAS 迁移或防丢存档。
            {backupInfo
              ? ` 当前占用：数据库 ${(backupInfo.db_bytes / 1024).toFixed(0)} KB · 资料 ${(backupInfo.materials_bytes / (1024 * 1024)).toFixed(1)} MB · 音频 ${(backupInfo.music_bytes / (1024 * 1024)).toFixed(1)} MB`
              : ''}
          </p>
          <div className="flex flex-wrap items-center justify-between gap-3 text-xs">
            <label className="flex items-center gap-1.5 text-slate-600">
              <input
                type="checkbox"
                checked={backupWithMusic}
                onChange={(e) => setBackupWithMusic(e.target.checked)}
              />
              一并打包本地歌单音频文件
            </label>
            <button
              type="button"
              disabled={backingUp}
              onClick={async () => {
                setBackingUp(true)
                try {
                  await downloadFileWithAuth(
                    `/api/backup/export?include_music=${backupWithMusic}`,
                    'jixiu-backup.zip',
                  )
                  toast.success('全量一致性备份包已导出下载')
                } catch (err) {
                  toast.error(err instanceof Error ? err.message : '导出备份失败')
                } finally {
                  setBackingUp(false)
                }
              }}
              className="flex items-center gap-1.5 rounded-xl bg-brand-600 px-4 py-2 font-medium text-white hover:bg-brand-700 disabled:opacity-50"
            >
              <Download className="h-3.5 w-3.5" />
              {backingUp ? '正在生成快照…' : '一键下载全量备份 (.zip)'}
            </button>
          </div>
        </div>
      </div>
    </div>
  )
}
