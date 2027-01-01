import React, { createContext, useCallback, useContext, useState } from 'react'
import { AlertTriangle, CheckCircle2, Info, X, XCircle } from 'lucide-react'

export type ToastKind = 'success' | 'error' | 'warning' | 'info'

interface ToastItem {
  id: number
  kind: ToastKind
  text: string
}

interface ToastContextValue {
  notify: (text: string, kind?: ToastKind, durationMs?: number) => void
  success: (text: string) => void
  error: (text: string) => void
  warning: (text: string) => void
  info: (text: string) => void
}

const ToastContext = createContext<ToastContextValue | null>(null)

export function ToastProvider({ children }: { children: React.ReactNode }) {
  const [items, setItems] = useState<ToastItem[]>([])

  const dismiss = useCallback((id: number) => {
    setItems((prev) => prev.filter((item) => item.id !== id))
  }, [])

  const notify = useCallback(
    (text: string, kind: ToastKind = 'info', durationMs = 4200) => {
      const id = Date.now() + Math.floor(Math.random() * 10000)
      setItems((prev) => [...prev.slice(-4), { id, kind, text }])
      if (durationMs > 0) {
        window.setTimeout(() => dismiss(id), durationMs)
      }
    },
    [dismiss],
  )

  const success = useCallback((text: string) => notify(text, 'success', 3800), [notify])
  const error = useCallback((text: string) => notify(text, 'error', 6000), [notify])
  const warning = useCallback((text: string) => notify(text, 'warning', 5000), [notify])
  const info = useCallback((text: string) => notify(text, 'info', 4000), [notify])

  const styleMap: Record<ToastKind, { box: string; icon: React.ReactNode }> = {
    success: {
      box: 'border-emerald-200 bg-emerald-50 text-emerald-900',
      icon: <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-600" />,
    },
    error: {
      box: 'border-rose-200 bg-rose-50 text-rose-900',
      icon: <XCircle className="h-4 w-4 shrink-0 text-rose-600" />,
    },
    warning: {
      box: 'border-amber-200 bg-amber-50 text-amber-900',
      icon: <AlertTriangle className="h-4 w-4 shrink-0 text-amber-600" />,
    },
    info: {
      box: 'border-brand-200 bg-brand-50 text-brand-900',
      icon: <Info className="h-4 w-4 shrink-0 text-brand-600" />,
    },
  }

  return (
    <ToastContext.Provider value={{ notify, success, error, warning, info }}>
      {children}
      <div className="pointer-events-none fixed right-4 top-16 z-[60] flex w-[calc(100vw-2rem)] max-w-sm flex-col gap-2">
        {items.map((item) => {
          const st = styleMap[item.kind]
          return (
            <div
              key={item.id}
              className={`pointer-events-auto flex items-start gap-2.5 rounded-xl border px-3.5 py-2.5 text-xs shadow-lg backdrop-blur ${st.box}`}
            >
              <div className="mt-0.5">{st.icon}</div>
              <div className="min-w-0 flex-1 leading-relaxed">{item.text}</div>
              <button
                type="button"
                onClick={() => dismiss(item.id)}
                className="rounded p-0.5 opacity-60 hover:opacity-100"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
          )
        })}
      </div>
    </ToastContext.Provider>
  )
}

export function useToast() {
  const ctx = useContext(ToastContext)
  if (!ctx) throw new Error('useToast must be used within ToastProvider')
  return ctx
}
