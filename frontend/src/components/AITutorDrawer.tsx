import { useEffect, useState } from 'react'
import { BookmarkPlus, BookPlus, Bot, Network, Send, Sparkles, Trash2, X } from 'lucide-react'
import { apiRequest } from '../api/client'
import { useToast } from '../contexts/ToastContext'
import { useTutor } from '../contexts/TutorContext'
import { MarkdownRenderer } from './MarkdownRenderer'

interface ChatMsg {
  role: 'user' | 'assistant'
  content: string
  modelUsed?: string
}

const QUICK_PROMPTS = [
  '请用通俗的语言帮我梳理这段内容的核心框架',
  '针对这段材料，给我出 2 道考研风格的易错辨析',
  '用苏格拉底提问法一步步考考我是否真的理解了',
]

export function AITutorDrawer() {
  const { open, setOpen, contextTitle, contextText, sessionKey, contextMeta, clearContext } = useTutor()
  const toast = useToast()
  const [messages, setMessages] = useState<ChatMsg[]>([])
  const [input, setInput] = useState('')
  const [sending, setSending] = useState(false)
  const [actionBusy, setActionBusy] = useState(false)
  const [err, setErr] = useState('')

  // 每次打开抽屉或切换上下文会话时自动加载持久化历史
  useEffect(() => {
    if (!open) return
    apiRequest<{ items: Array<{ role: 'user' | 'assistant'; content: string; model_used: string }> }>(
      `/api/ai/tutor/history?session_key=${encodeURIComponent(sessionKey)}`,
    )
      .then((res) => {
        setMessages(
          res.items.map((m) => ({
            role: m.role,
            content: m.content,
            modelUsed: m.model_used || undefined,
          })),
        )
      })
      .catch(() => {})
  }, [open, sessionKey])

  if (!open) return null

  const sendMessage = async (textOverride?: string) => {
    const content = (textOverride ?? input).trim()
    if (!content || sending) return

    const nextHistory: ChatMsg[] = [...messages, { role: 'user', content }]
    setMessages(nextHistory)
    if (!textOverride) setInput('')
    setErr('')
    setSending(true)

    try {
      const res = await apiRequest<{ reply: string; model_used: string }>('/api/ai/tutor', {
        method: 'POST',
        body: JSON.stringify({
          messages: nextHistory.slice(-16).map((m) => ({ role: m.role, content: m.content })),
          context_title: contextTitle,
          context_text: contextText,
          session_key: sessionKey,
        }),
      })
      setMessages([...nextHistory, { role: 'assistant', content: res.reply, modelUsed: res.model_used }])
    } catch (e) {
      const msg = e instanceof Error ? e.message : '调用 AI 助教失败'
      setErr(msg)
      toast.error(msg)
    } finally {
      setSending(false)
    }
  }

  const handleClearHistory = async () => {
    setMessages([])
    try {
      await apiRequest(`/api/ai/tutor/history?session_key=${encodeURIComponent(sessionKey)}`, {
        method: 'DELETE',
      })
      toast.info('已清空当前会话历史')
    } catch {
      // ignore
    }
  }

  const handleSaveAsNote = async (replyText: string) => {
    if (actionBusy) return
    setActionBusy(true)
    try {
      await apiRequest('/api/notes', {
        method: 'POST',
        body: JSON.stringify({
          material_id: contextMeta.materialId ?? null,
          node_id: contextMeta.nodeId ?? null,
          title: `AI 助教精析：${(contextTitle || '学习答疑').slice(0, 40)}`,
          content_md: replyText,
          page_ref: 'AI助教沉淀',
        }),
      })
      toast.success('已沉淀到随手学习摘录！')
      window.dispatchEvent(new CustomEvent('jixiu:study-updated'))
    } catch (e) {
      toast.error(e instanceof Error ? e.message : '保存摘录失败')
    } finally {
      setActionBusy(false)
    }
  }

  const handleSaveAsNode = async (replyText: string) => {
    if (actionBusy) return
    const defaultTitle = (contextTitle || replyText.split('\n')[0].replace(/^#+\s*/, '')).slice(0, 40)
    const nodeTitle = window.prompt('请输入知识节点名称（可直接作为 Obsidian [[双链]]）：', defaultTitle)
    if (!nodeTitle || !nodeTitle.trim()) return
    setActionBusy(true)
    try {
      await apiRequest('/api/knowledge/nodes', {
        method: 'POST',
        body: JSON.stringify({
          subject: contextMeta.subject || 'AI助教沉淀',
          title: nodeTitle.trim(),
          summary: replyText.slice(0, 300),
          source_material_id: contextMeta.materialId ?? null,
        }),
      })
      toast.success(`已新建知识节点 [[${nodeTitle.trim()}]]`)
      window.dispatchEvent(new CustomEvent('jixiu:study-updated'))
    } catch (e) {
      toast.error(e instanceof Error ? e.message : '创建节点失败')
    } finally {
      setActionBusy(false)
    }
  }

  const handleGenerateQuizFromReply = async (replyText: string) => {
    if (actionBusy) return
    setActionBusy(true)
    try {
      const res = await apiRequest<{ saved_ids: number[] }>('/api/questions/ai-generate', {
        method: 'POST',
        body: JSON.stringify({
          material_id: contextMeta.materialId ?? null,
          node_id: contextMeta.nodeId ?? null,
          source_text: replyText.slice(0, 6000),
          subject: contextMeta.subject || '综合',
          q_types: ['single', 'essay'],
          count: 3,
          save_directly: true,
        }),
      })
      toast.success(`已基于此讲解生成 ${res.saved_ids.length} 道考题并写入题库！`)
      window.dispatchEvent(new CustomEvent('jixiu:study-updated'))
    } catch (e) {
      toast.error(e instanceof Error ? e.message : '生成考题失败')
    } finally {
      setActionBusy(false)
    }
  }

  return (
    <div className="fixed inset-y-0 right-0 z-50 flex w-full max-w-md flex-col border-l border-slate-200 bg-white shadow-2xl">
      <div className="flex items-center justify-between border-b border-slate-200 px-4 py-3">
        <div className="flex items-center gap-2">
          <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-brand-50 text-brand-600">
            <Bot className="h-5 w-5" />
          </div>
          <div>
            <h3 className="text-sm font-semibold text-slate-900">随身 AI 学习助教</h3>
            <p className="text-xs text-slate-500">对话自动持久化 · 讲解可一键沉淀笔记/节点/考题</p>
          </div>
        </div>
        <div className="flex items-center gap-1">
          <button
            onClick={handleClearHistory}
            className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-600"
            title="清空当前会话历史"
          >
            <Trash2 className="h-4 w-4" />
          </button>
          <button
            onClick={() => setOpen(false)}
            className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-600"
          >
            <X className="h-5 w-5" />
          </button>
        </div>
      </div>

      {contextText && (
        <div className="flex items-center justify-between border-b border-indigo-100 bg-indigo-50/70 px-4 py-2 text-xs text-indigo-800">
          <div className="truncate">
            <Sparkles className="mr-1 inline h-3.5 w-3.5" />
            已挂载上下文：<span className="font-semibold">{contextTitle || '当前内容'}</span>
          </div>
          <button onClick={clearContext} className="ml-2 shrink-0 text-indigo-600 hover:underline">
            移除
          </button>
        </div>
      )}

      <div className="flex-1 space-y-4 overflow-y-auto p-4">
        {messages.length === 0 && (
          <div className="space-y-3 py-6">
            <p className="text-center text-sm text-slate-500">
              随时就当前资料、考题或单词发问，或点击下方快捷指令：
            </p>
            <div className="space-y-2">
              {QUICK_PROMPTS.map((qp) => (
                <button
                  key={qp}
                  onClick={() => sendMessage(qp)}
                  className="block w-full rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-left text-xs text-slate-700 transition hover:border-brand-300 hover:bg-brand-50/50"
                >
                  {qp}
                </button>
              ))}
            </div>
          </div>
        )}

        {messages.map((m, idx) => (
          <div
            key={idx}
            className={`flex flex-col ${m.role === 'user' ? 'items-end' : 'items-start'}`}
          >
            <div
              className={`max-w-[92%] rounded-2xl px-3.5 py-2.5 text-sm ${
                m.role === 'user'
                  ? 'bg-brand-600 text-white'
                  : 'border border-slate-200 bg-slate-50 text-slate-800'
              }`}
            >
              {m.role === 'user' ? (
                <p className="whitespace-pre-wrap">{m.content}</p>
              ) : (
                <MarkdownRenderer content={m.content} />
              )}
            </div>
            {m.role === 'assistant' && (
              <div className="mt-1.5 flex flex-wrap items-center gap-1.5 px-1 text-[11px]">
                {m.modelUsed && <span className="text-slate-400">来自 {m.modelUsed}</span>}
                <button
                  type="button"
                  disabled={actionBusy}
                  onClick={() => handleSaveAsNote(m.content)}
                  className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-white px-2 py-0.5 text-slate-600 hover:border-brand-300 hover:text-brand-700"
                >
                  <BookmarkPlus className="h-3 w-3" />
                  存为摘录
                </button>
                <button
                  type="button"
                  disabled={actionBusy}
                  onClick={() => handleSaveAsNode(m.content)}
                  className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-white px-2 py-0.5 text-slate-600 hover:border-indigo-300 hover:text-indigo-700"
                >
                  <Network className="h-3 w-3" />
                  建知识节点
                </button>
                <button
                  type="button"
                  disabled={actionBusy}
                  onClick={() => handleGenerateQuizFromReply(m.content)}
                  className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-white px-2 py-0.5 text-slate-600 hover:border-emerald-300 hover:text-emerald-700"
                >
                  <BookPlus className="h-3 w-3" />
                  据此出题
                </button>
              </div>
            )}
          </div>
        ))}

        {sending && (
          <div className="flex items-center gap-2 text-xs text-slate-500">
            <span className="h-2 w-2 animate-ping rounded-full bg-brand-500" />
            AI 助教正在思考中…
          </div>
        )}
        {err && (
          <div className="rounded-xl border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-700">
            {err}
          </div>
        )}
      </div>

      <div className="border-t border-slate-200 p-3">
        <div className="flex gap-2">
          <textarea
            rows={2}
            value={input}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault()
                sendMessage()
              }
            }}
            placeholder="输入你的问题…（Enter 发送，Shift+Enter 换行）"
            className="flex-1 resize-none rounded-xl border border-slate-200 px-3 py-2 text-sm focus:border-brand-500 focus:outline-none"
          />
          <button
            onClick={() => sendMessage()}
            disabled={sending || !input.trim()}
            className="flex items-center justify-center rounded-xl bg-brand-600 px-4 text-white transition hover:bg-brand-700 disabled:opacity-40"
          >
            <Send className="h-4 w-4" />
          </button>
        </div>
      </div>
    </div>
  )
}
