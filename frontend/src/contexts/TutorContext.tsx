import React, { createContext, useContext, useState } from 'react'

export interface TutorContextMeta {
  sessionKey?: string
  materialId?: number | null
  nodeId?: number | null
  subject?: string
}

interface TutorContextValue {
  open: boolean
  contextTitle: string
  contextText: string
  sessionKey: string
  contextMeta: TutorContextMeta
  setOpen: (val: boolean) => void
  openTutorWithContext: (title: string, text: string, meta?: TutorContextMeta) => void
  clearContext: () => void
}

const TutorContext = createContext<TutorContextValue | null>(null)

export function TutorProvider({ children }: { children: React.ReactNode }) {
  const [open, setOpen] = useState(false)
  const [contextTitle, setContextTitle] = useState('')
  const [contextText, setContextText] = useState('')
  const [contextMeta, setContextMeta] = useState<TutorContextMeta>({})

  const sessionKey =
    contextMeta.sessionKey ||
    (contextMeta.materialId
      ? `material:${contextMeta.materialId}`
      : contextMeta.nodeId
        ? `node:${contextMeta.nodeId}`
        : 'global')

  const openTutorWithContext = (title: string, text: string, meta: TutorContextMeta = {}) => {
    setContextTitle(title)
    setContextText(text)
    setContextMeta(meta)
    setOpen(true)
  }

  const clearContext = () => {
    setContextTitle('')
    setContextText('')
    setContextMeta({})
  }

  return (
    <TutorContext.Provider
      value={{
        open,
        contextTitle,
        contextText,
        sessionKey,
        contextMeta,
        setOpen,
        openTutorWithContext,
        clearContext,
      }}
    >
      {children}
    </TutorContext.Provider>
  )
}

export function useTutor() {
  const ctx = useContext(TutorContext)
  if (!ctx) throw new Error('useTutor must be used within TutorProvider')
  return ctx
}
