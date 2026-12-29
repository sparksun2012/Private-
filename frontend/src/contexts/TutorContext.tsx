import React, { createContext, useContext, useState } from 'react'

interface TutorContextValue {
  open: boolean
  contextTitle: string
  contextText: string
  setOpen: (val: boolean) => void
  openTutorWithContext: (title: string, text: string) => void
  clearContext: () => void
}

const TutorContext = createContext<TutorContextValue | null>(null)

export function TutorProvider({ children }: { children: React.ReactNode }) {
  const [open, setOpen] = useState(false)
  const [contextTitle, setContextTitle] = useState('')
  const [contextText, setContextText] = useState('')

  const openTutorWithContext = (title: string, text: string) => {
    setContextTitle(title)
    setContextText(text)
    setOpen(true)
  }

  const clearContext = () => {
    setContextTitle('')
    setContextText('')
  }

  return (
    <TutorContext.Provider
      value={{ open, contextTitle, contextText, setOpen, openTutorWithContext, clearContext }}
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
