import 'fake-indexeddb/auto'
import { IDBFactory, IDBKeyRange } from 'fake-indexeddb'
import assert from 'node:assert/strict'
import { createDb, wordId } from '../src/db'
import { SyncEngine, type OutgoingRecord, type Remote, type RemoteRecord } from '../src/sync/engine'

// 서버 흉내: Postgres 트리거와 같은 "updated_at이 더 클 때만 덮어쓰기" 규칙
class MemRemote implements Remote {
  rows = new Map<string, RemoteRecord>()
  files = new Map<string, Blob>()
  clock = 0
  private ts() { this.clock++; return new Date(Date.UTC(2026, 0, 1) + this.clock * 10).toISOString() }
  async push(recs: OutgoingRecord[]) {
    for (const r of recs) {
      const k = `${r.kind}/${r.id}`; const old = this.rows.get(k)
      if (old && r.updated_at <= old.updated_at) continue
      this.rows.set(k, { ...structuredClone(r), server_updated_at: this.ts() })
    }
  }
  async pull(cursor: string | null, limit: number) {
    return [...this.rows.values()].filter((r) => !cursor || r.server_updated_at > cursor)
      .sort((a, b) => a.server_updated_at.localeCompare(b.server_updated_at)).slice(0, limit)
  }
  async uploadFile(id: string, b: Blob) { this.files.set(id, b) }
  async downloadFile(id: string) { return this.files.get(id) ?? null }
}
const mem = () => { const m = new Map<string, string>(); return { get: (k: string) => m.get(k) ?? null, set: (k: string, v: string) => void m.set(k, v) } }

const remote = new MemRemote()
const ipad = createDb('ipad', { indexedDB: new IDBFactory(), IDBKeyRange })
const pc = createDb('pc', { indexedDB: new IDBFactory(), IDBKeyRange })
const A = new SyncEngine(ipad, remote, mem(), 'u1', () => t)
const B = new SyncEngine(pc, remote, mem(), 'u1', () => t)
let t = 100000
const tick = () => ++t

// 1) 아이패드에서 논문 추가 + 하이라이트 + 메모 + 단어
await ipad.papers.add({ id: 'p1', title: 'Paper', addedAt: tick(), pageCount: 3, lastPage: 1, updatedAt: t, deleted: 0 })
await ipad.files.add({ paperId: 'p1', blob: new Blob(['%PDF-fake']) })
await ipad.highlights.add({ id: 'h1', paperId: 'p1', page: 1, rects: [{ x: 0, y: 0, w: 1, h: 0.01 }], text: 'x', color: 'yellow', updatedAt: tick(), deleted: 0 })
await ipad.notes.add({ id: 'n1', paperId: 'p1', page: 1, y: 0.2, text: '첫 메모', highlightId: 'h1', updatedAt: tick(), deleted: 0 })
await ipad.words.add({ id: wordId('mitigate'), lemma: 'mitigate', meanings: ['완화하다'], myMeaning: '', createdAt: tick(), updatedAt: t, deleted: 0 })
console.log('A sync', await A.sync())
console.log('B sync', await B.sync())
assert.equal((await pc.notes.get('n1'))?.text, '첫 메모')
assert.equal(await pc.files.get('p1'), undefined, 'PDF는 열 때 받는다')
assert.ok(await B.ensureFile('p1'))
assert.ok(await pc.files.get('p1'))

// 2) PC에서 메모 고치기, 아이패드에서 하이라이트 색 바꾸기 → 둘 다 반영
await pc.notes.update('n1', { text: 'PC에서 고침', updatedAt: tick() })
await ipad.highlights.update('h1', { color: 'red', updatedAt: tick() })
await B.sync(); await A.sync(); await B.sync()
assert.equal((await ipad.notes.get('n1'))?.text, 'PC에서 고침')
assert.equal((await pc.highlights.get('h1'))?.color, 'red')

// 3) 오프라인 충돌: 같은 메모를 두 기기에서 고침 → 나중 수정이 이김
await ipad.notes.update('n1', { text: '아이패드(먼저)', updatedAt: tick() })
await pc.notes.update('n1', { text: 'PC(나중)', updatedAt: tick() })
await A.sync(); await B.sync(); await A.sync()
assert.equal((await ipad.notes.get('n1'))?.text, 'PC(나중)')
assert.equal((await pc.notes.get('n1'))?.text, 'PC(나중)')

// 4) 같은 단어를 두 기기에서 따로 저장 (1단계 때 만든 다른 id 포함) → 하나로 합쳐짐
await pc.words.add({ id: 'legacy-random-id', lemma: 'robust', meanings: [], myMeaning: 'PC 뜻', createdAt: tick(), updatedAt: t, deleted: 0 })
await pc.occurrences.add({ id: 'o1', wordId: 'legacy-random-id', paperId: 'p1', page: 1, surface: 'robust', sentence: 's', createdAt: tick(), updatedAt: t, deleted: 0 })
await ipad.words.add({ id: wordId('robust'), lemma: 'robust', meanings: ['튼튼한'], myMeaning: '아이패드 뜻', createdAt: tick(), updatedAt: t, deleted: 0 })
await A.sync(); await B.sync(); await A.sync()
const pcRobust = await pc.words.where('lemma').equals('robust').toArray()
assert.equal(pcRobust.length, 1)
console.log('pc robust:', pcRobust[0].id, (await pc.occurrences.get('o1'))?.wordId)

// 5) 삭제도 전달
await ipad.notes.update('n1', { deleted: 1, updatedAt: tick() })
await A.sync(); await B.sync()
assert.equal((await pc.notes.get('n1'))?.deleted, 1)

// 6) 한 번 더 돌려도 아무것도 안 바뀜 (메아리 없음)
const before = remote.clock
await A.sync(); await B.sync(); await A.sync()
assert.equal(remote.clock, before, '서버 행이 다시 바뀌면 안 됨')
console.log('ALL SYNC TESTS PASSED')
