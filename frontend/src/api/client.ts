const TOKEN_STORAGE_KEY = 'jixiu_auth_token'

export function getStoredToken(): string {
  return localStorage.getItem(TOKEN_STORAGE_KEY) || ''
}

export function setStoredToken(token: string): void {
  if (token) {
    localStorage.setItem(TOKEN_STORAGE_KEY, token)
  } else {
    localStorage.removeItem(TOKEN_STORAGE_KEY)
  }
}

export async function apiRequest<T>(
  path: string,
  options: RequestInit = {},
): Promise<T> {
  const token = getStoredToken()
  const headers = new Headers(options.headers || {})
  if (token && !headers.has('Authorization')) {
    headers.set('Authorization', `Bearer ${token}`)
  }
  const isFormData = options.body instanceof FormData
  if (!isFormData && options.body && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json')
  }

  const res = await fetch(path, { ...options, headers })
  if (res.status === 401) {
    setStoredToken('')
    window.dispatchEvent(new CustomEvent('jixiu:unauthorized'))
  }
  if (!res.ok) {
    let detail = `请求失败 (${res.status})`
    try {
      const data = await res.json()
      if (data?.detail) detail = String(data.detail)
    } catch {
      const txt = await res.text()
      if (txt) detail = txt.slice(0, 200)
    }
    throw new Error(detail)
  }
  return res.json() as Promise<T>
}

export async function downloadFileWithAuth(path: string, fallbackName: string): Promise<void> {
  const token = getStoredToken()
  const res = await fetch(path, {
    headers: token ? { Authorization: `Bearer ${token}` } : {},
  })
  if (!res.ok) {
    throw new Error(`导出失败 (${res.status})`)
  }
  const blob = await res.blob()
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url

  const disp = res.headers.get('Content-Disposition') || ''
  const utf8Match = disp.match(/filename\*=UTF-8''([^;]+)/i)
  const plainMatch = disp.match(/filename="([^"]+)"/i)
  a.download = utf8Match
    ? decodeURIComponent(utf8Match[1])
    : plainMatch
      ? plainMatch[1]
      : fallbackName

  document.body.appendChild(a)
  a.click()
  a.remove()
  URL.revokeObjectURL(url)
}

export function buildStreamUrl(trackId: number): string {
  const token = getStoredToken()
  return `/api/music/tracks/${trackId}/stream?token=${encodeURIComponent(token)}`
}

export function buildMaterialRawUrl(materialId: number, download = false): string {
  const token = getStoredToken()
  return `/api/materials/${materialId}/raw?token=${encodeURIComponent(token)}${download ? '&download=1' : ''}`
}

export function downloadTextAsFile(content: string, filename: string): void {
  const blob = new Blob([content], { type: 'text/markdown;charset=utf-8' })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  document.body.appendChild(a)
  a.click()
  a.remove()
  URL.revokeObjectURL(url)
}

export interface AppSettings {
  vocab_target_new: number
  vocab_target_review: number
  pomodoro_focus_min: number
  pomodoro_break_min: number
  daily_focus_target_min: number
  daily_question_target: number
  goal_title: string
  goal_deadline: string
}

export interface NavBadges {
  vocab_pending: number
  exam_due: number
  weak_nodes: number
  today_focus_min: number
  goal_title: string
  days_left: number | null
}

export interface AIProviderItem {
  id: number
  name: string
  provider_type: 'openai_compat' | 'gemini' | 'ollama'
  base_url: string
  api_key_masked: string
  has_api_key: boolean
  model_name: string
  scene_tags: string[]
  is_default: boolean
  last_test_ok: boolean | null
  last_test_msg: string
  updated_at: string
}

export interface AIPreset {
  id: string
  name: string
  provider_type: 'openai_compat' | 'gemini' | 'ollama'
  base_url: string
  model_name: string
  scene_tags: string[]
  notes: string
}

export interface MaterialSummary {
  id: number
  subject: string
  title: string
  file_name: string
  file_type: string
  file_size: number
  tags: string[]
  source_type: string
  is_scanned?: boolean
  has_raw_file?: boolean
  text_length: number
  vocab_count?: number
  node_count?: number
  question_count?: number
  created_at: string
  updated_at: string
}

export interface KnowledgeNode {
  id: number
  parent_id: number | null
  subject: string
  title: string
  summary: string
  mastery: number
  source_material_id: number | null
  source_obsidian_file: string
  tags: string[]
  q_count?: number
  wrong_count?: number
}

export interface VocabWord {
  id: number
  word: string
  phonetic: string
  meaning: string
  example_en: string
  example_zh: string
  source_tag: string
  material_id?: number | null
  material_title?: string | null
  mastery_level: 'new' | 'learning' | 'review' | 'mastered'
  due_at: string
  reps: number
  lapses: number
}

export interface QuestionOption {
  key: string
  text: string
}

export interface QuestionItem {
  id: number
  group_id: number | null
  group_title?: string | null
  group_material_text?: string | null
  node_title?: string | null
  source_material_id?: number | null
  source_material_title?: string | null
  subject: string
  q_type: 'single' | 'multiple' | 'indefinite' | 'judge' | 'fill' | 'essay'
  stem: string
  options: QuestionOption[]
  answer: string[]
  analysis: string
  rubric: string[]
  difficulty: number
  source: string
  node_id: number | null
  attempt_count: number
  wrong_count: number
}

export interface TrackItem {
  id: number
  playlist_id: number
  title: string
  artist: string
  source_type: 'local' | 'stream_url' | 'builtin_noise'
  file_path: string
  stream_url: string
  sort_order: number
}

export interface PlaylistItem {
  id: number
  name: string
  description: string
  is_focus_default: boolean
  is_rest_default: boolean
  tracks: TrackItem[]
}
