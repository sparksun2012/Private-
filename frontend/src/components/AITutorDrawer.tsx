import { useState } from 'react'
import { Bot, Send, Sparkles, Trash2, X } from 'lucide-react'
import { apiRequest } from '../api/client'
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
  const { open, setOpen, contextTitle, contextText, clearContext } = useTutor()
  const [messages, setMessages] = useState<ChatMsg[]>([])
  const [input, setInput] = useState('')
  const [sending, setSending] = useState(false)
  const [err, setErr] = useState('')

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
          messages: nextHistory.map((m) => ({ role: m.role, content: m.content })),
          context_title: contextTitle,
          context_text: contextText,
        }),
      })
      setMessages([...nextHistory, { role: 'assistant', content: res.reply, modelUsed: res.model_used }])
    } catch (e) {
      setErr(e instanceof Error ? e.message : '调用 AI 助教失败')
    } finally {
      setSending(false)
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
            <p className="text-xs text-slate-500">支持免费云端模型与 Ollama 自动路由</p>
          </div>
        </div>
        <div className="flex items-center gap-1">
          <button
            onClick={() => setMessages([])}
            className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-600"
            title="清空对话"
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
              className={`max-w-[90%] rounded-2xl px-3.5 py-2.5 text-sm ${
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
            {m.modelUsed && (
              <span className="mt-1 px-1 text-[11px] text-slate-400">来自 {m.modelUsed}</span>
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
