import React, { createContext, useCallback, useContext, useEffect, useState } from 'react'
import { apiRequest, getStoredToken, setStoredToken } from '../api/client'

interface AuthContextValue {
  loading: boolean
  initialized: boolean
  authenticated: boolean
  refreshStatus: () => Promise<void>
  setupPassword: (password: string) => Promise<void>
  login: (password: string) => Promise<void>
  logout: () => void
}

const AuthContext = createContext<AuthContextValue | null>(null)

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [loading, setLoading] = useState(true)
  const [initialized, setInitialized] = useState(true)
  const [authenticated, setAuthenticated] = useState(false)

  const refreshStatus = useCallback(async () => {
    try {
      const res = await apiRequest<{ initialized: boolean; authenticated: boolean }>('/api/auth/status')
      setInitialized(res.initialized)
      setAuthenticated(res.authenticated && Boolean(getStoredToken()))
    } catch {
      setAuthenticated(false)
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    refreshStatus()
    const onUnauthorized = () => setAuthenticated(false)
    window.addEventListener('jixiu:unauthorized', onUnauthorized)
    return () => window.removeEventListener('jixiu:unauthorized', onUnauthorized)
  }, [refreshStatus])

  const setupPassword = async (password: string) => {
    const res = await apiRequest<{ access_token: string }>('/api/auth/setup', {
      method: 'POST',
      body: JSON.stringify({ password }),
    })
    setStoredToken(res.access_token)
    setInitialized(true)
    setAuthenticated(true)
  }

  const login = async (password: string) => {
    const res = await apiRequest<{ access_token: string }>('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ password }),
    })
    setStoredToken(res.access_token)
    setAuthenticated(true)
  }

  const logout = () => {
    setStoredToken('')
    setAuthenticated(false)
  }

  return (
    <AuthContext.Provider
      value={{ loading, initialized, authenticated, refreshStatus, setupPassword, login, logout }}
    >
      {children}
    </AuthContext.Provider>
  )
}

export function useAuth() {
  const ctx = useContext(AuthContext)
  if (!ctx) throw new Error('useAuth must be used within AuthProvider')
  return ctx
}
