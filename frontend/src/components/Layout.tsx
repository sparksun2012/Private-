import React, { useCallback, useEffect, useRef, useState } from 'react'
import { NavLink, useLocation } from 'react-router-dom'
import {
  BookOpen,
  Bot,
  CalendarClock,
  Flame,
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
import { apiRequest, AppSettings, NavBadges } from '../api/client'
import { useAuth } from '../contexts/AuthContext'
import { useMusic } from '../contexts/MusicContext'
import { useToast } from '../contexts/ToastContext'
import { useTutor } from '../contexts/TutorContext'
import { AITutorDrawer } from './AITutorDrawer'
import { MiniMusicBar } from './MiniMusicBar'
import { ThemeSwitcher } from './ThemeSwitcher'

const NAV_ITEMS = [
  { to: '/', label: '今日工作台', icon: LayoutDashboard, badgeKey: null as null | keyof NavBadges },
  { to: '/library', label: '资料与知识图谱', icon: BookOpen, badgeKey: 'weak_nodes' as const },
  { to: '/vocab', label: '单词监督中心', icon: Languages, badgeKey: 'vocab_pending' as const },
  { to: '/exam', label: '题库与仿真考场', icon: GraduationCap, badgeKey: 'exam_due' as const },
  { to: '/settings', label: '设置与自建歌单', icon: Settings, badgeKey: null as null | keyof NavBadges },
]

export function Layout({ children }: { children: React.ReactNode }) {
  const location = useLocation()
  const { logout } = useAuth()
  const { setOpen } = useTutor()
  const toast = useToast()
  const { playing, switchToFocusDefault, switchToRestDefault, playChime } = useMusic()
  const [mobileMenu, setMobileMenu] = useState(false)

  // 从后端读取真实番茄钟时长与导航待办角标
  const [focusMin, setFocusMin] = useState(25)
  const [breakMin, setBreakMin] = useState(5)
  const [badges, setBadges] = useState<NavBadges | null>(null)

  const [pomoPhase, setPomoPhase] = useState<'focus' | 'break'>('focus')
  const [pomoRunning, setPomoRunning] = useState(false)
  const [pomoSec, setPomoSec] = useState(25 * 60)
  const [linkPlaylist, setLinkPlaylist] = useState(true)
  const focusMinRef = useRef(25)
  const breakMinRef = useRef(5)
  const pomoRunningRef = useRef(false)
  pomoRunningRef.current = pomoRunning

  const fetchSettingsAndBadges = useCallback(async () => {
    try {
      const [cfg, bg] = await Promise.all([
        apiRequest<AppSettings>('/api/settings'),
        apiRequest<NavBadges>('/api/dashboard/badges'),
      ])
      setFocusMin(cfg.pomodoro_focus_min)
      setBreakMin(cfg.pomodoro_break_min)
      focusMinRef.current = cfg.pomodoro_focus_min
      breakMinRef.current = cfg.pomodoro_break_min
      setBadges(bg)
      if (!pomoRunningRef.current) {
        setPomoSec((prev) => {
          // 仅在未开始倒计时且处于默认满格状态时同步新配置
          if (prev % 60 === 0) {
            return cfg.pomodoro_focus_min * 60
          }
          return prev
        })
      }
    } catch {
      // 忽略临时网络波动
    }
  }, [])

  const refreshBadges = useCallback(() => {
    apiRequest<NavBadges>('/api/dashboard/badges').then(setBadges).catch(() => {})
  }, [])

  useEffect(() => {
    fetchSettingsAndBadges()
  }, [fetchSettingsAndBadges])

  // 路由切换或业务动作触发时刷新待办角标
  useEffect(() => {
    refreshBadges()
  }, [location.pathname, refreshBadges])

  useEffect(() => {
    const onStudyUpdated = () => refreshBadges()
    const onSettingsUpdated = () => fetchSettingsAndBadges()
    const onStartPomo = () => {
      setPomoPhase('focus')
      setPomoRunning(true)
      if (linkPlaylist && !playing) {
        switchToFocusDefault()
      }
      toast.info(`已开启 ${focusMinRef.current} 分钟专注番茄钟，加油！`)
    }
    window.addEventListener('jixiu:study-updated', onStudyUpdated)
    window.addEventListener('jixiu:settings-updated', onSettingsUpdated)
    window.addEventListener('jixiu:start-pomodoro', onStartPomo)
    return () => {
      window.removeEventListener('jixiu:study-updated', onStudyUpdated)
      window.removeEventListener('jixiu:settings-updated', onSettingsUpdated)
      window.removeEventListener('jixiu:start-pomodoro', onStartPomo)
    }
  }, [fetchSettingsAndBadges, refreshBadges, linkPlaylist, playing, switchToFocusDefault, toast])

  // 专注完成自动落库并触发系统桌面通知
  const recordCompletedFocus = useCallback(
    async (minutesCompleted: number) => {
      try {
        await apiRequest('/api/study-sessions', {
          method: 'POST',
          body: JSON.stringify({
            session_type: 'pomodoro',
            duration_sec: Math.max(60, minutesCompleted * 60),
            subject: '番茄专注',
            summary: `完成 1 个 ${minutesCompleted} 分钟深度专注番茄`,
          }),
        })
        window.dispatchEvent(new CustomEvent('jixiu:study-updated'))
      } catch {
        // 不阻断计时流
      }
      toast.success(`太棒了！已完成 ${minutesCompleted} 分钟专注，自动切入 ${breakMinRef.current} 分钟休息`)
      if ('Notification' in window && Notification.permission === 'granted') {
        new Notification('霁岫工作台 · 番茄专注完成', {
          body: `已完成 ${minutesCompleted} 分钟深度专注，现在休息 ${breakMinRef.current} 分钟吧！`,
        })
      }
    },
    [toast],
  )

  useEffect(() => {
    if (!pomoRunning) return
    const timer = window.setInterval(() => {
      setPomoSec((prev) => {
        if (prev <= 1) {
          playChime()
          if (pomoPhase === 'focus') {
            recordCompletedFocus(focusMinRef.current)
            setPomoPhase('break')
            if (linkPlaylist) switchToRestDefault()
            return breakMinRef.current * 60
          } else {
            toast.info('休息结束，已为你切回专注阶段！')
            setPomoPhase('focus')
            if (linkPlaylist) switchToFocusDefault()
            return focusMinRef.current * 60
          }
        }
        return prev - 1
      })
    }, 1000)
    return () => window.clearInterval(timer)
  }, [pomoRunning, pomoPhase, linkPlaylist, switchToFocusDefault, switchToRestDefault, playChime, recordCompletedFocus, toast])

  const handleTogglePomo = () => {
    const nextRun = !pomoRunning
    setPomoRunning(nextRun)
    if (nextRun) {
      if ('Notification' in window && Notification.permission === 'default') {
        Notification.requestPermission().catch(() => {})
      }
      if (linkPlaylist && !playing) {
        if (pomoPhase === 'focus') switchToFocusDefault()
        else switchToRestDefault()
      }
    }
  }

  const handleSwitchPhaseNow = () => {
    const elapsedFocusSec = pomoPhase === 'focus' ? focusMin * 60 - pomoSec : 0
    // 若提前切换且已专注超过 5 分钟，也自动记入有效学习时长
    if (pomoPhase === 'focus' && elapsedFocusSec >= 300) {
      apiRequest('/api/study-sessions', {
        method: 'POST',
        body: JSON.stringify({
          session_type: 'pomodoro',
          duration_sec: elapsedFocusSec,
          subject: '番茄专注',
          summary: `阶段专注 ${Math.round(elapsedFocusSec / 60)} 分钟`,
        }),
      })
        .then(() => {
          window.dispatchEvent(new CustomEvent('jixiu:study-updated'))
          toast.success(`已记录本次 ${Math.round(elapsedFocusSec / 60)} 分钟专注学时`)
        })
        .catch(() => {})
    }
    const nextPhase = pomoPhase === 'focus' ? 'break' : 'focus'
    setPomoPhase(nextPhase)
    setPomoSec(nextPhase === 'focus' ? focusMin * 60 : breakMin * 60)
    if (linkPlaylist) {
      if (nextPhase === 'focus') switchToFocusDefault()
      else switchToRestDefault()
    }
  }

  const mm = String(Math.floor(pomoSec / 60)).padStart(2, '0')
  const ss = String(pomoSec % 60).padStart(2, '0')

  return (
    <div className="min-h-screen bg-jx-bg pb-24 text-jx-text">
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
            const badgeNum =
              item.badgeKey && badges ? Number(badges[item.badgeKey] || 0) : 0
            return (
              <NavLink
                key={item.to}
                to={item.to}
                end={item.to === '/'}
                onClick={() => setMobileMenu(false)}
                className={({ isActive }) =>
                  `flex items-center justify-between rounded-xl px-3.5 py-2.5 text-sm font-medium transition ${
                    isActive
                      ? 'bg-brand-50 text-brand-700'
                      : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900'
                  }`
                }
              >
                <span className="flex items-center gap-3">
                  <Icon className="h-4 w-4" />
                  {item.label}
                </span>
                {badgeNum > 0 && (
                  <span
                    className={`rounded-full px-1.5 py-0.5 text-[10px] font-bold ${
                      item.badgeKey === 'weak_nodes'
                        ? 'bg-amber-100 text-amber-700'
                        : 'bg-rose-100 text-rose-700'
                    }`}
                  >
                    {badgeNum > 99 ? '99+' : badgeNum}
                  </span>
                )}
              </NavLink>
            )
          })}
        </nav>

        {/* 侧栏底部今日督促微型卡片 */}
        {badges && (
          <div className="mx-3 mb-3 rounded-xl border border-slate-100 bg-slate-50 px-3 py-2.5 text-[11px] text-slate-600">
            <div className="flex items-center justify-between font-semibold text-slate-800">
              <span className="flex items-center gap-1">
                <Flame className="h-3.5 w-3.5 text-orange-500" />
                今日已专注
              </span>
              <span className="text-brand-700">{badges.today_focus_min} 分钟</span>
            </div>
            {badges.days_left !== null && (
              <div className="mt-1 flex items-center justify-between text-slate-500">
                <span className="truncate pr-1">{badges.goal_title}</span>
                <span className="shrink-0 font-semibold text-indigo-700">
                  {badges.days_left >= 0 ? `剩 ${badges.days_left} 天` : '已到目标日'}
                </span>
              </div>
            )}
          </div>
        )}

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
        <header className="sticky top-0 z-20 flex items-center justify-between gap-2 border-b border-slate-200 bg-white/90 px-4 py-2.5 backdrop-blur sm:px-6">
          <div className="flex flex-wrap items-center gap-2 sm:gap-3">
            <button
              onClick={() => setMobileMenu(true)}
              className="rounded-lg p-1.5 text-slate-600 hover:bg-slate-100 lg:hidden"
            >
              <Menu className="h-5 w-5" />
            </button>
            <div className="flex items-center gap-1.5 rounded-full border border-slate-200 bg-slate-50 px-3 py-1 text-xs">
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
                title={pomoPhase === 'focus' ? '切入休息（已专注满5分钟自动计入今日学时）' : '切回专注'}
              >
                <SkipForward className="h-3.5 w-3.5" />
              </button>
              <button
                onClick={() => {
                  setPomoRunning(false)
                  setPomoPhase('focus')
                  setPomoSec(focusMin * 60)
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

            {badges && badges.days_left !== null && (
              <div className="hidden items-center gap-1.5 rounded-full bg-indigo-50 px-3 py-1 text-[11px] font-medium text-indigo-700 xl:flex">
                <CalendarClock className="h-3.5 w-3.5" />
                <span>{badges.goal_title}</span>
                <span className="font-bold">
                  {badges.days_left >= 0 ? `倒计时 ${badges.days_left} 天` : '已达目标日'}
                </span>
              </div>
            )}
          </div>

          <div className="flex items-center gap-2">
            <ThemeSwitcher variant="compact" />
            <button
              onClick={() => setOpen(true)}
              className="flex items-center gap-1.5 rounded-xl bg-brand-600 px-3 py-1.5 text-xs font-medium text-white shadow-sm hover:bg-brand-700"
            >
              <Bot className="h-4 w-4" />
              <span className="hidden sm:inline">呼出 AI 助教</span>
              <span className="sm:hidden">AI助教</span>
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
