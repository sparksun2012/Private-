import React, { useCallback, useEffect, useRef, useState } from 'react'
import { useNavigate, useSearchParams } from 'react-router-dom'
import {
  BookPlus,
  Bot,
  Download,
  ExternalLink,
  Eye,
  FileText,
  FolderOpen,
  GraduationCap,
  Languages,
  Network,
  Plus,
  RotateCw,
  ScanText,
  Search,
  Sparkles,
  Trash2,
  Upload,
  ZoomIn,
  ZoomOut,
} from 'lucide-react'
import {
  apiRequest,
  buildMaterialRawUrl,
  downloadFileWithAuth,
  KnowledgeNode,
  MaterialSummary,
} from '../api/client'
import { MarkdownRenderer } from '../components/MarkdownRenderer'
import { useToast } from '../contexts/ToastContext'
import { useTutor } from '../contexts/TutorContext'

interface MaterialDetail {
  item: MaterialSummary & {
    content_text: string
    outline: Array<{ level: number; title: string; page?: number }>
    is_scanned: boolean
    has_raw_file: boolean
  }
  notes: Array<{
    id: number
    title: string
    content_md: string
    page_ref: string
    node_id?: number | null
    node_title?: string | null
    created_at: string
  }>
  nodes: KnowledgeNode[]
  vocab_words: Array<{
    id: number
    word: string
    phonetic: string
    meaning: string
    mastery_level: string
  }>
  question_stats: {
    total: number
    wrong_questions: number
  }
}

interface GraphNode {
  id: string
  raw_id: number
  kind: 'node' | 'material'
  label: string
  subject?: string
  summary?: string
  mastery?: number
  q_count?: number
  wrong_count?: number
  file_type?: string
  source_material_id?: number | null
}

interface GraphData {
  nodes: GraphNode[]
  edges: Array<{ source: string; target: string; relation: string }>
  subjects: string[]
}

interface NodeDetailPayload {
  node: KnowledgeNode
  materials: Array<{ id: number; title: string; subject: string; file_type: string }>
  notes: Array<{ id: number; title: string; content_md: string; page_ref: string }>
  questions: Array<{ id: number; q_type: string; stem: string; wrong_count: number; attempt_count: number }>
  children: Array<{ id: number; title: string; mastery: number; summary: string }>
}

interface ExternalInfo {
  external_dir: string
  supported_extensions: string[]
  total_supported_files: number
  pending_new_files: number
}

export function LibraryPage() {
  const [searchParams, setSearchParams] = useSearchParams()
  const navigate = useNavigate()
  const toast = useToast()
  const { openTutorWithContext } = useTutor()

  const [tab, setTab] = useState<'reader' | 'graph'>(() =>
    searchParams.get('tab') === 'graph' ? 'graph' : 'reader',
  )
  const [materials, setMaterials] = useState<MaterialSummary[]>([])
  const [materialSubjects, setMaterialSubjects] = useState<string[]>([])
  const [filterSubject, setFilterSubject] = useState('')
  const [searchQ, setSearchQ] = useState('')
  const [subjectInput, setSubjectInput] = useState('考研综合')
  const [selectedId, setSelectedId] = useState<number | null>(() => {
    const m = searchParams.get('material')
    return m ? Number(m) : null
  })
  const [detail, setDetail] = useState<MaterialDetail | null>(null)
  const [readerView, setReaderView] = useState<'text' | 'pdf'>('text')
  const [uploading, setUploading] = useState(false)
  const [dragOver, setDragOver] = useState(false)
  const [aiBusy, setAiBusy] = useState(false)

  // 扫描版 PDF 视觉 OCR 参数
  const [ocrStartPage, setOcrStartPage] = useState(1)
  const [ocrMaxPages, setOcrMaxPages] = useState(5)
  const [ocrBusy, setOcrBusy] = useState(false)

  // 外部目录扫描信息
  const [showExternalPanel, setShowExternalPanel] = useState(false)
  const [externalInfo, setExternalInfo] = useState<ExternalInfo | null>(null)
  const [scanBusy, setScanBusy] = useState(false)
  const [lastScanFailures, setLastScanFailures] = useState<Array<{ file: string; reason: string }>>([])

  // 随手笔记表单
  const [noteTitle, setNoteTitle] = useState('')
  const [noteContent, setNoteContent] = useState('')
  const [noteRef, setNoteRef] = useState('')
  const [noteNodeId, setNoteNodeId] = useState<string>('')

  // 划词查词与一键入生词本
  const [selectedWord, setSelectedWord] = useState('')
  const [wordLookupInfo, setWordLookupInfo] = useState<{ word: string; phonetic: string; meaning: string } | null>(null)

  // 知识图谱状态与交互缩放/平移
  const [graph, setGraph] = useState<GraphData>({ nodes: [], edges: [], subjects: [] })
  const [graphSubject, setGraphSubject] = useState('')
  const [nodesList, setNodesList] = useState<KnowledgeNode[]>([])
  const [selectedNodeId, setSelectedNodeId] = useState<number | null>(() => {
    const nd = searchParams.get('node')
    return nd ? Number(nd) : null
  })
  const [nodeDetail, setNodeDetail] = useState<NodeDetailPayload | null>(null)
  const [newNodeTitle, setNewNodeTitle] = useState('')
  const [newNodeSummary, setNewNodeSummary] = useState('')

  // 图谱缩放/平移状态
  const [zoom, setZoom] = useState(1)
  const [pan, setPan] = useState({ x: 0, y: 0 })
  const draggingRef = useRef<{ active: boolean; startX: number; startY: number; origX: number; origY: number }>({
    active: false,
    startX: 0,
    startY: 0,
    origX: 0,
    origY: 0,
  })

  const loadMaterials = useCallback(async () => {
    const params = new URLSearchParams()
    if (searchQ.trim()) params.set('q', searchQ.trim())
    if (filterSubject.trim()) params.set('subject', filterSubject.trim())
    const res = await apiRequest<{ items: MaterialSummary[]; subjects: string[] }>(
      `/api/materials?${params.toString()}`,
    )
    setMaterials(res.items)
    setMaterialSubjects(res.subjects || [])
    if (res.items.length > 0 && selectedId === null) {
      setSelectedId(res.items[0].id)
    }
  }, [searchQ, filterSubject, selectedId])

  const loadGraph = useCallback(async () => {
    const qs = graphSubject ? `?subject=${encodeURIComponent(graphSubject)}` : ''
    const [gRes, nRes] = await Promise.all([
      apiRequest<GraphData>(`/api/knowledge/graph${qs}`),
      apiRequest<{ items: KnowledgeNode[] }>(`/api/knowledge/nodes${qs}`),
    ])
    setGraph(gRes)
    setNodesList(nRes.items)
  }, [graphSubject])

  const loadMaterialDetail = useCallback(
    async (matId: number) => {
      try {
        const res = await apiRequest<MaterialDetail>(`/api/materials/${matId}`)
        setDetail(res)
        // 若是扫描版 PDF 且无文本，默认切到原件 PDF 视图让用户直接可见
        if (res.item.file_type === 'pdf' && res.item.is_scanned && !res.item.content_text.trim()) {
          setReaderView('pdf')
        } else {
          setReaderView('text')
        }
        setSearchParams(
          tab === 'graph' ? { tab: 'graph', material: String(matId) } : { material: String(matId) },
          { replace: true },
        )
      } catch {
        setDetail(null)
      }
    },
    [setSearchParams, tab],
  )

  const loadNodeDetail = useCallback(async (nodeId: number) => {
    try {
      const res = await apiRequest<NodeDetailPayload>(`/api/knowledge/nodes/${nodeId}/detail`)
      setNodeDetail(res)
    } catch {
      setNodeDetail(null)
    }
  }, [])

  useEffect(() => {
    loadMaterials().catch((e) => toast.error(e instanceof Error ? e.message : '加载资料失败'))
  }, [loadMaterials, toast])

  useEffect(() => {
    loadGraph().catch(() => {})
  }, [loadGraph])

  useEffect(() => {
    if (!selectedId) {
      setDetail(null)
      return
    }
    loadMaterialDetail(selectedId)
  }, [selectedId, loadMaterialDetail])

  useEffect(() => {
    if (!selectedNodeId) {
      setNodeDetail(null)
      return
    }
    loadNodeDetail(selectedNodeId)
  }, [selectedNodeId, loadNodeDetail])

  const uploadFilesBatch = async (files: FileList | File[]) => {
    const list = Array.from(files)
    if (list.length === 0) return
    setUploading(true)
    let okCount = 0
    let totalLinks = 0
    let lastId: number | null = null
    const errors: string[] = []

    for (const file of list) {
      try {
        const fd = new FormData()
        fd.append('file', file)
        fd.append('subject', subjectInput.trim() || '默认专题')
        const res = await apiRequest<{
          imported_count: number
          links_created: number
          is_scanned?: boolean
          item?: { id: number; title: string }
          items?: Array<{ id: number; title: string }>
        }>('/api/materials/upload', { method: 'POST', body: fd })
        okCount += res.imported_count
        totalLinks += res.links_created
        lastId = res.item?.id ?? res.items?.[0]?.id ?? lastId
        if (res.is_scanned) {
          toast.warning(`「${file.name}」为纯图片扫描版 PDF，已自动为你开启原件预览，可按需点击 AI 视觉提取文字！`)
        }
      } catch (err) {
        errors.push(`${file.name}：${err instanceof Error ? err.message : '导入失败'}`)
      }
    }

    if (okCount > 0) {
      toast.success(`成功导入 ${okCount} 份资料并自动入图谱${totalLinks > 0 ? `（含 ${totalLinks} 条双链）` : ''}`)
      window.dispatchEvent(new CustomEvent('jixiu:study-updated'))
      await loadMaterials()
      await loadGraph()
      if (lastId) setSelectedId(lastId)
    }
    if (errors.length > 0) {
      toast.error(`部分文件未能导入：${errors.join('；')}`)
    }
    setUploading(false)
  }

  const handleUploadInput = async (e: React.ChangeEvent<HTMLInputElement>) => {
    if (e.target.files) {
      await uploadFilesBatch(e.target.files)
    }
    e.target.value = ''
  }

  const handleToggleExternalPanel = async () => {
    const next = !showExternalPanel
    setShowExternalPanel(next)
    if (next) {
      try {
        const info = await apiRequest<ExternalInfo>('/api/materials/external-info')
        setExternalInfo(info)
      } catch {
        // ignore
      }
    }
  }

  const handleScanExternal = async () => {
    setScanBusy(true)
    setLastScanFailures([])
    try {
      const res = await apiRequest<{
        external_dir: string
        scanned_count: number
        imported_count: number
        skipped_count: number
        links_created: number
        failed_files: Array<{ file: string; reason: string }>
      }>(`/api/materials/scan-external?subject=${encodeURIComponent(subjectInput.trim() || 'NAS资料库')}`, {
        method: 'POST',
      })
      setLastScanFailures(res.failed_files || [])
      if (res.imported_count > 0) {
        toast.success(`扫描完成：新导入 ${res.imported_count} 份资料，新增双链 ${res.links_created} 条！`)
        window.dispatchEvent(new CustomEvent('jixiu:study-updated'))
      } else if (res.scanned_count === 0) {
        toast.info(`外部目录中暂未发现新文件，请先将文件放入：${res.external_dir}`)
      } else {
        toast.info(`扫描发现 ${res.scanned_count} 份文件（均已入库，跳过 ${res.skipped_count} 份）`)
      }
      if (res.failed_files?.length) {
        toast.warning(`有 ${res.failed_files.length} 个文件解析失败，详见下方说明`)
      }
      await loadMaterials()
      await loadGraph()
      const info = await apiRequest<ExternalInfo>('/api/materials/external-info')
      setExternalInfo(info)
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '扫描外部目录失败')
    } finally {
      setScanBusy(false)
    }
  }

  const handleOcrPdf = async () => {
    if (!selectedId || ocrBusy) return
    setOcrBusy(true)
    try {
      const res = await apiRequest<{ pages_processed: number[]; model_used: string; text_length: number }>(
        `/api/materials/${selectedId}/ocr`,
        {
          method: 'POST',
          body: JSON.stringify({
            start_page: ocrStartPage,
            max_pages: ocrMaxPages,
            append: true,
          }),
        },
      )
      toast.success(
        `AI 视觉识别完成（第 ${res.pages_processed[0]}~${res.pages_processed[res.pages_processed.length - 1]} 页，共提取 ${res.text_length} 字），现在可拆解知识树与出题了！`,
      )
      setOcrStartPage((p) => p + res.pages_processed.length)
      await loadMaterialDetail(selectedId)
      setReaderView('text')
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'AI 视觉识别失败')
    } finally {
      setOcrBusy(false)
    }
  }

  const handleAiOutline = async () => {
    if (!selectedId || aiBusy) return
    setAiBusy(true)
    try {
      const res = await apiRequest<{ created_node_ids: number[]; updated_node_ids: number[] }>(
        `/api/materials/${selectedId}/ai-outline?subject=${encodeURIComponent(
          detail?.item.subject || subjectInput,
        )}&save_to_tree=true`,
        { method: 'POST' },
      )
      toast.success(
        `AI 拆解完成：新增 ${res.created_node_ids.length} 个考点，合并更新 ${res.updated_node_ids.length} 个已有节点（已自动去重）`,
      )
      window.dispatchEvent(new CustomEvent('jixiu:study-updated'))
      await loadMaterialDetail(selectedId)
      await loadGraph()
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'AI 拆解失败')
    } finally {
      setAiBusy(false)
    }
  }

  const handleAiGenQuiz = async (targetNodeId?: number, targetNodeTitle?: string) => {
    if (aiBusy) return
    if (!selectedId && !targetNodeId) return
    setAiBusy(true)
    try {
      const res = await apiRequest<{ saved_ids: number[]; bound_node_id: number | null }>(
        '/api/questions/ai-generate',
        {
          method: 'POST',
          body: JSON.stringify({
            material_id: targetNodeId ? undefined : selectedId,
            node_id: targetNodeId ?? undefined,
            subject: detail?.item.subject || nodeDetail?.node.subject || subjectInput,
            q_types: ['single', 'essay'],
            count: 4,
            save_directly: true,
          }),
        },
      )
      toast.success(
        `已${targetNodeTitle ? `围绕考点「${targetNodeTitle}」` : '基于当前资料'}生成 ${res.saved_ids.length} 道考题并自动绑定知识节点！`,
      )
      window.dispatchEvent(new CustomEvent('jixiu:study-updated'))
      if (selectedId) await loadMaterialDetail(selectedId)
      if (selectedNodeId) await loadNodeDetail(selectedNodeId)
      await loadGraph()
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'AI 出题失败')
    } finally {
      setAiBusy(false)
    }
  }

  const handleSaveNote = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!selectedId || !noteTitle.trim() || !noteContent.trim()) return
    try {
      const res = await apiRequest<{ links_created: number }>('/api/notes', {
        method: 'POST',
        body: JSON.stringify({
          material_id: selectedId,
          node_id: noteNodeId ? Number(noteNodeId) : null,
          title: noteTitle,
          content_md: noteContent,
          page_ref: noteRef,
        }),
      })
      toast.success(
        res.links_created > 0
          ? `摘录已保存，并自动解析 ${res.links_created} 条 [[双链]] 接入知识图谱！`
          : '摘录笔记已保存',
      )
      setNoteTitle('')
      setNoteContent('')
      setNoteRef('')
      window.dispatchEvent(new CustomEvent('jixiu:study-updated'))
      await loadMaterialDetail(selectedId)
      await loadGraph()
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '保存摘录失败')
    }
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
          setWordLookupInfo({ word: sel, phonetic: '', meaning: '离线词典未收录，可收藏后补充释义' })
        }
      } catch {
        // ignore
      }
    }
  }

  const handleAddWordToVocab = async () => {
    if (!wordLookupInfo) return
    try {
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
      toast.success(`已将「${wordLookupInfo.word}」收录进本资料专属生词本与单词监督中心！`)
      setWordLookupInfo(null)
      setSelectedWord('')
      window.dispatchEvent(new CustomEvent('jixiu:study-updated'))
      if (selectedId) await loadMaterialDetail(selectedId)
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '收录生词失败')
    }
  }

  const handleCreateNode = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!newNodeTitle.trim()) return
    try {
      const res = await apiRequest<{ item: KnowledgeNode }>('/api/knowledge/nodes', {
        method: 'POST',
        body: JSON.stringify({
          subject: graphSubject || subjectInput,
          title: newNodeTitle,
          summary: newNodeSummary,
        }),
      })
      setNewNodeTitle('')
      setNewNodeSummary('')
      toast.success(`已添加知识节点 [[${res.item.title}]]`)
      await loadGraph()
      setSelectedNodeId(res.item.id)
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '创建节点失败')
    }
  }

  const handleUpdateMastery = async (nodeId: number, mastery: number) => {
    try {
      await apiRequest(`/api/knowledge/nodes/${nodeId}`, {
        method: 'PUT',
        body: JSON.stringify({ mastery }),
      })
      toast.success(`已更新节点掌握度为 ${mastery}%`)
      window.dispatchEvent(new CustomEvent('jixiu:study-updated'))
      await loadNodeDetail(nodeId)
      await loadGraph()
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '更新掌握度失败')
    }
  }

  const handleWikilinkClick = (targetTitle: string) => {
    const found = nodesList.find((n) => n.title === targetTitle)
    if (found) {
      setTab('graph')
      setSelectedNodeId(found.id)
      toast.info(`已跳转定位双链知识点：[[${found.title}]]`)
    } else {
      toast.info(`双链节点 [[${targetTitle}]]`)
    }
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-xl font-bold text-slate-900">学习资料与 Obsidian 知识图谱</h2>
          <p className="text-xs text-slate-500">
            支持 PDF（含原件预览与扫描 OCR）、PPTX 课件、Word、Excel、Obsidian Markdown 及 .zip，上传即自动归专题入图谱
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <input
            type="text"
            value={subjectInput}
            onChange={(e) => setSubjectInput(e.target.value)}
            placeholder="归属专题名"
            className="w-28 rounded-xl border border-slate-200 bg-white px-3 py-1.5 text-xs"
            title="上传资料与建节点时默认归入该专题"
          />
          <label className="flex cursor-pointer items-center gap-1.5 rounded-xl bg-brand-600 px-3.5 py-2 text-xs font-medium text-white shadow-sm hover:bg-brand-700">
            <Upload className="h-3.5 w-3.5" />
            {uploading ? '导入解析中…' : '上传资料 / 课件'}
            <input
              type="file"
              multiple
              accept=".pdf,.docx,.pptx,.xlsx,.md,.markdown,.txt,.zip"
              onChange={handleUploadInput}
              className="hidden"
            />
          </label>
          <button
            onClick={handleToggleExternalPanel}
            className={`flex items-center gap-1.5 rounded-xl border px-3 py-2 text-xs font-medium ${
              showExternalPanel
                ? 'border-brand-300 bg-brand-50 text-brand-700'
                : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
            }`}
          >
            <FolderOpen className="h-3.5 w-3.5" />
            外部目录扫描
          </button>
          <div className="flex rounded-xl border border-slate-200 bg-white p-0.5 text-xs">
            <button
              onClick={() => setTab('reader')}
              className={`rounded-lg px-3 py-1.5 font-medium ${
                tab === 'reader' ? 'bg-slate-900 text-white' : 'text-slate-600'
              }`}
            >
              资料阅读与联动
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

      {/* 外部挂载目录清晰引导面板（消除用户不知往哪放文件的痛点） */}
      {showExternalPanel && (
        <div className="rounded-2xl border border-slate-200 bg-white p-4 text-xs shadow-sm">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="space-y-1">
              <div className="font-semibold text-slate-900">大文件 / 本地文件夹免复制直接挂载</div>
              <p className="text-slate-600">
                请将本地 PDF / PPTX / Word / Excel / Markdown 放入主机目录：
                <code className="ml-1 rounded bg-slate-100 px-1.5 py-0.5 text-[11px] text-brand-700">
                  {externalInfo?.external_dir || 'data/external_materials'}
                </code>
              </p>
              {externalInfo && (
                <p className="text-slate-500">
                  当前目录已支持文件：{externalInfo.total_supported_files} 份 · 待新导入：
                  <strong className="text-brand-700">{externalInfo.pending_new_files} 份</strong>
                  （手机端推荐直接点上方「上传资料 / 课件」上传，更方便！）
                </p>
              )}
            </div>
            <button
              onClick={handleScanExternal}
              disabled={scanBusy}
              className="flex shrink-0 items-center gap-1.5 rounded-xl bg-slate-900 px-4 py-2 font-medium text-white hover:bg-slate-800 disabled:opacity-50"
            >
              <RotateCw className={`h-3.5 w-3.5 ${scanBusy ? 'animate-spin' : ''}`} />
              {scanBusy ? '正在扫描…' : '立即扫描该目录'}
            </button>
          </div>
          {lastScanFailures.length > 0 && (
            <div className="mt-3 rounded-xl border border-rose-200 bg-rose-50 p-3 text-rose-800">
              <div className="font-semibold">以下文件未能解析（其余有效文件已正常入库）：</div>
              <ul className="mt-1 space-y-0.5">
                {lastScanFailures.map((f, i) => (
                  <li key={i}>
                    • {f.file}：{f.reason}
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>
      )}

      {/* 划词即时离线释义浮条 */}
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
              + 收录进本资料生词本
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
          {/* 左侧资料清单（含拖拽上传区 + 专题筛选） */}
          <div
            onDragOver={(e) => {
              e.preventDefault()
              setDragOver(true)
            }}
            onDragLeave={() => setDragOver(false)}
            onDrop={async (e) => {
              e.preventDefault()
              setDragOver(false)
              if (e.dataTransfer.files?.length) {
                await uploadFilesBatch(e.dataTransfer.files)
              }
            }}
            className={`rounded-2xl border bg-white p-3 shadow-sm transition lg:col-span-3 ${
              dragOver ? 'border-brand-500 ring-2 ring-brand-200' : 'border-slate-200'
            }`}
          >
            <div className="mb-2 space-y-2">
              <div className="relative">
                <Search className="absolute left-2.5 top-2.5 h-3.5 w-3.5 text-slate-400" />
                <input
                  value={searchQ}
                  onChange={(e) => setSearchQ(e.target.value)}
                  placeholder="检索资料标题或正文…"
                  className="w-full rounded-xl border border-slate-200 bg-slate-50 py-1.5 pl-8 pr-3 text-xs focus:border-brand-500 focus:outline-none"
                />
              </div>
              {materialSubjects.length > 0 && (
                <select
                  value={filterSubject}
                  onChange={(e) => setFilterSubject(e.target.value)}
                  className="w-full rounded-xl border border-slate-200 bg-white px-2.5 py-1.5 text-xs"
                >
                  <option value="">全部专题 ({materials.length})</option>
                  {materialSubjects.map((s) => (
                    <option key={s} value={s}>
                      专题：{s}
                    </option>
                  ))}
                </select>
              )}
            </div>

            <div className="max-h-[60vh] space-y-1.5 overflow-y-auto">
              {materials.length === 0 && (
                <div className="rounded-xl border border-dashed border-slate-200 px-3 py-8 text-center text-xs text-slate-400">
                  暂无资料
                  <p className="mt-1 text-[11px]">支持把 PDF / PPTX / DOCX / XLSX / MD 拖拽到此上传</p>
                </div>
              )}
              {materials.map((m) => (
                <div
                  key={m.id}
                  onClick={() => setSelectedId(m.id)}
                  className={`flex cursor-pointer items-center justify-between rounded-xl px-3 py-2 text-xs transition ${
                    selectedId === m.id
                      ? 'bg-brand-50 text-brand-700 ring-1 ring-brand-200'
                      : 'text-slate-700 hover:bg-slate-50'
                  }`}
                >
                  <div className="min-w-0 flex-1 pr-2">
                    <div className="flex items-center gap-1.5 truncate font-medium">
                      <FileText className="h-3.5 w-3.5 shrink-0" />
                      <span className="truncate">{m.title}</span>
                    </div>
                    <div className="mt-1 flex flex-wrap items-center gap-1.5 text-[10px] text-slate-400">
                      <span className="rounded bg-slate-100 px-1.5 py-0.5 uppercase text-slate-600">
                        {m.is_scanned ? '扫描PDF' : m.file_type}
                      </span>
                      <span>{m.subject || '默认专题'}</span>
                      {(m.node_count ?? 0) > 0 && <span>· {m.node_count}考点</span>}
                      {(m.vocab_count ?? 0) > 0 && <span>· {m.vocab_count}生词</span>}
                    </div>
                  </div>
                  <button
                    onClick={async (e) => {
                      e.stopPropagation()
                      if (!window.confirm(`确定删除资料「${m.title}」吗？`)) return
                      try {
                        await apiRequest(`/api/materials/${m.id}`, { method: 'DELETE' })
                        if (selectedId === m.id) setSelectedId(null)
                        toast.info(`已删除资料「${m.title}」`)
                        window.dispatchEvent(new CustomEvent('jixiu:study-updated'))
                        loadMaterials()
                        loadGraph()
                      } catch (err) {
                        toast.error(err instanceof Error ? err.message : '删除失败')
                      }
                    }}
                    className="shrink-0 rounded p-1 text-slate-400 hover:bg-rose-50 hover:text-rose-600"
                    title="删除资料"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </div>
              ))}
            </div>
          </div>

          {/* 中央原文阅读区（支持文本与原件 PDF 切换 + 扫描件按需视觉 OCR） */}
          <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm lg:col-span-5">
            {!detail ? (
              <div className="py-20 text-center text-sm text-slate-400">
                请在左侧选择或拖入上传一份学习资料（支持 PDF / PPTX / DOCX / XLSX / MD / ZIP）
              </div>
            ) : (
              <div>
                <div className="mb-3 flex flex-wrap items-start justify-between gap-2 border-b border-slate-100 pb-3">
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <h3 className="text-base font-bold text-slate-900">{detail.item.title}</h3>
                      <span className="rounded bg-brand-50 px-2 py-0.5 text-[10px] font-medium text-brand-700">
                        {detail.item.subject || '默认专题'}
                      </span>
                    </div>
                    <p className="mt-0.5 text-[11px] text-slate-400">
                      在文本视图中划选英文单词可即时离线查词{selectedWord ? ` · 已选 "${selectedWord}"` : ''}
                    </p>
                  </div>

                  <div className="flex flex-wrap gap-1.5">
                    {detail.item.file_type === 'pdf' && detail.item.has_raw_file && (
                      <button
                        onClick={() => setReaderView(readerView === 'pdf' ? 'text' : 'pdf')}
                        className="flex items-center gap-1 rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-100"
                      >
                        <Eye className="h-3.5 w-3.5" />
                        {readerView === 'pdf' ? '切回文本视图' : '原件 PDF 阅读'}
                      </button>
                    )}
                    <button
                      onClick={handleAiOutline}
                      disabled={aiBusy}
                      className="flex items-center gap-1 rounded-lg bg-indigo-50 px-2.5 py-1.5 text-xs font-medium text-indigo-700 hover:bg-indigo-100 disabled:opacity-50"
                    >
                      <Sparkles className="h-3.5 w-3.5" />
                      {aiBusy ? '处理中…' : 'AI 拆解进知识树'}
                    </button>
                    <button
                      onClick={() => handleAiGenQuiz()}
                      disabled={aiBusy}
                      className="flex items-center gap-1 rounded-lg bg-emerald-50 px-2.5 py-1.5 text-xs font-medium text-emerald-700 hover:bg-emerald-100 disabled:opacity-50"
                    >
                      <BookPlus className="h-3.5 w-3.5" />
                      AI 依此出题
                    </button>
                    <button
                      onClick={() =>
                        openTutorWithContext(detail.item.title, detail.item.content_text.slice(0, 6000), {
                          sessionKey: `material:${detail.item.id}`,
                          materialId: detail.item.id,
                          subject: detail.item.subject,
                        })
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
                      导出索引卡
                    </button>
                    {detail.item.has_raw_file && (
                      <a
                        href={buildMaterialRawUrl(detail.item.id, true)}
                        className="flex items-center gap-1 rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
                      >
                        下载原件
                      </a>
                    )}
                  </div>
                </div>

                {/* 扫描版 PDF 视觉提取提示横幅 */}
                {detail.item.file_type === 'pdf' && detail.item.is_scanned && (
                  <div className="mb-3 rounded-xl border border-amber-200 bg-amber-50 p-3 text-xs text-amber-900">
                    <div className="font-semibold">检测到该 PDF 为纯图片扫描版（无可选文字层）</div>
                    <p className="mt-0.5 text-[11px] text-amber-800">
                      你可以直接在「原件 PDF 阅读」清晰查看，或按页调用已配置的多模态 AI（如 Gemini）提取文字，提取后即可使用 AI 拆解知识树与智能出题：
                    </p>
                    <div className="mt-2 flex flex-wrap items-center gap-2">
                      <span>从第</span>
                      <input
                        type="number"
                        min={1}
                        value={ocrStartPage}
                        onChange={(e) => setOcrStartPage(Math.max(1, Number(e.target.value)))}
                        className="w-14 rounded-lg border border-amber-300 bg-white px-2 py-1"
                      />
                      <span>页起，提取</span>
                      <input
                        type="number"
                        min={1}
                        max={8}
                        value={ocrMaxPages}
                        onChange={(e) => setOcrMaxPages(Math.min(8, Math.max(1, Number(e.target.value))))}
                        className="w-12 rounded-lg border border-amber-300 bg-white px-2 py-1"
                      />
                      <span>页</span>
                      <button
                        onClick={handleOcrPdf}
                        disabled={ocrBusy}
                        className="ml-auto inline-flex items-center gap-1 rounded-lg bg-amber-600 px-3 py-1.5 font-medium text-white hover:bg-amber-700 disabled:opacity-50"
                      >
                        <ScanText className="h-3.5 w-3.5" />
                        {ocrBusy ? '视觉提取中…' : 'AI 视觉提取文字'}
                      </button>
                    </div>
                  </div>
                )}

                {readerView === 'pdf' && detail.item.file_type === 'pdf' && detail.item.has_raw_file ? (
                  <iframe
                    src={buildMaterialRawUrl(detail.item.id, false)}
                    title={detail.item.title}
                    className="h-[64vh] w-full rounded-xl border border-slate-200 bg-slate-50"
                  />
                ) : (
                  <div onMouseUp={handleTextMouseUp} className="max-h-[62vh] overflow-y-auto pr-2">
                    <MarkdownRenderer
                      content={
                        detail.item.content_text ||
                        '_正文暂无提取文本，若是扫描 PDF 可切换「原件 PDF 阅读」或点击上方「AI 视觉提取文字」_'
                      }
                      onWikilinkClick={handleWikilinkClick}
                    />
                  </div>
                )}
              </div>
            )}
          </div>

          {/* 右侧：随手摘录 + 关联知识点 + 本篇生词与考题闭环 */}
          <div className="space-y-4 lg:col-span-4">
            {/* 本资料联动学习资产（直通考场 & 单词本） */}
            {detail && (
              <div className="grid grid-cols-2 gap-2.5">
                <button
                  onClick={() => navigate(`/exam?material_id=${detail.item.id}`)}
                  className="flex flex-col rounded-2xl border border-slate-200 bg-white p-3 text-left shadow-sm transition hover:border-brand-300"
                >
                  <div className="flex items-center justify-between text-[11px] text-slate-500">
                    <span>本资料关联考题</span>
                    <GraduationCap className="h-3.5 w-3.5 text-indigo-600" />
                  </div>
                  <div className="mt-1 text-lg font-bold text-slate-900">
                    {detail.question_stats.total}{' '}
                    <span className="text-[11px] font-normal text-rose-600">
                      (错 {detail.question_stats.wrong_questions})
                    </span>
                  </div>
                  <span className="mt-0.5 text-[11px] text-brand-600">点击定向刷本篇题 →</span>
                </button>

                <button
                  onClick={() => navigate(`/vocab?material_id=${detail.item.id}`)}
                  className="flex flex-col rounded-2xl border border-slate-200 bg-white p-3 text-left shadow-sm transition hover:border-brand-300"
                >
                  <div className="flex items-center justify-between text-[11px] text-slate-500">
                    <span>本篇划词生词本</span>
                    <Languages className="h-3.5 w-3.5 text-emerald-600" />
                  </div>
                  <div className="mt-1 text-lg font-bold text-slate-900">{detail.vocab_words.length} 词</div>
                  <span className="mt-0.5 text-[11px] text-brand-600">点击专背本篇生词 →</span>
                </button>
              </div>
            )}

            {/* 关联知识点列表（可一键出题/刷题/看图谱） */}
            <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
              <div className="mb-2 flex items-center justify-between">
                <h4 className="text-sm font-semibold text-slate-900">
                  关联知识点 ({detail?.nodes.length ?? 0})
                </h4>
                {detail && detail.nodes.length > 0 && (
                  <button
                    onClick={() => {
                      setGraphSubject(detail.item.subject || '')
                      setSelectedNodeId(detail.nodes[0].id)
                      setTab('graph')
                    }}
                    className="text-[11px] text-brand-600 hover:underline"
                  >
                    在图谱查看 →
                  </button>
                )}
              </div>
              <div className="max-h-48 space-y-1.5 overflow-y-auto">
                {detail?.nodes.map((nd) => (
                  <div
                    key={nd.id}
                    className="flex items-center justify-between gap-2 rounded-lg bg-slate-50 px-3 py-2 text-xs"
                  >
                    <button
                      onClick={() => {
                        setSelectedNodeId(nd.id)
                        setTab('graph')
                      }}
                      className="min-w-0 flex-1 truncate text-left font-medium text-slate-800 hover:text-brand-700"
                    >
                      [[{nd.title}]]
                    </button>
                    <div className="flex shrink-0 items-center gap-1.5 text-[11px]">
                      <span className="text-brand-600">{nd.mastery}%</span>
                      {(nd.q_count ?? 0) > 0 ? (
                        <button
                          onClick={() => navigate(`/exam?node_id=${nd.id}`)}
                          className="rounded bg-indigo-50 px-1.5 py-0.5 text-indigo-700 hover:bg-indigo-100"
                        >
                          刷{nd.q_count}题
                        </button>
                      ) : (
                        <button
                          disabled={aiBusy}
                          onClick={() => handleAiGenQuiz(nd.id, nd.title)}
                          className="rounded bg-emerald-50 px-1.5 py-0.5 text-emerald-700 hover:bg-emerald-100"
                        >
                          +出题
                        </button>
                      )}
                    </div>
                  </div>
                ))}
                {(!detail || detail.nodes.length === 0) && (
                  <p className="text-xs text-slate-400">可点击上方「AI 拆解进知识树」自动提炼考点</p>
                )}
              </div>
            </div>

            {/* 本篇收藏生词预览 */}
            {detail && detail.vocab_words.length > 0 && (
              <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
                <h4 className="mb-2 text-sm font-semibold text-slate-900">本篇生词速览</h4>
                <div className="flex flex-wrap gap-1.5">
                  {detail.vocab_words.slice(0, 14).map((w) => (
                    <span
                      key={w.id}
                      title={w.meaning}
                      className="rounded-lg border border-slate-200 bg-slate-50 px-2 py-1 text-[11px] text-slate-700"
                    >
                      <strong>{w.word}</strong>
                    </span>
                  ))}
                </div>
              </div>
            )}

            {/* 随手学习摘录（支持 [[双链]] 自动写入图谱） */}
            <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
              <h4 className="mb-2 text-sm font-semibold text-slate-900">随手学习摘录（支持 [[双链]] 自动入图谱）</h4>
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
                {detail && detail.nodes.length > 0 && (
                  <select
                    value={noteNodeId}
                    onChange={(e) => setNoteNodeId(e.target.value)}
                    className="w-full rounded-xl border border-slate-200 px-3 py-1.5 text-xs text-slate-700"
                  >
                    <option value="">（可选）绑定到某个知识节点</option>
                    {detail.nodes.map((nd) => (
                      <option key={nd.id} value={nd.id}>
                        关联考点：{nd.title}
                      </option>
                    ))}
                  </select>
                )}
                <textarea
                  rows={3}
                  value={noteContent}
                  onChange={(e) => setNoteContent(e.target.value)}
                  placeholder="写下心得，输入 [[知识点名称]] 将自动接入知识图谱并带回 Obsidian…"
                  className="w-full rounded-xl border border-slate-200 px-3 py-2 text-xs"
                />
                <button
                  type="submit"
                  disabled={!selectedId}
                  className="w-full rounded-xl bg-slate-900 py-1.5 text-xs font-medium text-white hover:bg-slate-800 disabled:opacity-40"
                >
                  保存摘录并同步双链
                </button>
              </form>

              <div className="mt-3 max-h-48 space-y-2 overflow-y-auto">
                {detail?.notes.map((n) => (
                  <div key={n.id} className="rounded-xl border border-slate-100 bg-slate-50 p-2.5 text-xs">
                    <div className="flex items-center justify-between font-semibold text-slate-800">
                      <span className="truncate">
                        {n.title} {n.page_ref ? `(${n.page_ref})` : ''}
                      </span>
                      <button
                        onClick={async () => {
                          await apiRequest(`/api/notes/${n.id}`, { method: 'DELETE' })
                          if (selectedId) await loadMaterialDetail(selectedId)
                          toast.info('已删除摘录')
                        }}
                        className="ml-2 shrink-0 text-slate-400 hover:text-rose-600"
                      >
                        删除
                      </button>
                    </div>
                    {n.node_title && (
                      <div className="mt-0.5 text-[10px] text-indigo-600">关联考点：[[{n.node_title}]]</div>
                    )}
                    <p className="mt-1 whitespace-pre-wrap text-slate-600">{n.content_md}</p>
                  </div>
                ))}
              </div>
            </div>
          </div>
        </div>
      ) : (
        /* 交互式知识图谱与右侧节点聚合工作台 */
        <div className="grid gap-6 lg:grid-cols-12">
          <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm lg:col-span-8">
            <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-2">
                <h3 className="text-sm font-semibold text-slate-900">交互式知识体系网络</h3>
                <select
                  value={graphSubject}
                  onChange={(e) => setGraphSubject(e.target.value)}
                  className="rounded-xl border border-slate-200 px-2.5 py-1 text-xs"
                >
                  <option value="">全部专题</option>
                  {graph.subjects.map((s) => (
                    <option key={s} value={s}>
                      专题：{s}
                    </option>
                  ))}
                </select>
              </div>
              <div className="flex items-center gap-1.5 text-xs">
                <button
                  onClick={() => setZoom((z) => Math.min(2.2, +(z + 0.2).toFixed(2)))}
                  className="rounded-lg border border-slate-200 p-1.5 hover:bg-slate-50"
                  title="放大"
                >
                  <ZoomIn className="h-3.5 w-3.5" />
                </button>
                <button
                  onClick={() => setZoom((z) => Math.max(0.5, +(z - 0.2).toFixed(2)))}
                  className="rounded-lg border border-slate-200 p-1.5 hover:bg-slate-50"
                  title="缩小"
                >
                  <ZoomOut className="h-3.5 w-3.5" />
                </button>
                <button
                  onClick={() => {
                    setZoom(1)
                    setPan({ x: 0, y: 0 })
                  }}
                  className="rounded-lg border border-slate-200 px-2 py-1 hover:bg-slate-50"
                >
                  重置
                </button>
                <button
                  onClick={() =>
                    downloadFileWithAuth(
                      `/api/obsidian/export/moc?subject=${encodeURIComponent(graphSubject || subjectInput)}`,
                      `${graphSubject || subjectInput}-知识体系MOC.md`,
                    )
                  }
                  className="flex items-center gap-1 rounded-xl border border-slate-200 px-3 py-1.5 font-medium hover:bg-slate-50"
                >
                  <Download className="h-3.5 w-3.5" />
                  导出 MOC
                </button>
              </div>
            </div>

            <div className="mb-2 flex flex-wrap gap-3 text-[11px] text-slate-500">
              <span>方块=学习资料</span>
              <span className="text-emerald-600">● 绿=熟练(≥70%)</span>
              <span className="text-amber-600">● 黄=巩固中(30~69%)</span>
              <span className="text-slate-500">● 灰=薄弱/待学(&lt;30%)</span>
              <span className="ml-auto">支持拖拽平移 · 点击圆点展开右侧联动工作台</span>
            </div>

            {graph.nodes.length === 0 ? (
              <div className="py-20 text-center text-xs text-slate-400">
                暂无知识图谱节点，上传资料会自动生成根节点，也可用 AI 拆解或右侧手动新建
              </div>
            ) : (
              <div
                className="cursor-grab overflow-hidden rounded-xl border border-slate-100 bg-slate-50 active:cursor-grabbing"
                onMouseDown={(e) => {
                  draggingRef.current = {
                    active: true,
                    startX: e.clientX,
                    startY: e.clientY,
                    origX: pan.x,
                    origY: pan.y,
                  }
                }}
                onMouseMove={(e) => {
                  if (!draggingRef.current.active) return
                  setPan({
                    x: draggingRef.current.origX + (e.clientX - draggingRef.current.startX),
                    y: draggingRef.current.origY + (e.clientY - draggingRef.current.startY),
                  })
                }}
                onMouseUp={() => {
                  draggingRef.current.active = false
                }}
                onMouseLeave={() => {
                  draggingRef.current.active = false
                }}
              >
                <svg viewBox="0 0 820 460" className="h-[440px] w-full select-none">
                  {(() => {
                    // 按类型分层排布：资料在外环/左侧，考点按专题聚类在内圈，减少文字重叠
                    const posMap = new Map<string, { x: number; y: number }>()
                    const mats = graph.nodes.filter((n) => n.kind === 'material')
                    const kns = graph.nodes.filter((n) => n.kind === 'node')

                    mats.forEach((m, idx) => {
                      const angle = (idx / Math.max(1, mats.length)) * Math.PI * 2 - Math.PI / 2
                      posMap.set(m.id, {
                        x: 410 + Math.cos(angle) * 305,
                        y: 230 + Math.sin(angle) * 165,
                      })
                    })
                    kns.forEach((k, idx) => {
                      const ring = idx % 2 === 0 ? 1 : 0.58
                      const angle = (idx / Math.max(1, kns.length)) * Math.PI * 2
                      posMap.set(k.id, {
                        x: 410 + Math.cos(angle) * (205 * ring),
                        y: 230 + Math.sin(angle) * (125 * ring),
                      })
                    })

                    return (
                      <g transform={`translate(${pan.x}, ${pan.y}) scale(${zoom})`}>
                        {graph.edges.map((e, i) => {
                          const s = posMap.get(e.source)
                          const t = posMap.get(e.target)
                          if (!s || !t) return null
                          const highlight =
                            selectedNodeId !== null &&
                            (e.source === `node:${selectedNodeId}` || e.target === `node:${selectedNodeId}`)
                          return (
                            <line
                              key={i}
                              x1={s.x}
                              y1={s.y}
                              x2={t.x}
                              y2={t.y}
                              stroke={highlight ? '#0f766e' : '#cbd5e1'}
                              strokeWidth={highlight ? 2.4 : 1.4}
                              strokeDasharray={e.relation === 'wikilink' ? '4 3' : undefined}
                            />
                          )
                        })}
                        {graph.nodes.map((n) => {
                          const p = posMap.get(n.id)!
                          const mastery = n.mastery ?? 0
                          const isSel = n.kind === 'node' && selectedNodeId === n.raw_id
                          const fill =
                            n.kind === 'material'
                              ? '#0f766e'
                              : mastery >= 70
                                ? '#10b981'
                                : mastery >= 30
                                  ? '#f59e0b'
                                  : '#94a3b8'
                          return (
                            <g
                              key={n.id}
                              className="cursor-pointer"
                              onClick={(e) => {
                                e.stopPropagation()
                                if (n.kind === 'material') {
                                  setSelectedId(n.raw_id)
                                  setTab('reader')
                                } else {
                                  setSelectedNodeId(n.raw_id)
                                }
                              }}
                            >
                              {n.kind === 'material' ? (
                                <rect
                                  x={p.x - 11}
                                  y={p.y - 11}
                                  width={22}
                                  height={22}
                                  rx={6}
                                  fill={fill}
                                  stroke="#ffffff"
                                  strokeWidth={2}
                                />
                              ) : (
                                <circle
                                  cx={p.x}
                                  cy={p.y}
                                  r={isSel ? 15 : 11}
                                  fill={fill}
                                  stroke={isSel ? '#0f172a' : '#ffffff'}
                                  strokeWidth={isSel ? 2.5 : 1.8}
                                />
                              )}
                              <text
                                x={p.x}
                                y={p.y + 24}
                                textAnchor="middle"
                                fill="#1e293b"
                                className="text-[11px] font-medium"
                              >
                                {n.label.slice(0, 12)}
                              </text>
                              {n.kind === 'node' && (n.q_count ?? 0) > 0 && (
                                <text
                                  x={p.x}
                                  y={p.y + 3.5}
                                  textAnchor="middle"
                                  fill="#ffffff"
                                  className="text-[9px] font-bold"
                                >
                                  {n.q_count}
                                </text>
                              )}
                            </g>
                          )
                        })}
                      </g>
                    )
                  })()}
                </svg>
              </div>
            )}
          </div>

          {/* 右侧：选中节点详情工作台 + 新建与全部节点列表 */}
          <div className="space-y-4 lg:col-span-4">
            {nodeDetail ? (
              <div className="rounded-2xl border border-brand-200 bg-white p-4 shadow-sm">
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <span className="rounded bg-brand-50 px-2 py-0.5 text-[10px] font-semibold text-brand-700">
                      {nodeDetail.node.subject}
                    </span>
                    <h4 className="mt-1 text-base font-bold text-slate-900">[[{nodeDetail.node.title}]]</h4>
                  </div>
                  <button
                    onClick={() => setSelectedNodeId(null)}
                    className="text-xs text-slate-400 hover:text-slate-700"
                  >
                    收起
                  </button>
                </div>

                {nodeDetail.node.summary && (
                  <p className="mt-2 rounded-lg bg-slate-50 p-2.5 text-xs leading-relaxed text-slate-600">
                    {nodeDetail.node.summary}
                  </p>
                )}

                {/* 掌握度交互滑块 */}
                <div className="mt-3 text-xs">
                  <div className="mb-1 flex justify-between">
                    <span className="text-slate-500">当前掌握度（做题自动更新 / 可手动微调）</span>
                    <span className="font-bold text-brand-700">{nodeDetail.node.mastery}%</span>
                  </div>
                  <input
                    type="range"
                    min={0}
                    max={100}
                    step={5}
                    value={nodeDetail.node.mastery}
                    onChange={(e) => handleUpdateMastery(nodeDetail.node.id, Number(e.target.value))}
                    className="w-full accent-brand-600"
                  />
                </div>

                {/* 节点一键联动三按钮 */}
                <div className="mt-3 grid grid-cols-3 gap-1.5 text-[11px] font-medium">
                  <button
                    onClick={() => navigate(`/exam?node_id=${nodeDetail.node.id}`)}
                    className="rounded-lg bg-brand-600 py-2 text-white hover:bg-brand-700"
                  >
                    刷考点题 ({nodeDetail.questions.length})
                  </button>
                  <button
                    disabled={aiBusy}
                    onClick={() => handleAiGenQuiz(nodeDetail.node.id, nodeDetail.node.title)}
                    className="rounded-lg bg-emerald-50 py-2 text-emerald-700 hover:bg-emerald-100 disabled:opacity-50"
                  >
                    {aiBusy ? '出题中…' : 'AI 为此出题'}
                  </button>
                  <button
                    onClick={() =>
                      openTutorWithContext(
                        `考点：${nodeDetail.node.title}`,
                        `专题：${nodeDetail.node.subject}\n要点：${nodeDetail.node.summary}`,
                        {
                          sessionKey: `node:${nodeDetail.node.id}`,
                          nodeId: nodeDetail.node.id,
                          materialId: nodeDetail.node.source_material_id,
                          subject: nodeDetail.node.subject,
                        },
                      )
                    }
                    className="rounded-lg bg-indigo-50 py-2 text-indigo-700 hover:bg-indigo-100"
                  >
                    问助教精讲
                  </button>
                </div>

                {/* 关联资料直达 */}
                {nodeDetail.materials.length > 0 && (
                  <div className="mt-3 border-t border-slate-100 pt-2.5 text-xs">
                    <div className="mb-1 font-semibold text-slate-700">关联学习资料</div>
                    <div className="space-y-1">
                      {nodeDetail.materials.map((m) => (
                        <button
                          key={m.id}
                          onClick={() => {
                            setSelectedId(m.id)
                            setTab('reader')
                          }}
                          className="flex w-full items-center justify-between rounded-lg bg-slate-50 px-2.5 py-1.5 text-left hover:bg-brand-50 hover:text-brand-700"
                        >
                          <span className="truncate">{m.title}</span>
                          <ExternalLink className="ml-1 h-3 w-3 shrink-0" />
                        </button>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            ) : (
              <div className="rounded-2xl border border-dashed border-slate-200 bg-white p-4 text-center text-xs text-slate-400">
                点击左侧图谱中的任意知识点圆点，可查看关联资料、调节掌握度并一键定向刷题或出题
              </div>
            )}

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
              <div className="max-h-60 space-y-1.5 overflow-y-auto">
                {nodesList.map((n) => (
                  <div
                    key={n.id}
                    onClick={() => setSelectedNodeId(n.id)}
                    className={`flex cursor-pointer items-center justify-between rounded-xl border px-3 py-2 text-xs ${
                      selectedNodeId === n.id
                        ? 'border-brand-300 bg-brand-50/60'
                        : 'border-slate-100 bg-slate-50 hover:bg-slate-100'
                    }`}
                  >
                    <div className="min-w-0 pr-2">
                      <div className="truncate font-medium text-slate-900">{n.title}</div>
                      <div className="text-[11px] text-slate-400">
                        {n.subject} · 掌握度 {n.mastery}% · {n.q_count ?? 0} 题
                      </div>
                    </div>
                    <button
                      onClick={async (e) => {
                        e.stopPropagation()
                        if (!window.confirm(`确定删除知识节点「${n.title}」吗？`)) return
                        await apiRequest(`/api/knowledge/nodes/${n.id}`, { method: 'DELETE' })
                        if (selectedNodeId === n.id) setSelectedNodeId(null)
                        toast.info('已删除知识节点')
                        loadGraph()
                      }}
                      className="shrink-0 text-slate-400 hover:text-rose-600"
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
