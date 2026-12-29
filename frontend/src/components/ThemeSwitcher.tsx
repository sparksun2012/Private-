import { useEffect, useRef, useState } from 'react'
import { Check, ChevronDown, Palette } from 'lucide-react'
import { UI_THEMES, useTheme } from '../contexts/ThemeContext'

interface Props {
  variant?: 'compact' | 'gallery'
}

export function ThemeSwitcher({ variant = 'compact' }: Props) {
  const { theme, currentMeta, setTheme } = useTheme()
  const [open, setOpen] = useState(false)
  const boxRef = useRef<HTMLDivElement | null>(null)

  useEffect(() => {
    if (variant !== 'compact' || !open) return
    const onDocClick = (e: MouseEvent) => {
      if (boxRef.current && !boxRef.current.contains(e.target as Node)) {
        setOpen(false)
      }
    }
    document.addEventListener('mousedown', onDocClick)
    return () => document.removeEventListener('mousedown', onDocClick)
  }, [variant, open])

  if (variant === 'gallery') {
    return (
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        {UI_THEMES.map((item) => {
          const active = item.id === theme
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => setTheme(item.id)}
              className={`flex flex-col justify-between rounded-2xl border p-4 text-left transition ${
                active
                  ? 'border-brand-600 bg-jx-accentSoft ring-2 ring-brand-300'
                  : 'border-jx-border bg-jx-surface hover:border-brand-400'
              }`}
            >
              <div>
                <div className="mb-2.5 flex items-center justify-between">
                  <div className="flex items-center gap-1.5">
                    {item.swatches.map((hex, i) => (
                      <span
                        key={i}
                        className="h-4 w-4 rounded-full border border-black/15 shadow-inner"
                        style={{ backgroundColor: hex }}
                      />
                    ))}
                  </div>
                  <span className="rounded-full bg-jx-muted px-2 py-0.5 text-[10px] font-semibold text-jx-subtle">
                    {item.badge}
                  </span>
                </div>
                <div className="flex items-center justify-between text-sm font-bold text-jx-text">
                  <span>{item.name}</span>
                  {active && <Check className="h-4 w-4 text-brand-600" />}
                </div>
                <p className="mt-1 text-xs leading-relaxed text-jx-subtle">{item.description}</p>
              </div>
            </button>
          )
        })}
      </div>
    )
  }

  return (
    <div ref={boxRef} className="relative">
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        className="flex items-center gap-2 rounded-xl border border-jx-border bg-jx-surface px-3 py-1.5 text-xs font-medium text-jx-text shadow-sm transition hover:border-brand-400"
        title="切换推荐工作台风格"
      >
        <Palette className="h-3.5 w-3.5 text-brand-600" />
        <span className="hidden sm:inline">{currentMeta.shortName}</span>
        <span className="flex items-center gap-0.5">
          {currentMeta.swatches.map((hex, i) => (
            <span
              key={i}
              className="h-2.5 w-2.5 rounded-full border border-black/15"
              style={{ backgroundColor: hex }}
            />
          ))}
        </span>
        <ChevronDown className="h-3 w-3 text-jx-subtle" />
      </button>

      {open && (
        <div className="absolute right-0 z-50 mt-2 w-72 rounded-2xl border border-jx-border bg-jx-surface p-2 shadow-xl">
          <div className="px-2.5 py-1.5 text-[11px] font-semibold text-jx-subtle">
            选择工作台推荐风格（即时生效）
          </div>
          <div className="space-y-1">
            {UI_THEMES.map((item) => {
              const active = item.id === theme
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => {
                    setTheme(item.id)
                    setOpen(false)
                  }}
                  className={`flex w-full items-start gap-2.5 rounded-xl px-2.5 py-2 text-left transition ${
                    active ? 'bg-jx-accentSoft' : 'hover:bg-jx-muted'
                  }`}
                >
                  <div className="mt-0.5 flex shrink-0 -space-x-1">
                    {item.swatches.map((hex, i) => (
                      <span
                        key={i}
                        className="h-3.5 w-3.5 rounded-full border border-black/15"
                        style={{ backgroundColor: hex }}
                      />
                    ))}
                  </div>
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center justify-between text-xs font-semibold text-jx-text">
                      <span>{item.name}</span>
                      {active && <Check className="h-3.5 w-3.5 text-brand-600" />}
                    </div>
                    <p className="mt-0.5 text-[11px] text-jx-subtle">{item.description}</p>
                  </div>
                </button>
              )
            })}
          </div>
        </div>
      )}
    </div>
  )
}
