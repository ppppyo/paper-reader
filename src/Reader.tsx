import { useLiveQuery } from 'dexie-react-hooks'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { routeHref } from './App'
import { HIGHLIGHT_COLORS, colorCss, db, newId, now, type Highlight, type HighlightColor, type MarginNote } from './db'
import LookupSheet from './LookupSheet'
import { HL_INK, InkToolContext, PEN_COLORS, type InkTool } from './ink'
import PageRow, { type Side } from './PageRow'
import { openPdf, type PDFDocumentProxy } from './pdf'
import { segmentAt, segmentPage, type FocusUnit, type Segment } from './focus'
import { readSelection, type SelectionInfo } from './selection'
import { ensureFile } from './sync'
import { aiEnabled } from './ai'
import { skimNote } from './skim'
import { canTranslate, getEnKo } from './translate'
import { nmtEnabled, nmtTranslate } from './nmt'

const LAST_COLOR_KEY = 'pr:lastColor'
const MARGIN_KEY = 'pr:marginOpen'
const ZOOM_KEY = 'pr:zoom'
const FOCUS_KEY = 'pr:focusOn'
const UNIT_KEY = 'pr:focusUnit'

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

const isTyping = (t: EventTarget | null) =>
  t instanceof HTMLElement && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName))

/** 그 쪽의 텍스트 레이어가 준비될 때까지 기다린다 (화면 밖이면 그 쪽으로 스크롤해서 그리게 한다) */
function waitTextReady(page: number, timeout = 4000): Promise<HTMLElement | null> {
  const frame = document.querySelector<HTMLElement>(`[data-page="${page}"]`)
  if (!frame) return Promise.resolve(null)
  if (frame.dataset.textReady === '1') return Promise.resolve(frame)
  frame.scrollIntoView({ block: 'start' })
  return new Promise((resolve) => {
    const done = () => {
      frame.removeEventListener('textready', done)
      window.clearTimeout(t)
      resolve(frame.dataset.textReady === '1' ? frame : null)
    }
    const t = window.setTimeout(done, timeout)
    frame.addEventListener('textready', done)
  })
}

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
  const [missingFile, setMissingFile] = useState(false)
  const [reloadKey, setReloadKey] = useState(0)
  const [attachMsg, setAttachMsg] = useState('')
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
  const [aiOn] = useState(aiEnabled)
  const [focusNoteId, setFocusNoteId] = useState<string | null>(null)
  const [currentPage, setCurrentPage] = useState(1)
  const scrollRef = useRef<HTMLDivElement>(null)
  const winW = useWindowWidth()

  // 펜 도구
  const [ink, setInk] = useState<InkTool>(() => ({ mode: 'pen', color: PEN_COLORS[0].color, hlColor: 'yellow', anyPointer: false }))

  // 따라 읽기
  const [focusOn, setFocusOn] = useState(() => localStorage.getItem(FOCUS_KEY) === '1')
  const [unit, setUnit] = useState<FocusUnit>(() => (localStorage.getItem(UNIT_KEY) as FocusUnit) || 'sentence')
  const [cursor, setCursor] = useState<{ page: number; offset: number } | null>(null)
  const [focusSeg, setFocusSeg] = useState<{ page: number; rects: Segment['rects'] } | null>(null)
  const segCache = useRef(new Map<string, Segment[]>())

  // PDF 열기
  useEffect(() => {
    let task: Awaited<ReturnType<typeof openPdf>>['task'] | null = null
    let alive = true
    ;(async () => {
      setLoadError('')
      setMissingFile(false)
      const blob = await ensureFile(paperId)
      if (!blob) {
        if (alive) setMissingFile(true)
        return
      }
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
  }, [paperId, reloadKey])

  /** 이 기기에 있는 PDF를 이 논문에 연결한다. 연결하면 서버에도 올라가 다른 기기에서도 열린다. */
  async function attachPdf(file: File | undefined) {
    if (!file) return
    setAttachMsg('')
    try {
      const blob = new Blob([await file.arrayBuffer()], { type: 'application/pdf' })
      const opened = await openPdf(blob)
      const pages = opened.doc.numPages
      opened.task.destroy()
      if (paper?.pageCount && pages !== paper.pageCount) {
        setAttachMsg(`쪽수가 달라요 (이 논문 ${paper.pageCount}쪽, 고른 파일 ${pages}쪽). 같은 PDF인지 확인해 주세요.`)
        return
      }
      await db.files.put({ paperId, blob, uploaded: 0 })
      setReloadKey((k) => k + 1)
    } catch (e) {
      setAttachMsg(`PDF를 열 수 없어요: ${(e as Error).message}`)
    }
  }

  useEffect(() => localStorage.setItem(MARGIN_KEY, marginOpen ? '1' : '0'), [marginOpen])
  useEffect(() => localStorage.setItem(ZOOM_KEY, String(zoom)), [zoom])

  const baseW = sizes[0]?.w ?? 612
  // 여백은 양쪽. 화면이 좁으면 여백을 줄여서 본문이 너무 작아지지 않게 한다
  const marginWidth = marginOpen ? Math.min(240, Math.max(140, Math.floor((winW - 24 - 560) / 2))) : 0
  const avail = Math.max(320, winW - 24 - (marginOpen ? 2 * (marginWidth + 8) : 0))
  const scale = (Math.min(avail, 1100) / baseW) * zoom

  // 처음 열 때 마지막으로 읽던 쪽으로 이동
  const restored = useRef(false)
  useEffect(() => {
    if (restored.current || !doc || !paper) return
    restored.current = true
    const target = startPage ?? paper.lastPage
    if (!startPage && paper.readingPos) setCursor(paper.readingPos)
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
    const r0 = sel.rects[0]
    if (withNote) await addNote(sel.page, r0.y + r0.h / 2, h.id, r0.x + r0.w / 2 < 0.5 ? 'left' : 'right')
    clearSelection()
  }

  async function addNote(page: number, y: number, highlightId?: string, side: Side = 'right') {
    const n: MarginNote = { id: newId(), paperId, page, y, text: '', highlightId, side, updatedAt: now(), deleted: 0 }
    await db.notes.add(n)
    setMarginOpen(true)
    setFocusNoteId(n.id)
  }

  const onMarginTap = useCallback(
    (page: number, ry: number, side: Side) => {
      addNote(page, ry, undefined, side)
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
    if (!hit && focusOnRef.current) {
      const segs = segsRef.current(page)
      const i = segs ? segmentAt(segs, rx, ry) : -1
      if (segs && i >= 0) setCursor({ page, offset: segs[i].start })
    }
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
    const r0 = h.rects[0]
    await addNote(h.page, r0.y + r0.h / 2, h.id, r0.x + r0.w / 2 < 0.5 ? 'left' : 'right')
  }

  async function aiSummarize() {
    if (!sel) return
    const { text, page, rects } = sel
    clearSelection()
    await skimText(page, text, rects[0].y)
  }

  /** 글을 훑어보기 정리해서 오른쪽 여백에 붙인다. 버튼을 누른 순간 불러야 기기 안 번역을 쓸 수 있다. */
  const skimText = useCallback(
    async (page: number, text: string, y: number) => {
      const id = newId()
      const base = await skimNote(text, null)
      let written = ''
      let chain: Promise<unknown> = Promise.resolve()
      // 쓰기는 차례대로 (진행 상황과 최종 결과가 엇갈리지 않게)
      const write = (body: string, first = false) => {
        chain = chain.then(async () => {
          if (first) {
            written = body
            await db.notes.add({ id, paperId, page, y, side: 'right', ai: 1, text: body, updatedAt: now(), deleted: 0 })
            return
          }
          const cur = await db.notes.get(id)
          if (!cur || cur.deleted || cur.text !== written) return // 그사이 사용자가 고쳤으면 건드리지 않는다
          written = body
          await db.notes.update(id, { text: body, updatedAt: now() })
        })
        return chain
      }
      let lastStatus = 0
      const status = (st: string) => {
        if (Date.now() - lastStatus < 700) return
        lastStatus = Date.now()
        void write(`${base}\n\n(${st})`)
      }
      const finish = async (tr: (s: string) => Promise<string>) => {
        let failed: Error | null = null
        const ko = await skimNote(text, (s) =>
          tr(s).catch((e: Error) => {
            failed = e
            throw e
          }),
        )
        await write(failed ? `${ko}\n\n(일부 문장 번역 실패: ${(failed as Error).message})` : ko)
      }

      // 1) PC Chrome·Edge: 브라우저 내장 번역 (클릭 직후에 준비를 시작해야 한다)
      if (canTranslate()) {
        const prep = getEnKo(status)
        await write(`${base}\n\n(한국어로 번역하는 중…)`, true)
        setMarginOpen(true)
        const r = await prep
        if (!r.ok) return void (await write(`${base}\n\n(${r.reason})`))
        return finish((s) => r.t.translate(s))
      }
      // 2) 아이패드 등: 받아 둔 번역 모델
      if (nmtEnabled()) {
        await write(`${base}\n\n(기기 안 번역 모델로 번역하는 중… 조금 걸려요)`, true)
        setMarginOpen(true)
        return finish(async (s) => (await nmtTranslate([s], (p) => status(`번역 모델 불러오는 중… ${Math.round(p)}%`)))[0])
      }
      // 3) 번역 없음
      await write(`${base}\n\n(문장은 영어 원문이에요. 동기화 화면에서 "번역 모델 받기"를 하면 이 기기에서도 한국어로 바뀌어요.)`, true)
      setMarginOpen(true)
    },
    [paperId],
  )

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

  const noteCount = notes?.filter((n) => !n.ink).length ?? 0

  // ---- 따라 읽기 ----
  useEffect(() => localStorage.setItem(FOCUS_KEY, focusOn ? '1' : '0'), [focusOn])
  useEffect(() => localStorage.setItem(UNIT_KEY, unit), [unit])

  const getSegs = useCallback(
    (page: number): Segment[] | null => {
      const key = `${page}:${unit}`
      const hit = segCache.current.get(key)
      if (hit) return hit
      const frame = document.querySelector<HTMLElement>(`[data-page="${page}"]`)
      const segs = frame ? segmentPage(frame, unit) : null
      if (segs) segCache.current.set(key, segs)
      return segs
    },
    [unit],
  )
  const segsRef = useRef(getSegs)
  const focusOnRef = useRef(focusOn)
  useEffect(() => {
    segsRef.current = getSegs
    focusOnRef.current = focusOn
  }, [getSegs, focusOn])

  const indexOf = (segs: Segment[], offset: number) => {
    let idx = segs.findIndex((s) => offset < s.end)
    if (idx < 0) idx = segs.length - 1
    return idx
  }

  async function segsReady(page: number) {
    const ready = getSegs(page)
    if (ready) return ready
    const frame = await waitTextReady(page)
    return frame ? getSegs(page) : null
  }

  async function step(dir: 1 | -1) {
    if (!doc) return
    if (!cursor) {
      const segs = await segsReady(currentPage)
      if (segs?.length) setCursor({ page: currentPage, offset: segs[0].start })
      return
    }
    const segs = await segsReady(cursor.page)
    if (segs?.length) {
      const next = indexOf(segs, cursor.offset) + dir
      if (next >= 0 && next < segs.length) {
        setCursor({ page: cursor.page, offset: segs[next].start })
        return
      }
    }
    // 쪽 넘기기 (글자가 없는 쪽은 건너뛴다)
    for (let p = cursor.page + dir; p >= 1 && p <= doc.numPages; p += dir) {
      const s = await segsReady(p)
      if (s?.length) {
        setCursor({ page: p, offset: (dir === 1 ? s[0] : s[s.length - 1]).start })
        return
      }
    }
  }
  const stepRef = useRef(step)
  useEffect(() => {
    stepRef.current = step
  })

  // 지금 읽는 조각의 위치 계산 (쪽이 그려지면 다시)
  useEffect(() => {
    if (!focusOn || !cursor) {
      setFocusSeg(null)
      return
    }
    const compute = () => {
      const segs = getSegs(cursor.page)
      if (!segs?.length) return false
      setFocusSeg({ page: cursor.page, rects: segs[indexOf(segs, cursor.offset)].rects })
      return true
    }
    if (compute()) return
    const frame = document.querySelector<HTMLElement>(`[data-page="${cursor.page}"]`)
    const on = () => compute()
    frame?.addEventListener('textready', on)
    return () => frame?.removeEventListener('textready', on)
  }, [focusOn, cursor, getSegs])

  // 읽는 곳이 화면 위쪽 1/3쯤에 오도록 스크롤
  useEffect(() => {
    const box = scrollRef.current
    if (!focusSeg || !box) return
    const frame = document.querySelector<HTMLElement>(`[data-page="${focusSeg.page}"]`)
    if (!frame) return
    const fr = frame.getBoundingClientRect()
    const br = box.getBoundingClientRect()
    const first = focusSeg.rects[0]
    const last = focusSeg.rects[focusSeg.rects.length - 1]
    const top = fr.top + first.y * fr.height
    const bottom = fr.top + (last.y + last.h) * fr.height
    if (top < br.top + br.height * 0.12 || bottom > br.top + br.height * 0.7) {
      box.scrollBy({ top: top - (br.top + br.height * 0.3), behavior: 'smooth' })
    }
  }, [focusSeg])

  // 위치 저장 (동기화되어 다른 기기에서도 이어 읽기)
  useEffect(() => {
    if (!cursor) return
    const t = window.setTimeout(() => {
      db.papers.update(paperId, { readingPos: cursor, lastPage: cursor.page, updatedAt: now() })
    }, 800)
    return () => window.clearTimeout(t)
  }, [cursor, paperId])

  // PC 키보드: ↓ → 스페이스 j = 다음, ↑ ← k = 이전
  useEffect(() => {
    if (!focusOn) return
    const on = (e: KeyboardEvent) => {
      if (isTyping(e.target) || e.metaKey || e.ctrlKey || e.altKey) return
      if (['ArrowDown', 'ArrowRight', ' ', 'j'].includes(e.key)) {
        e.preventDefault()
        stepRef.current(e.shiftKey && e.key === ' ' ? -1 : 1)
      } else if (['ArrowUp', 'ArrowLeft', 'k'].includes(e.key)) {
        e.preventDefault()
        stepRef.current(-1)
      }
    }
    window.addEventListener('keydown', on)
    return () => window.removeEventListener('keydown', on)
  }, [focusOn])

  function toggleFocus() {
    const on = !focusOn
    setFocusOn(on)
    if (on && !cursor) {
      ;(async () => {
        const segs = await segsReady(currentPage)
        if (segs?.length) setCursor({ page: currentPage, offset: segs[0].start })
      })()
    }
  }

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
        {focusOn && (
          <div className="unit-switch" role="group" aria-label="넘기는 단위">
            <button className={unit === 'sentence' ? 'on' : ''} onClick={() => setUnit('sentence')}>
              문장
            </button>
            <button className={unit === 'paragraph' ? 'on' : ''} onClick={() => setUnit('paragraph')}>
              문단
            </button>
          </div>
        )}
        <button className={`btn ${focusOn ? 'on' : ''}`} onClick={toggleFocus} title="지금 읽는 곳 표시 (키보드 ↓ ↑)">
          따라 읽기
        </button>
        {(
          <div className="pen-tools" role="group" aria-label="펜">
            {PEN_COLORS.map((c) => (
              <button
                key={c.color}
                className={`pen-dot ${ink.mode === 'pen' && ink.color === c.color ? 'on' : ''}`}
                style={{ background: c.color }}
                aria-label={`펜 ${c.label}`}
                title={`펜 ${c.label}`}
                onClick={() => setInk((t) => ({ ...t, mode: 'pen', color: c.color }))}
              />
            ))}
            <span className="pen-sep" />
            {HIGHLIGHT_COLORS.map((c) => (
              <button
                key={c.color}
                className={`hl-dot ${ink.mode === 'highlighter' && ink.hlColor === c.color ? 'on' : ''}`}
                style={{ background: HL_INK[c.color] }}
                aria-label={`형광펜 ${c.label}`}
                title={`형광펜 (${c.label})`}
                onClick={() => setInk((t) => ({ ...t, mode: 'highlighter', hlColor: c.color }))}
              />
            ))}
            <button
              className={`pen-txt ${ink.mode === 'eraser' ? 'on' : ''}`}
              onClick={() => setInk((t) => ({ ...t, mode: t.mode === 'eraser' ? 'pen' : 'eraser' }))}
            >
              지우개
            </button>
            <button
              className={`pen-txt ${ink.anyPointer ? 'on' : ''}`}
              title="켜면 손가락이나 마우스로도 논문과 여백에 그려요 (끄면 Apple Pencil만)"
              onClick={() => setInk((t) => ({ ...t, anyPointer: !t.anyPointer }))}
            >
              손으로 쓰기
            </button>
          </div>
        )}
        <button className={`btn ${marginOpen ? 'on' : ''}`} onClick={() => setMarginOpen((v) => !v)}>
          여백{noteCount ? ` ${noteCount}` : ''}
        </button>
        <a className="btn" href={routeHref({ name: 'vocab' })}>
          단어장
        </a>
      </header>

      <InkToolContext.Provider value={ink}>
      <div className="pages" ref={scrollRef} onScroll={() => hlMenu && setHlMenu(null)}>
        {loadError && <p className="error">{loadError}</p>}
        {missingFile && (
          <div className="panel missing-pdf">
            <h2>이 기기에 PDF가 아직 없어요</h2>
            <p className="muted small">
              하이라이트와 메모는 받아 왔지만 PDF 파일은 서버에 아직 없어요. 둘 중 하나를 해 주세요.
            </p>
            <ol className="small">
              <li>이 논문을 처음 추가한 기기에서 앱을 열고 <b>동기화</b> 화면에서 "지금 동기화"를 누른 뒤, 여기서 <b>다시 확인</b>을 누르세요.</li>
              <li>이 기기에 같은 PDF 파일이 있으면 바로 연결하세요. 연결하면 서버에도 올라가요.</li>
            </ol>
            <div className="row">
              <label className="btn primary">
                PDF 연결하기
                <input type="file" accept="application/pdf,.pdf" hidden onChange={(e) => attachPdf(e.target.files?.[0])} />
              </label>
              <button className="btn" onClick={() => setReloadKey((k) => k + 1)}>다시 확인</button>
            </div>
            {attachMsg && <p className="error">{attachMsg}</p>}
          </div>
        )}
        {!doc && !loadError && !missingFile && <p className="muted center">PDF 여는 중…</p>}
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
              paperId={paperId}
              marginWidth={marginWidth}
              focusNoteId={focusNoteId}
              focusRects={focusSeg?.page === i + 1 ? focusSeg.rects : EMPTY}
              onFrameTap={onFrameTap}
              onMarginTap={onMarginTap}
              onSkim={aiOn ? skimText : undefined}
            />
          ))}
      </div>
      </InkToolContext.Provider>

      {focusOn && (
        <div className="focus-nav">
          <button className="nav-btn prev" aria-label="이전" onClick={() => step(-1)}>
            ↑
          </button>
          <button className="nav-btn" aria-label="다음" onClick={() => step(1)}>
            ↓
          </button>
        </div>
      )}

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
          {aiOn && sel.text.length >= 40 && (
            <button className="tb-btn ai" onClick={aiSummarize} title="선택한 부분에서 선행 연구·한계·이 논문 문장을 골라 여백에 정리 (기기 안에서만, 무료)">
              훑어보기 정리
            </button>
          )}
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
