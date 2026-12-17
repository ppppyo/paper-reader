import { createClient, type SupabaseClient } from '@supabase/supabase-js'
import type { OutgoingRecord, Remote, RemoteRecord } from './engine'

const CONFIG_KEY = 'pr:supabase'

export interface SupabaseConfig {
  url: string
  anonKey: string
}

/** 빌드할 때 넣은 값(VITE_SUPABASE_URL, VITE_SUPABASE_ANON_KEY)이 있으면 쓰고, 없으면 앱 설정 화면에서 넣은 값을 쓴다. */
export function readConfig(): SupabaseConfig | null {
  const url = import.meta.env.VITE_SUPABASE_URL as string | undefined
  const anonKey = import.meta.env.VITE_SUPABASE_ANON_KEY as string | undefined
  if (url && anonKey) return { url, anonKey }
  try {
    const saved = JSON.parse(localStorage.getItem(CONFIG_KEY) ?? 'null') as SupabaseConfig | null
    if (saved?.url && saved?.anonKey) return saved
  } catch {
    // 잘못 저장된 값은 무시
  }
  return null
}

export const configFromBuild = () => !!(import.meta.env.VITE_SUPABASE_URL && import.meta.env.VITE_SUPABASE_ANON_KEY)

export function saveConfig(c: SupabaseConfig | null) {
  if (c) localStorage.setItem(CONFIG_KEY, JSON.stringify({ url: c.url.trim().replace(/\/+$/, ''), anonKey: c.anonKey.trim() }))
  else localStorage.removeItem(CONFIG_KEY)
}

let client: SupabaseClient | null = null
let clientKey = ''

export function getClient(): SupabaseClient | null {
  const c = readConfig()
  if (!c) return null
  const key = `${c.url}|${c.anonKey}`
  if (!client || clientKey !== key) {
    client = createClient(c.url, c.anonKey, { auth: { persistSession: true, autoRefreshToken: true } })
    clientKey = key
  }
  return client
}

export class SupabaseRemote implements Remote {
  private sb: SupabaseClient
  private userId: string

  constructor(sb: SupabaseClient, userId: string) {
    this.sb = sb
    this.userId = userId
  }

  async push(records: OutgoingRecord[]) {
    const rows = records.map((r) => ({ ...r, user_id: this.userId }))
    const { error } = await this.sb.from('records').upsert(rows, { onConflict: 'user_id,kind,id' })
    if (error) throw new Error(`올리기 실패: ${error.message}`)
  }

  async pull(cursor: string | null, limit: number): Promise<RemoteRecord[]> {
    let q = this.sb
      .from('records')
      .select('kind,id,data,updated_at,deleted,server_updated_at')
      .order('server_updated_at', { ascending: true })
      .limit(limit)
    if (cursor) q = q.gt('server_updated_at', cursor)
    const { data, error } = await q
    if (error) throw new Error(`받기 실패: ${error.message}`)
    return (data ?? []) as RemoteRecord[]
  }

  private path(paperId: string) {
    return `${this.userId}/${paperId}.pdf`
  }

  async uploadFile(paperId: string, blob: Blob) {
    const { error } = await this.sb.storage
      .from('pdfs')
      .upload(this.path(paperId), blob, { upsert: true, contentType: 'application/pdf' })
    if (error) throw new Error(`PDF 올리기 실패: ${error.message}`)
  }

  async downloadFile(paperId: string) {
    const { data, error } = await this.sb.storage.from('pdfs').download(this.path(paperId))
    if (error) return null
    return data
  }
}
