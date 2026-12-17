import { useLiveQuery } from 'dexie-react-hooks'
import { useRef, useState } from 'react'
import { routeHref } from './App'
import { db, newId, now } from './db'
import { readPdfInfo } from './pdf'
import { useSyncState } from './sync'

export default function Library() {
  const papers = useLiveQuery(
    () => db.papers.filter((p) => !p.deleted).toArray().then((ps) => ps.sort((a, b) => b.updatedAt - a.updatedAt)),
    [],
  )
  const counts = useLiveQuery(async () => {
    const [hs, ns] = await Promise.all([db.highlights.toArray(), db.notes.toArray()])
    const m = new Map<string, { h: number; n: number }>()
    for (const h of hs) if (!h.deleted) m.set(h.paperId, { h: (m.get(h.paperId)?.h ?? 0) + 1, n: m.get(h.paperId)?.n ?? 0 })
    for (const n of ns) if (!n.deleted) m.set(n.paperId, { h: m.get(n.paperId)?.h ?? 0, n: (m.get(n.paperId)?.n ?? 0) + 1 })
    return m
  }, [])
  const wordCount = useLiveQuery(() => db.words.filter((w) => !w.deleted).count(), [])
  const localFiles = useLiveQuery(() => db.files.toCollection().primaryKeys(), [])
  const sync = useSyncState()
  const input = useRef<HTMLInputElement>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  async function addFiles(files: FileList | null) {
    if (!files?.length) return
    setBusy(true)
    setError('')
    try {
      for (const file of Array.from(files)) {
        // 아이패드 Safari는 고른 파일(File)을 그대로 저장하면 나중에 내용이 비어 보일 수 있어 바이트를 복사해 둔다.
        const blob = new Blob([await file.arrayBuffer()], { type: 'application/pdf' })
        const { title, pageCount } = await readPdfInfo(file)
        const id = newId()
        const t = now()
        await db.transaction('rw', db.papers, db.files, async () => {
          await db.papers.add({ id, title, pageCount, lastPage: 1, addedAt: t, updatedAt: t, deleted: 0 })
          await db.files.add({ paperId: id, blob })
        })
      }
    } catch (e) {
      setError(`PDF를 열 수 없어요: ${(e as Error).message}`)
    } finally {
      setBusy(false)
      if (input.current) input.current.value = ''
    }
  }

  async function remove(id: string, title: string) {
    if (!confirm(`"${title}"을(를) 지울까요? 하이라이트와 메모도 함께 사라져요.`)) return
    const t = now()
    await db.transaction('rw', [db.papers, db.files, db.highlights, db.notes], async () => {
      await db.papers.update(id, { deleted: 1, updatedAt: t })
      await db.files.delete(id)
      await db.highlights.where('paperId').equals(id).modify({ deleted: 1, updatedAt: t })
      await db.notes.where('paperId').equals(id).modify({ deleted: 1, updatedAt: t })
    })
  }

  return (
    <div className="screen">
      <header className="topbar">
        <h1>논문 서재</h1>
        <div className="spacer" />
        <a className={`btn sync-${sync.phase}`} href={routeHref({ name: 'account' })} title="동기화">
          {sync.phase === 'off' || sync.phase === 'signed-out'
            ? '동기화 꺼짐'
            : sync.phase === 'syncing'
              ? '맞추는 중…'
              : sync.error
                ? '동기화 오류'
                : '동기화됨'}
        </a>
        <a className="btn" href={routeHref({ name: 'vocab' })}>
          단어장 {wordCount ? <span className="badge">{wordCount}</span> : null}
        </a>
        <button className="btn primary" disabled={busy} onClick={() => input.current?.click()}>
          {busy ? '여는 중…' : '+ PDF 추가'}
        </button>
        <input ref={input} type="file" accept="application/pdf,.pdf" multiple hidden onChange={(e) => addFiles(e.target.files)} />
      </header>

      {error && <p className="error">{error}</p>}

      {papers && papers.length === 0 && (
        <div className="empty">
          <p>아직 논문이 없어요.</p>
          <p className="muted">오른쪽 위 "+ PDF 추가"로 논문 PDF를 넣으세요. 파일은 이 기기 안에만 저장돼요.</p>
        </div>
      )}

      <ul className="paper-list">
        {papers?.map((p) => {
          const c = counts?.get(p.id)
          const pct = p.pageCount ? Math.round((p.lastPage / p.pageCount) * 100) : 0
          return (
            <li key={p.id}>
              <a className="paper-card" href={routeHref({ name: 'paper', id: p.id })}>
                <div className="paper-title">
                  {p.title}
                  {localFiles && !localFiles.includes(p.id) && <span className="tag cloud">서버에 있음 · 열면 내려받기</span>}
                </div>
                <div className="paper-meta">
                  <span>
                    {p.lastPage} / {p.pageCount}쪽
                  </span>
                  <span className="progress">
                    <span style={{ width: `${pct}%` }} />
                  </span>
                  <span>하이라이트 {c?.h ?? 0}</span>
                  <span>메모 {c?.n ?? 0}</span>
                </div>
              </a>
              <button className="icon-btn" aria-label="삭제" title="삭제" onClick={() => remove(p.id, p.title)}>
                ×
              </button>
            </li>
          )
        })}
      </ul>
    </div>
  )
}
