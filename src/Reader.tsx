import { useLiveQuery } from 'dexie-react-hooks'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { routeHref } from './App'
import { HIGHLIGHT_COLORS, colorCss, db, newId, now, type Highlight, type HighlightColor, type MarginNote } from './db'
import LookupSheet from './LookupSheet'
import PageRow, { MARGIN_WIDTH } from './PageRow'
import { openPdf, type PDFDocumentProxy } from './pdf'
import { readSelection, type SelectionInfo } from './selection'
import { ensureFile } from './sync'

const LAST_COLOR_KEY = 'pr:lastColor'
const MARGIN_KEY = 'pr:marginOpen'
const ZOOM_KEY = 'pr:zoom'

function useWindowWidth() {
  const [w, setW] = useState(window.innerWidth)
  useEffect(() => {
    const on = () => setW(window.innerWidth)
    window.addEventListener('resize', on)
    return () => window.removeEventListener('resize', on)
  }, [])
  return w
}

function groupByPage<T extends { page: number }>(items: T[] | undefined) {
  const m = new Map<number, T[]>()
  for (const it of items ?? []) {
    const arr = m.get(it.page)
    if (arr) arr.push(it)
    else m.set(it.page, [it])
  }
  return m
}

const EMPTY: never[] = []

export default function Reader({ paperId, startPage }: { paperId: string; startPage?: number }) {
  const paper = useLiveQuery(() => db.papers.get(paperId), [paperId])
  const highlights = useLiveQuery(
    () => db.highlights.where('paperId').equals(paperId).filter((h) => !h.deleted).toArray(),
    [paperId],
  )
  const notes = useLiveQuery(() => db.notes.where('paperId').equals(paperId).filter((n) => !n.deleted).toArray(), [paperId])
  const hlByPage = useMemo(() => groupByPage(highlights), [highlights])
  const notesByPage = useMemo(() => groupByPage(notes), [notes])

  const [doc, setDoc] = useState<PDFDocumentProxy | null>(null)
  const [sizes, setSizes] = useState<{ w: number; h: number }[]>([])
  const [loadError, setLoadError] = useState('')
  const [marginOpen, setMarginOpen] = useState(() => {
    const v = localStorage.getItem(MARGIN_KEY)
    return v ? v === '1' : window.innerWidth >= 1000
  })
  const [zoom, setZoom] = useState(() => Number(localStorage.getItem(ZOOM_KEY)) || 1)
  const [lastColor, setLastColor] = useState<HighlightColor>(
    () => (localStorage.getItem(LAST_COLOR_KEY) as HighlightColor) || 'yellow',
  )
  const [sel, setSel] = useState<SelectionInfo | null>(null)
  const [hlMenu, setHlMenu] = useState<{ h: Highlight; x: number; y: number } | null>(null)
  const [lookup, setLookup] = useState<{ surface: string; sentence: string; page: number } | null>(null)
  const [focusNoteId, setFocusNoteId] = useState<string | null>(null)
  const [currentPage, setCurrentPage] = useState(1)
  const scrollRef = useRef<HTMLDivElement>(null)
  const winW = useWindowWidth()

  // PDF 열기
  useEffect(() => {
    let task: Awaited<ReturnType<typeof openPdf>>['task'] | null = null
    let alive = true
    ;(async () => {
      const blob = await ensureFile(paperId)
      if (!blob) throw new Error('이 기기에 PDF 파일이 없어요. 동기화에 로그인했는지 확인해 주세요.')
      const opened = await openPdf(blob)
      task = opened.task
      const d = opened.doc
      const s: { w: number; h: number }[] = []
      for (let i = 1; i <= d.numPages; i++) {
        const vp = (await d.getPage(i)).getViewport({ scale: 1 })
        s.push({ w: vp.width, h: vp.height })
      }
      if (!alive) return
      setSizes(s)
      setDoc(d)
    })().catch((e) => alive && setLoadError((e as Error).message))
    return () => {
      alive = false
      task?.destroy()
    }
  }, [paperId])

  useEffect(() => localStorage.setItem(MARGIN_KEY, marginOpen ? '1' : '0'), [marginOpen])
  useEffect(() => localStorage.setItem(ZOOM_KEY, String(zoom)), [zoom])

  const baseW = sizes[0]?.w ?? 612
  const avail = Math.max(320, winW - 24 - (marginOpen ? MARGIN_WIDTH : 0))
  const scale = (Math.min(avail, 1100) / baseW) * zoom

  // 처음 열 때 마지막으로 읽던 쪽으로 이동
  const restored = useRef(false)
  useEffect(() => {
    if (restored.current || !doc || !paper) return
    restored.current = true
    const target = startPage ?? paper.lastPage
    if (target > 1) {
      requestAnimationFrame(() => {
        document.querySelector(`[data-row="${target}"]`)?.scrollIntoView({ block: 'start' })
      })
    }
  }, [doc, paper, startPage])

  // 지금 보고 있는 쪽 추적 → 진행률 저장
  useEffect(() => {
    if (!doc) return
    const io = new IntersectionObserver(
      (entries) => {
        for (const e of entries) {
          if (e.isIntersecting) setCurrentPage(Number((e.target as HTMLElement).dataset.row))
        }
      },
      { root: scrollRef.current, rootMargin: '-45% 0px -45% 0px' },
    )
    document.querySelectorAll('[data-row]').forEach((el) => io.observe(el))
    return () => io.disconnect()
  }, [doc, sizes])

  useEffect(() => {
    if (!paper || !restored.current) return
    const t = window.setTimeout(() => {
      if (currentPage !== paper.lastPage) db.papers.update(paperId, { lastPage: currentPage, updatedAt: now() })
    }, 1000)
    return () => window.clearTimeout(t)
  }, [currentPage, paper, paperId])

  // 텍스트 선택 감지 (아이패드는 선택 손잡이를 움직이는 동안 계속 바뀌므로 잠깐 기다린다)
  useEffect(() => {
    let t: number | undefined
    const on = () => {
      window.clearTimeout(t)
      t = window.setTimeout(() => setSel(readSelection()), 250)
    }
    document.addEventListener('selectionchange', on)
    return () => {
      document.removeEventListener('selectionchange', on)
      window.clearTimeout(t)
    }
  }, [])

  const clearSelection = () => {
    window.getSelection()?.removeAllRanges()
    setSel(null)
  }

  async function addHighlight(color: HighlightColor, withNote = false) {
    if (!sel) return
    const t = now()
    const h: Highlight = {
      id: newId(),
      paperId,
      page: sel.page,
      rects: sel.rects,
      text: sel.text,
      color,
      updatedAt: t,
      deleted: 0,
    }
    await db.highlights.add(h)
    setLastColor(color)
    localStorage.setItem(LAST_COLOR_KEY, color)
    if (withNote) await addNote(sel.page, sel.rects[0].y + sel.rects[0].h / 2, h.id)
    clearSelection()
  }

  async function addNote(page: number, y: number, highlightId?: string) {
    const n: MarginNote = { id: newId(), paperId, page, y, text: '', highlightId, updatedAt: now(), deleted: 0 }
    await db.notes.add(n)
    setMarginOpen(true)
    setFocusNoteId(n.id)
  }

  const onMarginTap = useCallback(
    (page: number, ry: number) => {
      addNote(page, ry)
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [paperId],
  )

  const hlRef = useRef(hlByPage)
  useEffect(() => {
    hlRef.current = hlByPage
  }, [hlByPage])
  const onFrameTap = useCallback((page: number, rx: number, ry: number, cx: number, cy: number) => {
    const pad = 0.004
    const hit = (hlRef.current.get(page) ?? []).find((h) =>
      h.rects.some((r) => rx >= r.x - pad && rx <= r.x + r.w + pad && ry >= r.y - pad && ry <= r.y + r.h + pad),
    )
    setHlMenu(hit ? { h: hit, x: cx, y: cy } : null)
  }, [])

  async function recolor(h: Highlight, color: HighlightColor) {
    await db.highlights.update(h.id, { color, updatedAt: now() })
    setHlMenu(null)
  }

  async function removeHighlight(h: Highlight) {
    const t = now()
    await db.highlights.update(h.id, { deleted: 1, updatedAt: t })
    await db.notes.where('highlightId').equals(h.id).modify({ highlightId: undefined, updatedAt: t })
    setHlMenu(null)
  }

  async function noteForHighlight(h: Highlight) {
    setHlMenu(null)
    const existing = notes?.find((n) => n.highlightId === h.id)
    if (existing) {
      setMarginOpen(true)
      setFocusNoteId(null)
      requestAnimationFrame(() => setFocusNoteId(existing.id))
      return
    }
    await addNote(h.page, h.rects[0].y + h.rects[0].h / 2, h.id)
  }

  function openLookup() {
    if (!sel) return
    setLookup({ surface: sel.text, sentence: sel.sentence, page: sel.page })
    clearSelection()
  }

  // 툴바 위치: 선택 영역 아래 (아이패드 기본 메뉴는 위에 뜨므로 겹치지 않게)
  const toolbarStyle = sel
    ? (() => {
        const below = sel.box.bottom + 12
        const top = below + 56 > window.innerHeight ? Math.max(8, sel.box.top - 64) : below
        const center = (sel.box.left + sel.box.right) / 2
        return { top, left: Math.min(Math.max(8, center - 150), window.innerWidth - 308) }
      })()
    : undefined

  const noteCount = notes?.length ?? 0

  return (
    <div className="reader">
      <header className="topbar">
        <a className="btn" href={routeHref({ name: 'library' })}>
          ← 서재
        </a>
        <div className="title" title={paper?.title}>
          {paper?.title ?? ''}
        </div>
        <div className="spacer" />
        <span className="muted small nowrap">
          {currentPage} / {doc?.numPages ?? '…'}
        </span>
        <button className="btn" onClick={() => setZoom((z) => Math.max(0.5, +(z - 0.1).toFixed(2)))} aria-label="축소">
          −
        </button>
        <button className="btn" onClick={() => setZoom((z) => Math.min(3, +(z + 0.1).toFixed(2)))} aria-label="확대">
          +
        </button>
        <button className={`btn ${marginOpen ? 'on' : ''}`} onClick={() => setMarginOpen((v) => !v)}>
          여백{noteCount ? ` ${noteCount}` : ''}
        </button>
        <a className="btn" href={routeHref({ name: 'vocab' })}>
          단어장
        </a>
      </header>

      <div className="pages" ref={scrollRef} onScroll={() => hlMenu && setHlMenu(null)}>
        {loadError && <p className="error">{loadError}</p>}
        {!doc && !loadError && <p className="muted center">PDF 여는 중…</p>}
        {doc &&
          sizes.map((s, i) => (
            <PageRow
              key={i + 1}
              doc={doc}
              pageNum={i + 1}
              baseSize={s}
              scale={scale}
              highlights={hlByPage.get(i + 1) ?? EMPTY}
              notes={notesByPage.get(i + 1) ?? EMPTY}
              marginOpen={marginOpen}
              focusNoteId={focusNoteId}
              onFrameTap={onFrameTap}
              onMarginTap={onMarginTap}
            />
          ))}
      </div>

      {sel && (
        <div className="toolbar" style={toolbarStyle} onPointerDown={(e) => e.preventDefault()}>
          {HIGHLIGHT_COLORS.map((c) => (
            <button
              key={c.color}
              className={`swatch ${c.color === lastColor ? 'last' : ''}`}
              style={{ background: c.css }}
              title={c.label}
              aria-label={`${c.label} 하이라이트`}
              onClick={() => addHighlight(c.color)}
            />
          ))}
          <button className="tb-btn" onClick={() => addHighlight(lastColor, true)}>
            메모
          </button>
          {sel.isWord && (
            <button className="tb-btn strong" onClick={openLookup}>
              단어
            </button>
          )}
        </div>
      )}

      {hlMenu && (
        <div
          className="toolbar"
          style={{ top: Math.min(hlMenu.y + 12, window.innerHeight - 70), left: Math.min(Math.max(8, hlMenu.x - 150), window.innerWidth - 308) }}
        >
          {HIGHLIGHT_COLORS.map((c) => (
            <button
              key={c.color}
              className={`swatch ${c.color === hlMenu.h.color ? 'last' : ''}`}
              style={{ background: colorCss(c.color) }}
              aria-label={c.label}
              title={c.label}
              onClick={() => recolor(hlMenu.h, c.color)}
            />
          ))}
          <button className="tb-btn" onClick={() => noteForHighlight(hlMenu.h)}>
            메모
          </button>
          <button className="tb-btn danger" onClick={() => removeHighlight(hlMenu.h)}>
            지우기
          </button>
        </div>
      )}

      {lookup && (
        <LookupSheet
          surface={lookup.surface}
          sentence={lookup.sentence}
          paperId={paperId}
          page={lookup.page}
          onClose={() => setLookup(null)}
        />
      )}
    </div>
  )
}
