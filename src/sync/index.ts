import type { Session } from '@supabase/supabase-js'
import { useSyncExternalStore } from 'react'
import { db } from '../db'
import { KINDS, SyncEngine } from './engine'
import { SupabaseRemote, getClient } from './supabase'

export type SyncState =
  | { phase: 'off' } // 서버 설정 없음
  | { phase: 'signed-out' }
  | { phase: 'idle'; email: string; lastAt: number | null; error?: string }
  | { phase: 'syncing'; email: string; lastAt: number | null }

let state: SyncState = { phase: 'off' }
const listeners = new Set<() => void>()
const set = (s: SyncState) => {
  state = s
  listeners.forEach((l) => l())
}

export function useSyncState() {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l)
      return () => listeners.delete(l)
    },
    () => state,
  )
}

const cursors = {
  get: (k: string) => localStorage.getItem(k),
  set: (k: string, v: string) => localStorage.setItem(k, v),
}

let engine: SyncEngine | null = null
let email = ''
let lastAt: number | null = null
let timer: number | undefined
let unsubAuth: (() => void) | null = null

/** 지금 바로 맞추기 */
export async function syncNow() {
  if (!engine) return
  set({ phase: 'syncing', email, lastAt })
  try {
    await engine.sync()
    lastAt = Date.now()
    set({ phase: 'idle', email, lastAt })
  } catch (e) {
    set({ phase: 'idle', email, lastAt, error: (e as Error).message || '동기화 실패' })
  }
}

/** 기기에서 무언가 바뀌면 3초 뒤에 맞춘다 (연달아 고치면 한 번만) */
function scheduleSoon() {
  if (!engine) return
  window.clearTimeout(timer)
  timer = window.setTimeout(syncNow, 3000)
}

function applySession(session: Session | null) {
  const sb = getClient()
  if (!sb) {
    engine = null
    set({ phase: 'off' })
    return
  }
  if (!session) {
    engine = null
    set({ phase: 'signed-out' })
    return
  }
  email = session.user.email ?? ''
  engine = new SyncEngine(db, new SupabaseRemote(sb, session.user.id), cursors, session.user.id)
  set({ phase: 'idle', email, lastAt })
  syncNow()
}

let hooked = false
/** 앱 시작 때 한 번 부른다. 서버 설정이 바뀌면 다시 부른다. */
export function startSync() {
  unsubAuth?.()
  unsubAuth = null
  const sb = getClient()
  if (!sb) {
    applySession(null)
    return
  }
  sb.auth.getSession().then(({ data }) => applySession(data.session))
  const { data } = sb.auth.onAuthStateChange((event, session) => {
    if (event === 'SIGNED_IN' || event === 'SIGNED_OUT' || event === 'USER_UPDATED') applySession(session)
  })
  unsubAuth = () => data.subscription.unsubscribe()

  if (hooked) return
  hooked = true
  for (const k of KINDS) {
    db[k].hook('creating', scheduleSoon)
    db[k].hook('updating', scheduleSoon)
  }
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') syncNow()
  })
  window.addEventListener('online', () => syncNow())
  // 다른 기기에서 고친 내용을 받기 위해 화면이 켜져 있는 동안 30초마다 확인
  window.setInterval(() => {
    if (document.visibilityState === 'visible') syncNow()
  }, 30_000)
}

/** 이 기기에 PDF가 없으면(다른 기기에서 추가한 논문) 서버에서 내려받는다. */
export async function ensureFile(paperId: string): Promise<Blob | null> {
  const f = await db.files.get(paperId)
  if (f && f.blob.size > 0) return f.blob
  if (f) await db.files.delete(paperId) // 비어 있는 파일은 없는 것으로 친다
  return engine ? engine.ensureFile(paperId) : null
}
