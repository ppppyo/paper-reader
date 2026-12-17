import { useLiveQuery } from 'dexie-react-hooks'
import { useMemo, useState } from 'react'
import { routeHref } from './App'
import { db, now, type Word } from './db'

export default function Vocab() {
  const words = useLiveQuery(() => db.words.filter((w) => !w.deleted).toArray(), [])
  const occurrences = useLiveQuery(() => db.occurrences.filter((o) => !o.deleted).toArray(), [])
  const papers = useLiveQuery(() => db.papers.toArray(), [])
  const [q, setQ] = useState('')
  const [sort, setSort] = useState<'recent' | 'alpha' | 'count'>('recent')
  const [open, setOpen] = useState<string | null>(null)

  const occByWord = useMemo(() => {
    const m = new Map<string, NonNullable<typeof occurrences>>()
    for (const o of occurrences ?? []) m.set(o.wordId, [...(m.get(o.wordId) ?? []), o])
    return m
  }, [occurrences])
  const paperTitle = useMemo(() => new Map((papers ?? []).map((p) => [p.id, p.title])), [papers])

  const list = useMemo(() => {
    const needle = q.trim().toLowerCase()
    const filtered = (words ?? []).filter(
      (w) =>
        !needle ||
        w.lemma.includes(needle) ||
        w.myMeaning.toLowerCase().includes(needle) ||
        w.meanings.some((m) => m.includes(needle)),
    )
    const count = (w: Word) => occByWord.get(w.id)?.length ?? 0
    return filtered.sort((a, b) =>
      sort === 'alpha' ? a.lemma.localeCompare(b.lemma) : sort === 'count' ? count(b) - count(a) : b.createdAt - a.createdAt,
    )
  }, [words, q, sort, occByWord])

  function exportCsv() {
    const esc = (s: string) => `"${s.replace(/"/g, '""')}"`
    const rows = [['단어', '사전 뜻', '내 뜻', '나온 횟수', '예문', '논문'].map(esc).join(',')]
    for (const w of list) {
      const occ = occByWord.get(w.id) ?? []
      rows.push(
        [
          w.lemma,
          w.meanings.join(' / '),
          w.myMeaning,
          String(occ.length),
          occ[0]?.sentence ?? '',
          [...new Set(occ.map((o) => paperTitle.get(o.paperId) ?? ''))].join(' / '),
        ]
          .map(esc)
          .join(','),
      )
    }
    // 엑셀에서 한글이 깨지지 않도록 BOM을 붙인다
    const blob = new Blob(['\ufeff' + rows.join('\r\n')], { type: 'text/csv;charset=utf-8' })
    const a = document.createElement('a')
    a.href = URL.createObjectURL(blob)
    a.download = `단어장-${new Date().toISOString().slice(0, 10)}.csv`
    a.click()
    URL.revokeObjectURL(a.href)
  }

  async function remove(w: Word) {
    if (!confirm(`"${w.lemma}"을(를) 단어장에서 지울까요?`)) return
    const t = now()
    await db.words.update(w.id, { deleted: 1, updatedAt: t })
    await db.occurrences.where('wordId').equals(w.id).modify({ deleted: 1, updatedAt: t })
  }

  return (
    <div className="screen">
      <header className="topbar">
        <a className="btn" href={routeHref({ name: 'library' })}>
          ← 서재
        </a>
        <h1>단어장</h1>
        <span className="muted small">{words?.length ?? 0}개</span>
        <div className="spacer" />
        <button className="btn" onClick={exportCsv} disabled={!list.length}>
          CSV 내보내기
        </button>
      </header>

      <div className="vocab-tools">
        <input className="search" placeholder="단어나 뜻으로 찾기" value={q} onChange={(e) => setQ(e.target.value)} />
        <select value={sort} onChange={(e) => setSort(e.target.value as typeof sort)}>
          <option value="recent">최근 추가순</option>
          <option value="alpha">알파벳순</option>
          <option value="count">많이 나온 순</option>
        </select>
      </div>

      {words && words.length === 0 && (
        <div className="empty">
          <p>단어장이 비어 있어요.</p>
          <p className="muted">논문을 읽다가 단어를 길게 눌러 선택한 뒤 "단어"를 누르면 여기에 쌓여요.</p>
        </div>
      )}

      <ul className="word-list">
        {list.map((w) => {
          const occ = occByWord.get(w.id) ?? []
          const isOpen = open === w.id
          return (
            <li key={w.id} className="word-item">
              <div className="word-row">
                <button className="word-lemma" onClick={() => setOpen(isOpen ? null : w.id)}>
                  {w.lemma}
                </button>
                <div className="word-meaning">
                  {w.meanings.length ? w.meanings.slice(0, 2).join(' · ') : <span className="muted">사전 뜻 없음</span>}
                </div>
                <span className="tag" title="나온 문장 수">
                  {occ.length}
                </span>
                <button className="icon-btn" aria-label="삭제" onClick={() => remove(w)}>
                  ×
                </button>
              </div>
              <MyMeaningInput word={w} />
              {isOpen && (
                <div className="word-detail">
                  {w.meanings.length > 2 && (
                    <ol className="meanings">
                      {w.meanings.map((m, i) => (
                        <li key={i}>{m}</li>
                      ))}
                    </ol>
                  )}
                  {occ.map((o) => (
                    <div key={o.id} className="occ">
                      <blockquote className="context">{o.sentence || o.surface}</blockquote>
                      <a className="small" href={routeHref({ name: 'paper', id: o.paperId, page: o.page })}>
                        {paperTitle.get(o.paperId) ?? '지워진 논문'} · {o.page}쪽
                      </a>
                    </div>
                  ))}
                </div>
              )}
            </li>
          )
        })}
      </ul>
    </div>
  )
}

function MyMeaningInput({ word }: { word: Word }) {
  const [v, setV] = useState(word.myMeaning)
  return (
    <input
      className="my-meaning"
      placeholder="내 뜻 적기"
      value={v}
      onChange={(e) => setV(e.target.value)}
      onBlur={() => v !== word.myMeaning && db.words.update(word.id, { myMeaning: v, updatedAt: now() })}
    />
  )
}
