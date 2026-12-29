import React, { useCallback, useEffect, useState } from 'react'
import { useNavigate, useSearchParams } from 'react-router-dom'
import {
  BookPlus,
  Bot,
  Download,
  FileText,
  Network,
  Plus,
  RotateCw,
  Search,
  Sparkles,
  Trash2,
  Upload,
} from 'lucide-react'
import { apiRequest, downloadFileWithAuth, KnowledgeNode, MaterialSummary } from '../api/client'
import { MarkdownRenderer } from '../components/MarkdownRenderer'
import { useTutor } from '../contexts/TutorContext'

interface MaterialDetail {
  item: MaterialSummary & { content_text: string; outline: Array<{ level: number; title: string }> }
  notes: Array<{ id: number; title: string; content_md: string; page_ref: string; created_at: string }>
  nodes: KnowledgeNode[]
}

interface GraphData {
  nodes: Array<{
    id: string
    raw_id: number
    kind: 'node' | 'material'
    label: string
    subject?: string
    mastery?: number
    q_count?: number
    wrong_count?: number
    file_type?: string
  }>
  edges: Array<{ source: string; target: string; relation: string }>
}

export function LibraryPage() {
  const [searchParams, setSearchParams] = useSearchParams()
  const navigate = useNavigate()
  const { openTutorWithContext } = useTutor()

  const [tab, setTab] = useState<'reader' | 'graph'>('reader')
  const [materials, setMaterials] = useState<MaterialSummary[]>([])
  const [searchQ, setSearchQ] = useState('')
  const [subjectInput, setSubjectInput] = useState('考研综合')
  const [selectedId, setSelectedId] = useState<number | null>(() => {
    const m = searchParams.get('material')
    return m ? Number(m) : null
  })
  const [detail, setDetail] = useState<MaterialDetail | null>(null)
  const [uploading, setUploading] = useState(false)
  const [aiBusy, setAiBusy] = useState(false)
  const [msg, setMsg] = useState('')

  // 随手笔记表单
  const [noteTitle, setNoteTitle] = useState('')
  const [noteContent, setNoteContent] = useState('')
  const [noteRef, setNoteRef] = useState('')

  // 划词查词与一键入生词本
  const [selectedWord, setSelectedWord] = useState('')
  const [wordLookupInfo, setWordLookupInfo] = useState<{ word: string; phonetic: string; meaning: string } | null>(null)

  // 知识图谱数据
  const [graph, setGraph] = useState<GraphData>({ nodes: [], edges: [] })
  const [nodesList, setNodesList] = useState<KnowledgeNode[]>([])
  const [newNodeTitle, setNewNodeTitle] = useState('')
  const [newNodeSummary, setNewNodeSummary] = useState('')

  const loadMaterials = useCallback(async () => {
    const res = await apiRequest<{ items: MaterialSummary[] }>(
      `/api/materials?q=${encodeURIComponent(searchQ)}`,
    )
    setMaterials(res.items)
    if (res.items.length > 0 && selectedId === null) {
      setSelectedId(res.items[0].id)
    }
  }, [searchQ, selectedId])

  const loadGraph = useCallback(async () => {
    const [gRes, nRes] = await Promise.all([
      apiRequest<GraphData>('/api/knowledge/graph'),
      apiRequest<{ items: KnowledgeNode[] }>('/api/knowledge/nodes'),
    ])
    setGraph(gRes)
    setNodesList(nRes.items)
  }, [])

  useEffect(() => {
    loadMaterials().catch(() => {})
    loadGraph().catch(() => {})
  }, [loadMaterials, loadGraph])

  useEffect(() => {
    if (!selectedId) {
      setDetail(null)
      return
    }
    apiRequest<MaterialDetail>(`/api/materials/${selectedId}`)
      .then((res) => {
        setDetail(res)
        setSearchParams({ material: String(selectedId) }, { replace: true })
      })
      .catch(() => setDetail(null))
  }, [selectedId, setSearchParams])

  const handleUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]
    if (!file) return
    setUploading(true)
    setMsg('')
    try {
      const fd = new FormData()
      fd.append('file', file)
      fd.append('subject', subjectInput || '默认专题')
      const res = await apiRequest<{
        imported_count: number
        links_created: number
        item?: { id: number; title: string }
        items?: Array<{ id: number; title: string }>
      }>('/api/materials/upload', { method: 'POST', body: fd })
      setMsg(`导入成功：${res.imported_count} 份资料，自动建立 ${res.links_created} 条 Obsidian 双链关联！`)
      const targetId = res.item?.id ?? res.items?.[0]?.id ?? null
      await loadMaterials()
      await loadGraph()
      if (targetId) setSelectedId(targetId)
    } catch (err) {
      setMsg(err instanceof Error ? err.message : '导入失败')
    } finally {
      setUploading(false)
      e.target.value = ''
    }
  }

  const handleAiOutline = async () => {
    if (!selectedId || aiBusy) return
    setAiBusy(true)
    setMsg('')
    try {
      const res = await apiRequest<{ created_node_ids: number[] }>(
        `/api/materials/${selectedId}/ai-outline?subject=${encodeURIComponent(subjectInput)}&save_to_tree=true`,
        { method: 'POST' },
      )
      setMsg(`AI 已拆解并写入 ${res.created_node_ids.length} 个知识树节点！`)
      const refreshed = await apiRequest<MaterialDetail>(`/api/materials/${selectedId}`)
      setDetail(refreshed)
      await loadGraph()
    } catch (err) {
      setMsg(err instanceof Error ? err.message : 'AI 拆解失败')
    } finally {
      setAiBusy(false)
    }
  }

  const handleAiGenQuiz = async () => {
    if (!selectedId || aiBusy) return
    setAiBusy(true)
    setMsg('')
    try {
      const res = await apiRequest<{ saved_ids: number[] }>('/api/questions/ai-generate', {
        method: 'POST',
        body: JSON.stringify({
          material_id: selectedId,
          subject: subjectInput,
          q_types: ['single', 'essay'],
          count: 4,
          save_directly: true,
        }),
      })
      setMsg(`已基于当前资料生成并入库 ${res.saved_ids.length} 道考题！可前往「题库与仿真考场」开刷。`)
    } catch (err) {
      setMsg(err instanceof Error ? err.message : 'AI 出题失败')
    } finally {
      setAiBusy(false)
    }
  }

  const handleSaveNote = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!selectedId || !noteTitle.trim() || !noteContent.trim()) return
    await apiRequest('/api/notes', {
      method: 'POST',
      body: JSON.stringify({
        material_id: selectedId,
        title: noteTitle,
        content_md: noteContent,
        page_ref: noteRef,
      }),
    })
    setNoteTitle('')
    setNoteContent('')
    setNoteRef('')
    const refreshed = await apiRequest<MaterialDetail>(`/api/materials/${selectedId}`)
    setDetail(refreshed)
  }

  const handleTextMouseUp = async () => {
    const sel = window.getSelection()?.toString().trim() || ''
    if (/^[A-Za-z][A-Za-z\-']{1,35}$/.test(sel)) {
      setSelectedWord(sel)
      try {
        const res = await apiRequest<{ exact: { word: string; phonetic: string; meaning: string } | null }>(
          `/api/vocab/dict/lookup?word=${encodeURIComponent(sel)}`,
        )
        if (res.exact) {
          setWordLookupInfo(res.exact)
        } else {
          setWordLookupInfo({ word: sel, phonetic: '', meaning: '离线词典未收录，可收藏后用 AI 补充' })
        }
      } catch {
        // ignore
      }
    }
  }

  const handleAddWordToVocab = async () => {
    if (!wordLookupInfo) return
    await apiRequest('/api/vocab/words', {
      method: 'POST',
      body: JSON.stringify({
        word: wordLookupInfo.word,
        phonetic: wordLookupInfo.phonetic,
        meaning: wordLookupInfo.meaning,
        source_tag: detail?.item.title || '资料划词',
        material_id: selectedId,
      }),
    })
    setMsg(`已将单词「${wordLookupInfo.word}」收录进单词监督中心！`)
    setWordLookupInfo(null)
    setSelectedWord('')
  }

  const handleCreateNode = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!newNodeTitle.trim()) return
    await apiRequest('/api/knowledge/nodes', {
      method: 'POST',
      body: JSON.stringify({
        subject: subjectInput,
        title: newNodeTitle,
        summary: newNodeSummary,
      }),
    })
    setNewNodeTitle('')
    setNewNodeSummary('')
    await loadGraph()
  }

  const handleWikilinkClick = (targetTitle: string) => {
    const found = nodesList.find((n) => n.title === targetTitle)
    if (found) {
      setTab('graph')
      setMsg(`已跳转定位双链知识点：[[${found.title}]]（掌握度 ${found.mastery}%）`)
    } else {
      setMsg(`双链节点 [[${targetTitle}]]`)
    }
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-xl font-bold text-slate-900">学习资料与 Obsidian 知识图谱</h2>
          <p className="text-xs text-slate-500">
            上传 PDF / Word / Obsidian Markdown 或 .zip 压缩包，AI 自动拆解并生成双链索引卡
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <input
            type="text"
            value={subjectInput}
            onChange={(e) => setSubjectInput(e.target.value)}
            placeholder="归属专题名"
            className="w-28 rounded-xl border border-slate-200 bg-white px-3 py-1.5 text-xs"
          />
          <label className="flex cursor-pointer items-center gap-1.5 rounded-xl bg-brand-600 px-3.5 py-2 text-xs font-medium text-white shadow-sm hover:bg-brand-700">
            <Upload className="h-3.5 w-3.5" />
            {uploading ? '导入解析中…' : '上传资料 / Obsidian包'}
            <input
              type="file"
              accept=".pdf,.docx,.md,.markdown,.txt,.zip"
              onChange={handleUpload}
              className="hidden"
            />
          </label>
          <button
            onClick={async () => {
              setMsg('')
              const res = await apiRequest<{ scanned_count: number; imported_count: number; links_created: number }>(
                `/api/materials/scan-external?subject=${encodeURIComponent(subjectInput || 'NAS资料库')}`,
                { method: 'POST' },
              )
              setMsg(`扫描外部挂载目录完成：共发现 ${res.scanned_count} 份，新导入 ${res.imported_count} 份，新增双链 ${res.links_created} 条`)
              loadMaterials()
              loadGraph()
            }}
            className="flex items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50"
            title="扫描 data/external_materials 目录"
          >
            <RotateCw className="h-3.5 w-3.5" />
            扫描外部目录
          </button>
          <div className="flex rounded-xl border border-slate-200 bg-white p-0.5 text-xs">
            <button
              onClick={() => setTab('reader')}
              className={`rounded-lg px-3 py-1.5 font-medium ${
                tab === 'reader' ? 'bg-slate-900 text-white' : 'text-slate-600'
              }`}
            >
              资料阅读与笔记
            </button>
            <button
              onClick={() => setTab('graph')}
              className={`flex items-center gap-1 rounded-lg px-3 py-1.5 font-medium ${
                tab === 'graph' ? 'bg-slate-900 text-white' : 'text-slate-600'
              }`}
            >
              <Network className="h-3.5 w-3.5" />
              知识图谱 ({graph.nodes.length})
            </button>
          </div>
        </div>
      </div>

      {msg && (
        <div className="rounded-xl border border-brand-200 bg-brand-50 px-4 py-2 text-xs text-brand-800">
          {msg}
        </div>
      )}

      {wordLookupInfo && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-2.5 text-xs">
          <div>
            <span className="font-bold text-emerald-900">{wordLookupInfo.word}</span>{' '}
            <span className="text-emerald-700">{wordLookupInfo.phonetic}</span> —{' '}
            <span className="text-slate-700">{wordLookupInfo.meaning}</span>
          </div>
          <div className="flex gap-2">
            <button
              onClick={handleAddWordToVocab}
              className="rounded-lg bg-emerald-600 px-3 py-1 font-medium text-white hover:bg-emerald-700"
            >
              + 加入生词监督本
            </button>
            <button
              onClick={() => {
                setWordLookupInfo(null)
                setSelectedWord('')
              }}
              className="text-slate-500 hover:text-slate-700"
            >
              关闭
            </button>
          </div>
        </div>
      )}

      {tab === 'reader' ? (
        <div className="grid gap-4 lg:grid-cols-12">
          {/* 左侧资料清单 */}
          <div className="rounded-2xl border border-slate-200 bg-white p-3 shadow-sm lg:col-span-3">
            <div className="relative mb-3">
              <Search className="absolute left-2.5 top-2.5 h-3.5 w-3.5 text-slate-400" />
              <input
                value={searchQ}
                onChange={(e) => setSearchQ(e.target.value)}
                placeholder="检索资料标题或正文…"
                className="w-full rounded-xl border border-slate-200 bg-slate-50 py-1.5 pl-8 pr-3 text-xs focus:border-brand-500 focus:outline-none"
              />
            </div>

            <div className="max-h-[60vh] space-y-1.5 overflow-y-auto">
              {materials.length === 0 && (
                <p className="py-8 text-center text-xs text-slate-400">暂无资料，点击右上角上传</p>
              )}
              {materials.map((m) => (
                <div
                  key={m.id}
                  onClick={() => setSelectedId(m.id)}
                  className={`group flex cursor-pointer items-center justify-between rounded-xl px-3 py-2 text-xs transition ${
                    selectedId === m.id
                      ? 'bg-brand-50 text-brand-700 ring-1 ring-brand-200'
                      : 'hover:bg-slate-50 text-slate-700'
                  }`}
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-1.5 truncate font-medium">
                      <FileText className="h-3.5 w-3.5 shrink-0" />
                      <span className="truncate">{m.title}</span>
                    </div>
                    <div className="mt-0.5 text-[11px] text-slate-400">
                      {m.file_type.toUpperCase()} · {Math.max(1, Math.round(m.text_length / 500))} 分钟阅读
                    </div>
                  </div>
                  <button
                    onClick={async (e) => {
                      e.stopPropagation()
                      await apiRequest(`/api/materials/${m.id}`, { method: 'DELETE' })
                      if (selectedId === m.id) setSelectedId(null)
                      loadMaterials()
                      loadGraph()
                    }}
                    className="hidden rounded p-1 text-slate-400 hover:text-rose-600 group-hover:block"
                    title="删除资料"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </div>
              ))}
            </div>
          </div>

          {/* 中央原文阅读区 */}
          <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm lg:col-span-5">
            {!detail ? (
              <div className="py-20 text-center text-sm text-slate-400">请在左侧选择或上传一份学习资料</div>
            ) : (
              <div>
                <div className="mb-4 flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 pb-3">
                  <div>
                    <h3 className="text-base font-bold text-slate-900">{detail.item.title}</h3>
                    <p className="text-xs text-slate-400">
                      选中正文中的英文单词可触发词典快查{selectedWord ? ` · 已选 "${selectedWord}"` : ''}
                    </p>
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    <button
                      onClick={handleAiOutline}
                      disabled={aiBusy}
                      className="flex items-center gap-1 rounded-lg bg-indigo-50 px-2.5 py-1.5 text-xs font-medium text-indigo-700 hover:bg-indigo-100 disabled:opacity-50"
                    >
                      <Sparkles className="h-3.5 w-3.5" />
                      AI 拆解进知识树
                    </button>
                    <button
                      onClick={handleAiGenQuiz}
                      disabled={aiBusy}
                      className="flex items-center gap-1 rounded-lg bg-emerald-50 px-2.5 py-1.5 text-xs font-medium text-emerald-700 hover:bg-emerald-100 disabled:opacity-50"
                    >
                      <BookPlus className="h-3.5 w-3.5" />
                      AI 依此出题
                    </button>
                    <button
                      onClick={() =>
                        openTutorWithContext(detail.item.title, detail.item.content_text.slice(0, 6000))
                      }
                      className="flex items-center gap-1 rounded-lg bg-brand-50 px-2.5 py-1.5 text-xs font-medium text-brand-700 hover:bg-brand-100"
                    >
                      <Bot className="h-3.5 w-3.5" />
                      问助教
                    </button>
                    <button
                      onClick={() =>
                        downloadFileWithAuth(
                          `/api/obsidian/export/material/${detail.item.id}?base_url=${encodeURIComponent(window.location.origin)}`,
                          `${detail.item.title}-索引卡.md`,
                        )
                      }
                      className="flex items-center gap-1 rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
                    >
                      <Download className="h-3.5 w-3.5" />
                      导出 Obsidian 索引卡
                    </button>
                  </div>
                </div>

                <div
                  onMouseUp={handleTextMouseUp}
                  className="max-h-[62vh] overflow-y-auto pr-2"
                >
                  <MarkdownRenderer
                    content={detail.item.content_text || '_正文为空_'}
                    onWikilinkClick={handleWikilinkClick}
                  />
                </div>
              </div>
            )}
          </div>

          {/* 右侧笔记与关联节点 */}
          <div className="space-y-4 lg:col-span-4">
            <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
              <h4 className="mb-2 text-sm font-semibold text-slate-900">随手学习摘录</h4>
              <form onSubmit={handleSaveNote} className="space-y-2">
                <div className="flex gap-2">
                  <input
                    value={noteTitle}
                    onChange={(e) => setNoteTitle(e.target.value)}
                    placeholder="摘录标题"
                    className="flex-1 rounded-xl border border-slate-200 px-3 py-1.5 text-xs"
                  />
                  <input
                    value={noteRef}
                    onChange={(e) => setNoteRef(e.target.value)}
                    placeholder="页码/章节"
                    className="w-24 rounded-xl border border-slate-200 px-3 py-1.5 text-xs"
                  />
                </div>
                <textarea
                  rows={3}
                  value={noteContent}
                  onChange={(e) => setNoteContent(e.target.value)}
                  placeholder="支持 Markdown 与 [[双链]] 语法，导出索引卡时自动带回 Obsidian"
                  className="w-full rounded-xl border border-slate-200 px-3 py-2 text-xs"
                />
                <button
                  type="submit"
                  disabled={!selectedId}
                  className="w-full rounded-xl bg-slate-900 py-1.5 text-xs font-medium text-white hover:bg-slate-800 disabled:opacity-40"
                >
                  保存摘录笔记
                </button>
              </form>

              <div className="mt-4 max-h-56 space-y-2 overflow-y-auto">
                {detail?.notes.map((n) => (
                  <div key={n.id} className="rounded-xl border border-slate-100 bg-slate-50 p-2.5 text-xs">
                    <div className="flex items-center justify-between font-semibold text-slate-800">
                      <span>
                        {n.title} {n.page_ref ? `(${n.page_ref})` : ''}
                      </span>
                      <button
                        onClick={async () => {
                          await apiRequest(`/api/notes/${n.id}`, { method: 'DELETE' })
                          if (selectedId) {
                            const r = await apiRequest<MaterialDetail>(`/api/materials/${selectedId}`)
                            setDetail(r)
                          }
                        }}
                        className="text-slate-400 hover:text-rose-600"
                      >
                        删除
                      </button>
                    </div>
                    <p className="mt-1 whitespace-pre-wrap text-slate-600">{n.content_md}</p>
                  </div>
                ))}
              </div>
            </div>

            <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
              <h4 className="mb-2 text-sm font-semibold text-slate-900">
                关联知识点 ({detail?.nodes.length ?? 0})
              </h4>
              <div className="space-y-1.5">
                {detail?.nodes.map((nd) => (
                  <div
                    key={nd.id}
                    className="flex items-center justify-between rounded-lg bg-slate-50 px-3 py-1.5 text-xs"
                  >
                    <span className="font-medium text-slate-800">[[{nd.title}]]</span>
                    <span className="text-brand-600">掌握度 {nd.mastery}%</span>
                  </div>
                ))}
                {(!detail || detail.nodes.length === 0) && (
                  <p className="text-xs text-slate-400">可点击上方「AI 拆解进知识树」自动构建考点</p>
                )}
              </div>
            </div>
          </div>
        </div>
      ) : (
        /* 知识图谱与知识树管理 */
        <div className="grid gap-6 lg:grid-cols-12">
          <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm lg:col-span-8">
            <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
              <h3 className="text-sm font-semibold text-slate-900">
                个人知识体系网络（蓝框=学习资料，圆点=知识考点）
              </h3>
              <button
                onClick={() =>
                  downloadFileWithAuth(
                    `/api/obsidian/export/moc?subject=${encodeURIComponent(subjectInput)}`,
                    `${subjectInput}-知识体系MOC.md`,
                  )
                }
                className="flex items-center gap-1 rounded-xl border border-slate-200 px-3 py-1.5 text-xs font-medium hover:bg-slate-50"
              >
                <Download className="h-3.5 w-3.5" />
                导出「{subjectInput}」MOC 笔记
              </button>
            </div>

            {graph.nodes.length === 0 ? (
              <div className="py-20 text-center text-xs text-slate-400">
                暂无知识图谱节点，请先上传 Obsidian 笔记或用 AI 拆解学习资料
              </div>
            ) : (
              <div className="overflow-auto rounded-xl border border-slate-100 bg-slate-50 p-3">
                <svg viewBox="0 0 760 420" className="h-[400px] w-full">
                  {(() => {
                    const posMap = new Map<string, { x: number; y: number }>()
                    const total = graph.nodes.length
                    graph.nodes.forEach((n, idx) => {
                      const angle = (idx / Math.max(1, total)) * Math.PI * 2
                      const rx = n.kind === 'material' ? 250 : 150 + (idx % 3) * 55
                      const ry = n.kind === 'material' ? 145 : 90 + (idx % 3) * 35
                      posMap.set(n.id, {
                        x: 380 + Math.cos(angle) * rx,
                        y: 210 + Math.sin(angle) * ry,
                      })
                    })
                    return (
                      <>
                        {graph.edges.map((e, i) => {
                          const s = posMap.get(e.source)
                          const t = posMap.get(e.target)
                          if (!s || !t) return null
                          return (
                            <line
                              key={i}
                              x1={s.x}
                              y1={s.y}
                              x2={t.x}
                              y2={t.y}
                              style={{ stroke: 'rgb(var(--jx-border))' }}
                              strokeWidth={1.6}
                            />
                          )
                        })}
                        {graph.nodes.map((n) => {
                          const p = posMap.get(n.id)!
                          const mastery = n.mastery ?? 0
                          const fill =
                            n.kind === 'material'
                              ? 'rgb(var(--jx-accent))'
                              : mastery >= 70
                                ? '#10b981'
                                : mastery >= 30
                                  ? '#f59e0b'
                                  : '#94a3b8'
                          return (
                            <g
                              key={n.id}
                              className="cursor-pointer"
                              onClick={() => {
                                if (n.kind === 'material') {
                                  setSelectedId(n.raw_id)
                                  setTab('reader')
                                } else {
                                  navigate(`/exam?node_id=${n.raw_id}`)
                                }
                              }}
                            >
                              {n.kind === 'material' ? (
                                <rect
                                  x={p.x - 10}
                                  y={p.y - 10}
                                  width={20}
                                  height={20}
                                  rx={5}
                                  fill={fill}
                                />
                              ) : (
                                <circle cx={p.x} cy={p.y} r={11} fill={fill} />
                              )}
                              <text
                                x={p.x}
                                y={p.y + 22}
                                textAnchor="middle"
                                style={{ fill: 'rgb(var(--jx-text))' }}
                                className="text-[11px] font-medium"
                              >
                                {n.label.slice(0, 12)}
                              </text>
                            </g>
                          )
                        })}
                      </>
                    )
                  })()}
                </svg>
              </div>
            )}
          </div>

          <div className="space-y-4 lg:col-span-4">
            <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
              <h4 className="mb-2 text-sm font-semibold text-slate-900">新建知识节点</h4>
              <form onSubmit={handleCreateNode} className="space-y-2">
                <input
                  value={newNodeTitle}
                  onChange={(e) => setNewNodeTitle(e.target.value)}
                  placeholder="考点名称（对应 Obsidian [[双链]]）"
                  className="w-full rounded-xl border border-slate-200 px-3 py-1.5 text-xs"
                />
                <textarea
                  rows={2}
                  value={newNodeSummary}
                  onChange={(e) => setNewNodeSummary(e.target.value)}
                  placeholder="核心考点总结"
                  className="w-full rounded-xl border border-slate-200 px-3 py-1.5 text-xs"
                />
                <button
                  type="submit"
                  className="flex w-full items-center justify-center gap-1 rounded-xl bg-brand-600 py-1.5 text-xs font-medium text-white hover:bg-brand-700"
                >
                  <Plus className="h-3.5 w-3.5" />
                  添加到专题知识树
                </button>
              </form>
            </div>

            <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
              <h4 className="mb-2 text-sm font-semibold text-slate-900">全部知识节点 ({nodesList.length})</h4>
              <div className="max-h-72 space-y-2 overflow-y-auto">
                {nodesList.map((n) => (
                  <div
                    key={n.id}
                    className="flex items-center justify-between rounded-xl border border-slate-100 bg-slate-50 px-3 py-2 text-xs"
                  >
                    <div className="min-w-0">
                      <div className="truncate font-medium text-slate-900">{n.title}</div>
                      <div className="text-[11px] text-slate-400">
                        {n.subject} · 掌握度 {n.mastery}%
                      </div>
                    </div>
                    <button
                      onClick={async () => {
                        await apiRequest(`/api/knowledge/nodes/${n.id}`, { method: 'DELETE' })
                        loadGraph()
                      }}
                      className="text-slate-400 hover:text-rose-600"
                    >
                      删除
                    </button>
                  </div>
                ))}
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
