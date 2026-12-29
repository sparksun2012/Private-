import React, { useEffect, useState } from 'react'
import { NavLink } from 'react-router-dom'
import {
  BookOpen,
  Bot,
  GraduationCap,
  LayoutDashboard,
  Languages,
  LogOut,
  Menu,
  Music,
  Pause,
  Play,
  RotateCcw,
  Settings,
  SkipForward,
  Timer,
  X,
} from 'lucide-react'
import { useAuth } from '../contexts/AuthContext'
import { useMusic } from '../contexts/MusicContext'
import { useTutor } from '../contexts/TutorContext'
import { AITutorDrawer } from './AITutorDrawer'
import { MiniMusicBar } from './MiniMusicBar'
import { ThemeSwitcher } from './ThemeSwitcher'

const NAV_ITEMS = [
  { to: '/', label: '今日工作台', icon: LayoutDashboard },
  { to: '/library', label: '资料与知识图谱', icon: BookOpen },
  { to: '/vocab', label: '单词监督中心', icon: Languages },
  { to: '/exam', label: '题库与仿真考场', icon: GraduationCap },
  { to: '/settings', label: '设置与自建歌单', icon: Settings },
]

export function Layout({ children }: { children: React.ReactNode }) {
  const { logout } = useAuth()
  const { setOpen } = useTutor()
  const { playing, switchToFocusDefault, switchToRestDefault, playChime } = useMusic()
  const [mobileMenu, setMobileMenu] = useState(false)

  // 全局番茄专注/休息计时器与歌单双轨联动
  const [pomoPhase, setPomoPhase] = useState<'focus' | 'break'>('focus')
  const [pomoRunning, setPomoRunning] = useState(false)
  const [pomoSec, setPomoSec] = useState(25 * 60)
  const [linkPlaylist, setLinkPlaylist] = useState(true)

  useEffect(() => {
    if (!pomoRunning) return
    const timer = window.setInterval(() => {
      setPomoSec((prev) => {
        if (prev <= 1) {
          playChime()
          if (pomoPhase === 'focus') {
            setPomoPhase('break')
            if (linkPlaylist) switchToRestDefault()
            return 5 * 60
          } else {
            setPomoPhase('focus')
            if (linkPlaylist) switchToFocusDefault()
            return 25 * 60
          }
        }
        return prev - 1
      })
    }, 1000)
    return () => window.clearInterval(timer)
  }, [pomoRunning, pomoPhase, linkPlaylist, switchToFocusDefault, switchToRestDefault, playChime])

  const handleTogglePomo = () => {
    const nextRun = !pomoRunning
    setPomoRunning(nextRun)
    if (nextRun && linkPlaylist && !playing) {
      if (pomoPhase === 'focus') switchToFocusDefault()
      else switchToRestDefault()
    }
  }

  const handleSwitchPhaseNow = () => {
    const nextPhase = pomoPhase === 'focus' ? 'break' : 'focus'
    setPomoPhase(nextPhase)
    setPomoSec(nextPhase === 'focus' ? 25 * 60 : 5 * 60)
    if (linkPlaylist) {
      if (nextPhase === 'focus') switchToFocusDefault()
      else switchToRestDefault()
    }
  }

  const mm = String(Math.floor(pomoSec / 60)).padStart(2, '0')
  const ss = String(pomoSec % 60).padStart(2, '0')

  return (
    <div className="min-h-screen bg-jx-bg pb-20 text-jx-text">
      {/* 移动端侧栏遮罩 */}
      {mobileMenu && (
        <div
          className="fixed inset-0 z-40 bg-slate-900/40 lg:hidden"
          onClick={() => setMobileMenu(false)}
        />
      )}

      {/* 左侧导航栏 */}
      <aside
        className={`fixed inset-y-0 left-0 z-50 flex w-64 flex-col border-r border-slate-200 bg-white transition-transform lg:translate-x-0 ${
          mobileMenu ? 'translate-x-0' : '-translate-x-full'
        }`}
      >
        <div className="flex items-center justify-between border-b border-slate-200 px-5 py-4">
          <div>
            <h1 className="text-base font-bold tracking-tight text-slate-900">
              霁岫 E-Learning
            </h1>
            <p className="text-[11px] text-slate-500">自主学习 · 考场 · 知识体系台</p>
          </div>
          <button
            onClick={() => setMobileMenu(false)}
            className="rounded-lg p-1 text-slate-400 lg:hidden"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        <nav className="flex-1 space-y-1 p-3">
          {NAV_ITEMS.map((item) => {
            const Icon = item.icon
            return (
              <NavLink
                key={item.to}
                to={item.to}
                end={item.to === '/'}
                onClick={() => setMobileMenu(false)}
                className={({ isActive }) =>
                  `flex items-center gap-3 rounded-xl px-3.5 py-2.5 text-sm font-medium transition ${
                    isActive
                      ? 'bg-brand-50 text-brand-700'
                      : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900'
                  }`
                }
              >
                <Icon className="h-4 w-4" />
                {item.label}
              </NavLink>
            )
          })}
        </nav>

        <div className="border-t border-slate-200 p-3">
          <button
            onClick={logout}
            className="flex w-full items-center gap-2 rounded-xl px-3.5 py-2 text-sm text-slate-600 hover:bg-rose-50 hover:text-rose-700"
          >
            <LogOut className="h-4 w-4" />
            锁定退出工作台
          </button>
        </div>
      </aside>

      {/* 主内容区 */}
      <div className="lg:pl-64">
        <header className="sticky top-0 z-20 flex items-center justify-between border-b border-slate-200 bg-white/90 px-4 py-2.5 backdrop-blur sm:px-6">
          <div className="flex items-center gap-3">
            <button
              onClick={() => setMobileMenu(true)}
              className="rounded-lg p-1.5 text-slate-600 hover:bg-slate-100 lg:hidden"
            >
              <Menu className="h-5 w-5" />
            </button>
            <div className="flex items-center gap-2 rounded-full border border-slate-200 bg-slate-50 px-3 py-1 text-xs">
              <Timer className={`h-3.5 w-3.5 ${pomoPhase === 'focus' ? 'text-brand-600' : 'text-emerald-600'}`} />
              <span className="font-medium text-slate-700">
                {pomoPhase === 'focus' ? '专注' : '休息'} {mm}:{ss}
              </span>
              <button
                onClick={handleTogglePomo}
                className="rounded p-0.5 text-slate-600 hover:bg-slate-200"
                title={pomoRunning ? '暂停计时' : '开始计时'}
              >
                {pomoRunning ? <Pause className="h-3.5 w-3.5" /> : <Play className="h-3.5 w-3.5" />}
              </button>
              <button
                onClick={handleSwitchPhaseNow}
                className="rounded p-0.5 text-slate-500 hover:bg-slate-200 hover:text-slate-700"
                title={pomoPhase === 'focus' ? '立即切入休息与休息歌单' : '立即切回专注与白噪音'}
              >
                <SkipForward className="h-3.5 w-3.5" />
              </button>
              <button
                onClick={() => {
                  setPomoRunning(false)
                  setPomoPhase('focus')
                  setPomoSec(25 * 60)
                }}
                className="rounded p-0.5 text-slate-400 hover:bg-slate-200 hover:text-slate-600"
                title="重置番茄钟"
              >
                <RotateCcw className="h-3 w-3" />
              </button>
              <button
                onClick={() => setLinkPlaylist((v) => !v)}
                className={`hidden items-center gap-1 rounded-full px-2 py-0.5 text-[11px] sm:inline-flex ${
                  linkPlaylist ? 'bg-brand-50 text-brand-700' : 'text-slate-400'
                }`}
                title="开启后：专注自动切白噪音，休息自动切休息歌单"
              >
                <Music className="h-3 w-3" />
                {linkPlaylist ? '联动歌单' : '独立播放'}
              </button>
            </div>
          </div>

          <div className="flex items-center gap-2">
            <ThemeSwitcher variant="compact" />
            <button
              onClick={() => setOpen(true)}
              className="flex items-center gap-1.5 rounded-xl bg-brand-600 px-3.5 py-1.5 text-xs font-medium text-white shadow-sm hover:bg-brand-700"
            >
              <Bot className="h-4 w-4" />
              呼出 AI 助教
            </button>
          </div>
        </header>

        <main className="mx-auto max-w-6xl p-4 sm:p-6">{children}</main>
      </div>

      <MiniMusicBar />
      <AITutorDrawer />
    </div>
  )
}
