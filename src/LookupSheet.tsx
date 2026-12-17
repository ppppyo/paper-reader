import { useEffect, useState } from 'react'
import { db, newId, now, wordId, type Word } from './db'
import { lemmaCandidates, lookupKo, type LookupResult } from './dictionary'

interface Props {
  surface: string
  sentence: string
  paperId: string
  page: number
  onClose: () => void
}

/** 단어를 고르면 아래에서 올라오는 사전 창. 저장하면 단어장에 문장·논문·쪽과 함께 들어간다. */
export default function LookupSheet({ surface, sentence, paperId, page, onClose }: Props) {
  const [result, setResult] = useState<LookupResult | null>(null)
  const [error, setError] = useState('')
  const [existing, setExisting] = useState<Word | null>(null)
  const [lemma, setLemma] = useState(lemmaCandidates(surface)[0])
  const [myMeaning, setMyMeaning] = useState('')
  const [saved, setSaved] = useState(false)

  useEffect(() => {
    let alive = true
    ;(async () => {
      // 이미 단어장에 있는 원형이면 먼저 보여 준다
      for (const c of lemmaCandidates(surface)) {
        const w = await db.words.where('lemma').equals(c).first()
        if (w && !w.deleted && alive) {
          setExisting(w)
          setLemma(w.lemma)
          setMyMeaning(w.myMeaning)
          break
        }
      }
      try {
        const r = await lookupKo(surface)
        if (!alive) return
        setResult(r)
        setLemma((cur) => (r.source === 'none' ? cur : r.lemma))
      } catch (e) {
        if (alive) setError((e as Error).message || '사전에 연결할 수 없어요')
      }
    })()
    return () => {
      alive = false
    }
  }, [surface])

  async function save() {
    const t = now()
    const key = lemma.trim().toLowerCase()
    if (!key) return
    await db.transaction('rw', db.words, db.occurrences, async () => {
      let w = await db.words.where('lemma').equals(key).first()
      if (w) {
        await db.words.update(w.id, {
          deleted: 0,
          myMeaning,
          meanings: w.meanings.length ? w.meanings : (result?.meanings ?? []),
          updatedAt: t,
        })
      } else {
        w = { id: wordId(key), lemma: key, meanings: result?.meanings ?? [], myMeaning, createdAt: t, updatedAt: t, deleted: 0 }
        await db.words.add(w)
      }
      await db.occurrences.add({
        id: newId(),
        wordId: w.id,
        paperId,
        page,
        surface,
        sentence,
        createdAt: t,
        updatedAt: t,
        deleted: 0,
      })
    })
    setSaved(true)
    window.setTimeout(onClose, 500)
  }

  return (
    <div className="sheet-backdrop" onClick={onClose}>
      <div className="sheet" onClick={(e) => e.stopPropagation()}>
        <div className="sheet-head">
          <div>
            <div className="sheet-word">{lemma}</div>
            {lemma !== surface.toLowerCase() && <div className="muted small">본문: {surface}</div>}
          </div>
          {existing && <span className="tag">단어장에 있음</span>}
          <div className="spacer" />
          <button className="icon-btn" onClick={onClose} aria-label="닫기">
            ×
          </button>
        </div>

        <div className="sheet-body">
          {!result && !error && <p className="muted">사전 찾는 중…</p>}
          {error && <p className="error">{error}. 뜻을 직접 적어 저장할 수 있어요.</p>}
          {result && result.meanings.length > 0 && (
            <ol className="meanings">
              {result.meanings.map((m, i) => (
                <li key={i}>{m}</li>
              ))}
            </ol>
          )}
          {result && result.meanings.length === 0 && <p className="muted">사전에 뜻이 없어요. 직접 적어 두세요.</p>}
          {result?.url && (
            <a className="small" href={result.url} target="_blank" rel="noreferrer">
              위키낱말사전에서 보기
            </a>
          )}

          {sentence && <blockquote className="context">{sentence}</blockquote>}

          <label className="field">
            <span>원형</span>
            <input value={lemma} onChange={(e) => setLemma(e.target.value)} autoCapitalize="off" autoCorrect="off" />
          </label>
          <label className="field">
            <span>내 뜻 (이 논문에서의 의미)</span>
            <textarea value={myMeaning} rows={2} onChange={(e) => setMyMeaning(e.target.value)} />
          </label>
        </div>

        <div className="sheet-foot">
          <button className="btn" onClick={onClose}>
            닫기
          </button>
          <button className="btn primary" onClick={save} disabled={saved}>
            {saved ? '저장됨' : existing ? '이 문장도 추가' : '단어장에 저장'}
          </button>
        </div>
      </div>
    </div>
  )
}
