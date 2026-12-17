// 로컬 우선 동기화 엔진.
// - 모든 기록은 먼저 기기(IndexedDB)에 저장된다.
// - push: 마지막으로 올린 뒤 updatedAt이 바뀐 행만 서버에 올린다.
// - pull: 서버 시각(server_updated_at) 기준으로 마지막으로 받은 뒤 바뀐 행만 받는다.
// - 충돌: 행 단위로 updatedAt이 더 큰 쪽이 이긴다 (서버 트리거와 같은 규칙).

import type { AppDb } from '../db'

export const KINDS = ['papers', 'highlights', 'notes', 'words', 'occurrences'] as const
export type Kind = (typeof KINDS)[number]

export interface RemoteRecord {
  kind: Kind
  id: string
  data: Record<string, unknown>
  updated_at: number
  deleted: boolean
  server_updated_at: string
}

export type OutgoingRecord = Omit<RemoteRecord, 'server_updated_at'>

/** 서버 쪽 구현 (Supabase, 테스트용 메모리 서버) */
export interface Remote {
  push(records: OutgoingRecord[]): Promise<void>
  /** cursor 이후 바뀐 행을 server_updated_at 오름차순으로 최대 limit개 */
  pull(cursor: string | null, limit: number): Promise<RemoteRecord[]>
  uploadFile(paperId: string, blob: Blob): Promise<void>
  downloadFile(paperId: string): Promise<Blob | null>
}

/** 사용자·기기별 진행 위치. 브라우저에서는 localStorage, 테스트에서는 메모리. */
export interface CursorStore {
  get(key: string): string | null
  set(key: string, value: string): void
}

export interface SyncResult {
  pushed: number
  pulled: number
  uploaded: number
}

const BATCH = 500
// 같은 시각 근처에 커밋된 행을 놓치지 않도록 받은 위치를 조금 겹쳐서 다시 읽는다
const PULL_OVERLAP_MS = 5000
// 올리는 도중에 고친 행을 놓치지 않도록 조금 겹친다 (다시 올려도 서버에서 무시됨)
const PUSH_OVERLAP_MS = 2000

const tableOf = (db: AppDb, kind: Kind) => db[kind]

export class SyncEngine {
  private running: Promise<SyncResult> | null = null
  private db: AppDb
  private remote: Remote
  private cursors: CursorStore
  private userId: string
  private clock: () => number

  constructor(db: AppDb, remote: Remote, cursors: CursorStore, userId: string, clock: () => number = Date.now) {
    this.db = db
    this.remote = remote
    this.cursors = cursors
    this.userId = userId
    this.clock = clock
  }

  private key(name: string) {
    return `pr:sync:${this.userId}:${name}`
  }

  /** 동시에 두 번 돌지 않게 한다. 돌고 있으면 그 결과를 기다린다. */
  sync(): Promise<SyncResult> {
    if (!this.running) {
      this.running = this.run().finally(() => {
        this.running = null
      })
    }
    return this.running
  }

  private async run(): Promise<SyncResult> {
    const pulled = await this.pullAll()
    const pushed = await this.pushAll()
    const uploaded = await this.uploadFiles()
    return { pushed, pulled, uploaded }
  }

  private async pushAll(): Promise<number> {
    const since = Number(this.cursors.get(this.key('pushed')) ?? 0)
    // 진행 위치는 "이번에 올리기 시작한 기기 시각"으로 남긴다. 받은 행의 시각(다른 기기 시계)으로
    // 정하면, 다른 기기 시계가 빠를 때 이 기기에서 고친 것을 건너뛸 수 있다.
    const startedAt = this.clock() - PUSH_OVERLAP_MS
    const out: OutgoingRecord[] = []
    for (const kind of KINDS) {
      const rows = (await tableOf(this.db, kind).where('updatedAt').above(since).toArray()) as unknown as {
        id: string
        updatedAt: number
        deleted: 0 | 1
      }[]
      for (const r of rows) {
        out.push({ kind, id: r.id, data: r as unknown as Record<string, unknown>, updated_at: r.updatedAt, deleted: !!r.deleted })
      }
    }
    for (let i = 0; i < out.length; i += BATCH) await this.remote.push(out.slice(i, i + BATCH))
    this.cursors.set(this.key('pushed'), String(Math.max(since, startedAt)))
    return out.length
  }

  private async pullAll(): Promise<number> {
    let cursor = this.cursors.get(this.key('pulled'))
    if (cursor) cursor = new Date(new Date(cursor).getTime() - PULL_OVERLAP_MS).toISOString()
    let count = 0
    let last = this.cursors.get(this.key('pulled'))
    for (;;) {
      const batch = await this.remote.pull(cursor, BATCH)
      if (!batch.length) break
      for (const rec of batch) if (await this.apply(rec)) count++
      const tail = batch[batch.length - 1].server_updated_at
      if (!last || tail > last) last = tail
      if (batch.length < BATCH) break
      cursor = tail
    }
    if (last) this.cursors.set(this.key('pulled'), last)
    return count
  }

  /** 서버 행 하나를 기기에 반영한다. 기기 쪽이 더 새것이면 그대로 둔다. */
  private async apply(rec: RemoteRecord): Promise<boolean> {
    const table = tableOf(this.db, rec.kind)
    const local = (await table.get(rec.id)) as { updatedAt: number } | undefined
    if (local && local.updatedAt >= rec.updated_at) return false
    const row = { ...rec.data, id: rec.id, updatedAt: rec.updated_at, deleted: rec.deleted ? 1 : 0 }

    if (rec.kind === 'words') {
      // 1단계 때 저장한 단어는 id가 제각각일 수 있다. 같은 원형이 이미 있으면 하나로 합친다.
      const lemma = (row as { lemma?: string }).lemma
      const dup = lemma ? await this.db.words.where('lemma').equals(lemma).first() : undefined
      if (dup && dup.id !== rec.id) {
        await this.db.transaction('rw', this.db.words, this.db.occurrences, async () => {
          await this.db.occurrences.where('wordId').equals(dup.id).modify({ wordId: rec.id, updatedAt: this.clock() })
          await this.db.words.delete(dup.id)
          await this.db.words.put(row as never)
        })
        return true
      }
    }
    await table.put(row as never)
    if (rec.kind === 'papers' && rec.deleted) await this.db.files.delete(rec.id)
    return true
  }

  private async uploadFiles(): Promise<number> {
    const files = await this.db.files.filter((f) => !f.uploaded).toArray()
    let n = 0
    for (const f of files) {
      const paper = await this.db.papers.get(f.paperId)
      if (!paper || paper.deleted) continue
      await this.remote.uploadFile(f.paperId, f.blob)
      await this.db.files.update(f.paperId, { uploaded: 1 })
      n++
    }
    return n
  }

  /** 다른 기기에서 추가한 논문의 PDF를 처음 열 때 내려받는다. */
  async ensureFile(paperId: string): Promise<Blob | null> {
    const f = await this.db.files.get(paperId)
    if (f) return f.blob
    const blob = await this.remote.downloadFile(paperId)
    if (blob) await this.db.files.put({ paperId, blob, uploaded: 1 })
    return blob
  }
}
