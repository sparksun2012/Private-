import React, { useState } from 'react'
import { Lock, ShieldCheck } from 'lucide-react'
import { ThemeSwitcher } from '../components/ThemeSwitcher'
import { useAuth } from '../contexts/AuthContext'

export function LoginPage() {
  const { initialized, setupPassword, login } = useAuth()
  const [password, setPassword] = useState('')
  const [confirm, setConfirm] = useState('')
  const [error, setError] = useState('')
  const [submitting, setSubmitting] = useState(false)

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    setError('')
    if (!initialized && password !== confirm) {
      setError('两次输入的密码不一致')
      return
    }
    if (password.length < (initialized ? 1 : 6)) {
      setError(initialized ? '请输入密码' : '初始访问口令长度至少 6 位')
      return
    }

    setSubmitting(true)
    try {
      if (initialized) {
        await login(password)
      } else {
        await setupPassword(password)
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : '认证失败')
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <div className="relative flex min-h-screen items-center justify-center bg-jx-bg p-4 text-jx-text">
      <div className="fixed right-4 top-4 z-20">
        <ThemeSwitcher variant="compact" />
      </div>
      <div className="w-full max-w-md rounded-2xl border border-jx-border bg-jx-surface p-8 shadow-xl">
        <div className="mb-6 flex flex-col items-center text-center">
          <div className="mb-3 flex h-12 w-12 items-center justify-center rounded-2xl bg-brand-600 text-white shadow">
            {initialized ? <Lock className="h-6 w-6" /> : <ShieldCheck className="h-6 w-6" />}
          </div>
          <h1 className="text-xl font-bold text-slate-900">霁岫 E-Learning 工作台</h1>
          <p className="mt-1 text-sm text-slate-500">
            {initialized
              ? '私有云个人学习与知识沉淀工作台，请输入访问口令'
              : '首次启动安全向导：请为你的工作台设置登录口令'}
          </p>
        </div>

        <form onSubmit={handleSubmit} className="space-y-4">
          <div>
            <label className="mb-1.5 block text-xs font-medium text-slate-700">
              {initialized ? '访问口令' : '设置初始口令（至少 6 位）'}
            </label>
            <input
              type="password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="请输入口令"
              className="w-full rounded-xl border border-slate-200 px-3.5 py-2.5 text-sm focus:border-brand-500 focus:outline-none"
              autoFocus
            />
          </div>

          {!initialized && (
            <div>
              <label className="mb-1.5 block text-xs font-medium text-slate-700">确认初始口令</label>
              <input
                type="password"
                value={confirm}
                onChange={(e) => setConfirm(e.target.value)}
                placeholder="再次输入口令"
                className="w-full rounded-xl border border-slate-200 px-3.5 py-2.5 text-sm focus:border-brand-500 focus:outline-none"
              />
            </div>
          )}

          {error && (
            <div className="rounded-xl border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-700">
              {error}
            </div>
          )}

          <button
            type="submit"
            disabled={submitting}
            className="w-full rounded-xl bg-brand-600 py-2.5 text-sm font-semibold text-white shadow hover:bg-brand-700 disabled:opacity-50"
          >
            {submitting ? '正在验证…' : initialized ? '解锁进入工作台' : '完成初始化并进入'}
          </button>
        </form>
      </div>
    </div>
  )
}
