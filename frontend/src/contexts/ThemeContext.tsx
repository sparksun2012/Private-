import React, { createContext, useContext, useEffect, useState } from 'react'

export type UIThemeId = 'paper' | 'obsidian' | 'sage' | 'swiss'

export interface UIThemeMeta {
  id: UIThemeId
  name: string
  shortName: string
  badge: string
  description: string
  swatches: [string, string, string]
}

export const UI_THEMES: UIThemeMeta[] = [
  {
    id: 'paper',
    name: '晨曦纸墨 · 暖调书房',
    shortName: '晨曦纸墨',
    badge: '默认推荐',
    description: '暖米白纸张底色配松石墨青，长时阅读与刷题久看不累',
    swatches: ['#F7F4EC', '#FFFFFF', '#0F766E'],
  },
  {
    id: 'obsidian',
    name: 'Obsidian 深邃星夜',
    shortName: '深邃星夜',
    badge: '夜间沉浸',
    description: '深海夜色配星辉紫蓝微光边框，贴合知识图谱与夜读',
    swatches: ['#0E1117', '#171C26', '#7C3AED'],
  },
  {
    id: 'sage',
    name: '莫兰迪鼠尾草 · 护眼森系',
    shortName: '鼠尾草绿',
    badge: '舒缓减压',
    description: '低饱和豆沙灰绿配森林黛绿，缓解高强度备考焦虑',
    swatches: ['#EEF3EF', '#FCFDFC', '#2F6F4E'],
  },
  {
    id: 'swiss',
    name: 'Swiss 极简学术',
    shortName: '极简学术',
    badge: '高对比效率',
    description: '精密冷白网格配锐利边框与钴蓝焦点，信息密度高',
    swatches: ['#F4F6FA', '#FFFFFF', '#2563EB'],
  },
]

const STORAGE_KEY = 'jixiu_ui_theme'

interface ThemeContextValue {
  theme: UIThemeId
  currentMeta: UIThemeMeta
  setTheme: (id: UIThemeId) => void
}

const ThemeContext = createContext<ThemeContextValue | null>(null)

function getInitialTheme(): UIThemeId {
  const saved = localStorage.getItem(STORAGE_KEY) as UIThemeId | null
  if (saved && UI_THEMES.some((t) => t.id === saved)) {
    return saved
  }
  return 'paper'
}

export function ThemeProvider({ children }: { children: React.ReactNode }) {
  const [theme, setThemeState] = useState<UIThemeId>(getInitialTheme)

  useEffect(() => {
    document.documentElement.dataset.theme = theme
    localStorage.setItem(STORAGE_KEY, theme)
  }, [theme])

  const setTheme = (id: UIThemeId) => {
    setThemeState(id)
  }

  const currentMeta = UI_THEMES.find((t) => t.id === theme) || UI_THEMES[0]

  return (
    <ThemeContext.Provider value={{ theme, currentMeta, setTheme }}>
      {children}
    </ThemeContext.Provider>
  )
}

export function useTheme() {
  const ctx = useContext(ThemeContext)
  if (!ctx) throw new Error('useTheme must be used within ThemeProvider')
  return ctx
}
