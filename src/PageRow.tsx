import { memo, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { hitsStroke, InkPath, packPoint, toolStroke, useInkTool } from './ink'
import { colorCss, db, newId, now, type Highlight, type MarginNote, type Rect } from './db'
import { pdfjs, type PDFDocumentProxy } from './pdf'
import { segmentPage, type Segment } from './focus'

export type Side = 'left' | 'right'

interface Props {
  paperId: string
  doc: PDFDocumentProxy
  pageNum: number
  baseSize: { w: number; h: number }
  scale: number
  highlights: Highlight[]
  notes: MarginNote[]
  /** 여백 한쪽 너비 (0이면 접힘) */
  marginWidth: number
  focusNoteId: string | null
  /** 따라 읽기로 지금 읽는 곳 (이 쪽이 아니면 빈 배열) */
  focusRects: Rect[]
  onFrameTap: (page: number, rx: number, ry: number, clientX: number, clientY: number) => void
  onMarginTap: (page: number, ry: number, side: Side) => void
  /** 훑어보기 정리가 켜져 있으면 문단마다 버튼을 단다 */
  onSkim?: (page: number, text: string, ry: number) => void
}

const SKIM_MIN_CHARS = 120

function PageRow({ paperId, doc, pageNum, baseSize, scale, highlights, notes, marginWidth, focusNoteId, focusRects, onFrameTap, onMarginTap, onSkim }: Props) {
  const [paras, setParas] = useState<Segment[]>([])
  const tool = useInkTool()
  const frameRef = useRef<HTMLDivElement>(null)
  const [live, setLive] = useState<number[] | null>(null)
  const drawing = useRef<{ id: number; points: number[]; erase: boolean } | null>(null)
  const lastPenUp = useRef(0)
  const pageInk = notes.filter((n) => n.side === 'page' && n.ink)
  const rowRef = useRef<HTMLDivElement>(null)
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const textRef = useRef<HTMLDivElement>(null)
  const [near, setNear] = useState(false)
  const W = baseSize.w * scale
  const H = baseSize.h * scale

  // 화면 가까이 온 페이지만 그린다 (아이패드 메모리 절약)
  useEffect(() => {
    const el = rowRef.current
    if (!el) return
    const io = new IntersectionObserver(([e]) => setNear(e.isIntersecting), { rootMargin: '1500px 0px' })
    io.observe(el)
    return () => io.disconnect()
  }, [])

  useEffect(() => {
    const canvas = canvasRef.current
    const textDiv = textRef.current
    if (!canvas || !textDiv) return
    const frame = textDiv.parentElement!
    delete frame.dataset.textReady
    if (!near) {
      canvas.width = 0
      canvas.height = 0
      textDiv.replaceChildren()
      return
    }
    let cancelled = false
    let task: ReturnType<Awaited<ReturnType<PDFDocumentProxy['getPage']>>['render']> | null = null
    let tl: InstanceType<typeof pdfjs.TextLayer> | null = null
    ;(async () => {
      const page = await doc.getPage(pageNum)
      if (cancelled) return
      const viewport = page.getViewport({ scale })
      const dpr = Math.min(window.devicePixelRatio || 1, 2)
      canvas.width = Math.floor(viewport.width * dpr)
      canvas.height = Math.floor(viewport.height * dpr)
      task = page.render({ canvas, viewport, transform: dpr !== 1 ? [dpr, 0, 0, dpr, 0, 0] : undefined })
      await task.promise
      if (cancelled) return
      textDiv.replaceChildren()
      tl = new pdfjs.TextLayer({ textContentSource: page.streamTextContent(), container: textDiv, viewport })
      await tl.render()
      if (!cancelled) {
        frame.dataset.textReady = '1'
        setParas((segmentPage(frame, 'paragraph') ?? []).filter((p) => p.text.trim().length >= SKIM_MIN_CHARS))
        frame.dispatchEvent(new CustomEvent('textready', { bubbles: true }))
      }
    })().catch((e) => {
      if ((e as Error)?.name !== 'RenderingCancelledException' && !cancelled) console.warn(e)
    })
    return () => {
      cancelled = true
      task?.cancel()
      tl?.cancel()
    }
  }, [near, scale, doc, pageNum])

  // ── 논문 위에 펜·형광펜으로 쓰기 (Apple Pencil, 또는 "손으로 쓰기"를 켰을 때 손가락·마우스) ──
  useEffect(() => {
    const el = frameRef.current
    if (!el) return
    const on = (e: TouchEvent) => {
      if (Array.from(e.touches).some((t) => (t as Touch & { touchType?: string }).touchType === 'stylus')) e.preventDefault()
    }
    el.addEventListener('touchstart', on, { passive: false })
    el.addEventListener('touchmove', on, { passive: false })
    return () => {
      el.removeEventListener('touchstart', on)
      el.removeEventListener('touchmove', on)
    }
  }, [])

  const frameXY = (ev: { clientX: number; clientY: number }) => {
    const r = frameRef.current!.getBoundingClientRect()
    return { x: (ev.clientX - r.left) / H, y: (ev.clientY - r.top) / H }
  }

  function eraseOnPage(x: number, y: number) {
    for (const n of pageInk) {
      if (n.ink && hitsStroke(n.ink, x, y, 0.012)) db.notes.update(n.id, { deleted: 1, updatedAt: now() })
    }
  }

  function onPagePointerDown(e: React.PointerEvent<HTMLDivElement>) {
    if ((e.target as Element).closest('.skim-btn')) return
    if (e.pointerType !== 'pen' && !tool.anyPointer) return
    e.preventDefault()
    window.getSelection()?.removeAllRanges()
    try {
      e.currentTarget.setPointerCapture(e.pointerId)
    } catch {
      // 포인터 캡처가 안 되는 환경
    }
    const { x, y } = frameXY(e)
    const erase = tool.mode === 'eraser'
    drawing.current = { id: e.pointerId, points: erase ? [] : packPoint(x, y, e.pressure || 0.5), erase }
    if (erase) eraseOnPage(x, y)
    else setLive(drawing.current.points)
  }

  function onPagePointerMove(e: React.PointerEvent<HTMLDivElement>) {
    const d = drawing.current
    if (!d || d.id !== e.pointerId) return
    e.preventDefault()
    const events = e.nativeEvent.getCoalescedEvents?.() ?? []
    for (const ev of events.length ? events : [e.nativeEvent]) {
      const { x, y } = frameXY(ev)
      if (d.erase) eraseOnPage(x, y)
      else d.points.push(...packPoint(x, y, ev.pressure || 0.5))
    }
    if (!d.erase) setLive([...d.points])
  }

  function onPagePointerUp(e: React.PointerEvent<HTMLDivElement>) {
    const d = drawing.current
    if (!d || d.id !== e.pointerId) return
    drawing.current = null
    lastPenUp.current = Date.now()
    setLive(null)
    if (d.erase || d.points.length < 6) return
    let minY = Infinity
    for (let i = 1; i < d.points.length; i += 3) minY = Math.min(minY, d.points[i])
    db.notes.add({
      id: newId(),
      paperId,
      page: pageNum,
      y: minY,
      text: '',
      side: 'page',
      ink: toolStroke(tool, d.points),
      updatedAt: now(),
      deleted: 0,
    })
  }

  function handleFrameClick(e: React.MouseEvent<HTMLDivElement>) {
    if (Date.now() - lastPenUp.current < 600) return
    const sel = window.getSelection()
    if (sel && !sel.isCollapsed) return
    const r = e.currentTarget.getBoundingClientRect()
    onFrameTap(pageNum, (e.clientX - r.left) / r.width, (e.clientY - r.top) / r.height, e.clientX, e.clientY)
  }

  return (
    <div className="page-row" ref={rowRef} data-row={pageNum}>
      {marginWidth > 0 && (
        <NotesColumn
          paperId={paperId}
          side="left"
          pageNum={pageNum}
          pageWidth={W}
          width={marginWidth}
          height={H}
          notes={notes}
          highlights={highlights}
          focusNoteId={focusNoteId}
          onMarginTap={onMarginTap}
        />
      )}
      <div
        ref={frameRef}
        className={`pageFrame ${tool.anyPointer ? 'draw-all' : ''} ${tool.mode === 'eraser' ? 'erasing' : ''}`}
        data-page={pageNum}
        style={
          {
            width: W,
            height: H,
            '--scale-factor': scale,
            '--total-scale-factor': scale,
          } as React.CSSProperties
        }
        onClick={handleFrameClick}
        onPointerDown={onPagePointerDown}
        onPointerMove={onPagePointerMove}
        onPointerUp={onPagePointerUp}
        onPointerCancel={onPagePointerUp}
      >
        <canvas ref={canvasRef} style={{ width: W, height: H }} />
        <div className="hl-layer">
          {highlights.map((h) =>
            h.rects.map((r, i) => (
              <div
                key={`${h.id}-${i}`}
                className="hl"
                style={{
                  left: `${r.x * 100}%`,
                  top: `${r.y * 100}%`,
                  width: `${r.w * 100}%`,
                  height: `${r.h * 100}%`,
                  background: colorCss(h.color),
                }}
              />
            )),
          )}
        </div>
        {(pageInk.length > 0 || live) && (
          <svg className="page-ink" width={W} height={H}>
            {pageInk.map((n) => (
              <InkPath key={n.id} ink={n.ink!} height={H} />
            ))}
            {live && <InkPath ink={toolStroke(tool, live)} height={H} />}
          </svg>
        )}
        {focusRects.length > 0 && (
          <div className="focus-layer">
            {focusRects.map((r, i) => (
              <div
                key={i}
                className="focus-band"
                style={{ left: `${r.x * 100}%`, top: `${r.y * 100}%`, width: `${r.w * 100}%`, height: `${r.h * 100}%` }}
              />
            ))}
          </div>
        )}
        <div className="textLayer" ref={textRef} />
        {onSkim &&
          paras.map((p, i) => {
            const r0 = p.rects[0]
            const left = Math.min(...p.rects.map((r) => r.x))
            const right = Math.max(...p.rects.map((r) => r.x + r.w))
            const onLeft = (left + right) / 2 < 0.5
            return (
              <button
                key={i}
                className={`skim-btn ${onLeft ? 'l' : 'r'}`}
                style={{ top: `${r0.y * 100}%` }}
                title="이 문단 훑어보기 정리"
                aria-label="이 문단 훑어보기 정리"
                onPointerDown={(e) => e.stopPropagation()}
                onClick={(e) => {
                  e.stopPropagation()
                  onSkim(pageNum, p.text, r0.y)
                }}
              >
                요
              </button>
            )
          })}
        <div className="page-num">{pageNum}</div>
      </div>
      {marginWidth > 0 && (
        <NotesColumn
          paperId={paperId}
          side="right"
          pageNum={pageNum}
          pageWidth={W}
          width={marginWidth}
          height={H}
          notes={notes}
          highlights={highlights}
          focusNoteId={focusNoteId}
          onMarginTap={onMarginTap}
        />
      )}
    </div>
  )
}

export default memo(PageRow)

interface ColumnProps {
  paperId: string
  side: Side
  pageNum: number
  pageWidth: number
  width: number
  height: number
  notes: MarginNote[]
  highlights: Highlight[]
  focusNoteId: string | null
  onMarginTap: (page: number, ry: number, side: Side) => void
}

const GAP = 8

/**
 * 여백 한쪽. 손가락(또는 마우스)으로 빈 곳을 누르면 그 높이에 글 메모가 생기고,
 * Apple Pencil로는 바로 손글씨를 쓴다. 글 메모 카드끼리는 겹치지 않게 아래로 밀어 쌓는다.
 */
function NotesColumn({ paperId, side, pageNum, pageWidth, width, height, notes, highlights, focusNoteId, onMarginTap }: ColumnProps) {
  const tool = useInkTool()
  const colRef = useRef<HTMLDivElement>(null)
  const [heights, setHeights] = useState<Record<string, number>>({})
  const [live, setLive] = useState<number[] | null>(null)
  const drawing = useRef<{ id: number; points: number[]; erase: boolean } | null>(null)
  const lastPenUp = useRef(0)

  const mine = notes.filter((n) => (n.side ?? 'right') === side)
  const textNotes = mine.filter((n) => !n.ink).sort((a, b) => a.y - b.y)
  const inkNotes = mine.filter((n) => n.ink)

  const tops: Record<string, number> = {}
  let bottom = -Infinity
  for (const n of textNotes) {
    const t = Math.max(n.y * height - 14, bottom + 8, 0)
    tops[n.id] = t
    bottom = t + (heights[n.id] ?? 60)
  }
  const colHeight = Math.max(height, bottom + 16)

  // 아이패드에서 Pencil로 쓸 때 화면이 스크롤되지 않게 한다 (손가락 스크롤은 그대로)
  useEffect(() => {
    const el = colRef.current
    if (!el) return
    const on = (e: TouchEvent) => {
      if (Array.from(e.touches).some((t) => (t as Touch & { touchType?: string }).touchType === 'stylus')) e.preventDefault()
    }
    el.addEventListener('touchstart', on, { passive: false })
    el.addEventListener('touchmove', on, { passive: false })
    return () => {
      el.removeEventListener('touchstart', on)
      el.removeEventListener('touchmove', on)
    }
  }, [])

  const toLocal = (e: React.PointerEvent) => {
    const r = colRef.current!.getBoundingClientRect()
    return { x: (e.clientX - r.left) / height, y: (e.clientY - r.top) / height }
  }

  function eraseAt(x: number, y: number) {
    const tol = 0.012
    for (const n of inkNotes) {
      if (n.ink && hitsStroke(n.ink, x, y, tol)) db.notes.update(n.id, { deleted: 1, updatedAt: now() })
    }
  }

  function onPointerDown(e: React.PointerEvent<HTMLDivElement>) {
    if ((e.target as Element).closest('.note-card')) return
    if (e.pointerType !== 'pen' && !tool.anyPointer) return
    e.preventDefault()
    try {
      e.currentTarget.setPointerCapture(e.pointerId)
    } catch {
      // 포인터 캡처가 안 되는 환경
    }
    const { x, y } = toLocal(e)
    const erase = tool.mode === 'eraser'
    drawing.current = { id: e.pointerId, points: erase ? [] : packPoint(x, y, e.pressure || 0.5), erase }
    if (erase) eraseAt(x, y)
    else setLive(drawing.current.points)
  }

  function onPointerMove(e: React.PointerEvent<HTMLDivElement>) {
    const d = drawing.current
    if (!d || d.id !== e.pointerId) return
    const events = e.nativeEvent.getCoalescedEvents?.() ?? [e.nativeEvent]
    const r = colRef.current!.getBoundingClientRect()
    for (const ev of events.length ? events : [e.nativeEvent]) {
      const x = (ev.clientX - r.left) / height
      const y = (ev.clientY - r.top) / height
      if (d.erase) eraseAt(x, y)
      else d.points.push(...packPoint(x, y, ev.pressure || 0.5))
    }
    if (!d.erase) setLive([...d.points])
  }

  function onPointerUp(e: React.PointerEvent<HTMLDivElement>) {
    const d = drawing.current
    if (!d || d.id !== e.pointerId) return
    drawing.current = null
    lastPenUp.current = Date.now()
    setLive(null)
    if (d.erase || d.points.length < 6) return
    let minY = Infinity
    for (let i = 1; i < d.points.length; i += 3) minY = Math.min(minY, d.points[i])
    db.notes.add({
      id: newId(),
      paperId,
      page: pageNum,
      y: minY,
      text: '',
      side,
      ink: toolStroke(tool, d.points),
      updatedAt: now(),
      deleted: 0,
    })
  }

  function handleClick(e: React.MouseEvent<HTMLDivElement>) {
    if (e.target !== e.currentTarget && !(e.target as Element).closest('.ink-layer')) return
    if (tool.anyPointer || Date.now() - lastPenUp.current < 600) return
    const r = e.currentTarget.getBoundingClientRect()
    const ry = Math.min(1, Math.max(0, (e.clientY - r.top) / height))
    onMarginTap(pageNum, ry, side)
  }

  // 연결선: 하이라이트가 있는 쪽 가장자리 → 메모 카드
  const svgLeft = side === 'right' ? -(pageWidth + GAP) : 0
  const pageLeft = side === 'right' ? 0 : width + GAP // svg 좌표에서 페이지 왼쪽 끝
  const anchorX = side === 'right' ? pageLeft + pageWidth - 6 : pageLeft + 6
  const cardX = side === 'right' ? pageWidth + GAP + 6 : width - 6

  return (
    <div
      ref={colRef}
      className={`margin margin-${side} ${tool.anyPointer ? 'draw-all' : ''} ${tool.mode === 'eraser' ? 'erasing' : ''}`}
      style={{ width, height: colHeight }}
      onClick={handleClick}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={onPointerUp}
    >
      <svg className="ink-layer" width={width} height={colHeight}>
        {inkNotes.map((n) => (
          <InkPath key={n.id} ink={n.ink!} height={height} />
        ))}
        {live && <InkPath ink={toolStroke(tool, live)} height={height} />}
      </svg>
      <svg className="connectors" style={{ left: svgLeft, width: pageWidth + width + GAP, height: colHeight }}>
        {textNotes.map((n) => {
          const h = n.highlightId ? highlights.find((x) => x.id === n.highlightId) : undefined
          const r = h?.rects[0]
          if (!h || !r) return null
          const x1 = anchorX
          const y1 = (r.y + r.h / 2) * height
          const x2 = cardX
          const y2 = tops[n.id] + 18
          const mid = (x1 + x2) / 2
          const stroke = colorCss(h.color).replace(/\/ [\d.]+\)/, '/ 0.9)')
          return (
            <g key={n.id}>
              <circle cx={x1} cy={y1} r={3.5} fill={stroke} />
              <path d={`M${x1} ${y1} C${mid} ${y1}, ${mid} ${y2}, ${x2} ${y2}`} fill="none" stroke={stroke} strokeWidth={1.5} />
            </g>
          )
        })}
      </svg>
      {textNotes.map((n) => (
        <NoteCard
          key={n.id}
          note={n}
          top={tops[n.id]}
          accent={n.highlightId ? highlights.find((x) => x.id === n.highlightId)?.color : undefined}
          autoFocus={n.id === focusNoteId}
          onHeight={(h) => setHeights((prev) => (prev[n.id] === h ? prev : { ...prev, [n.id]: h }))}
        />
      ))}
      {mine.length === 0 && pageNum === 1 && (
        <div className="margin-hint">{side === 'right' ? '누르면 메모 · 펜으로 바로 쓰기' : '여백'}</div>
      )}
    </div>
  )
}

function NoteCard({
  note,
  top,
  accent,
  autoFocus,
  onHeight,
}: {
  note: MarginNote
  top: number
  accent?: Highlight['color']
  autoFocus: boolean
  onHeight: (h: number) => void
}) {
  const [text, setText] = useState(note.text)
  const cardRef = useRef<HTMLDivElement>(null)
  const areaRef = useRef<HTMLTextAreaElement>(null)
  const saveTimer = useRef<number | undefined>(undefined)

  // 다른 기기에서 고친 내용이 들어오면 반영 (입력 중이 아닐 때만)
  useEffect(() => {
    if (document.activeElement !== areaRef.current) setText(note.text)
  }, [note.text])

  useLayoutEffect(() => {
    const a = areaRef.current
    if (a) {
      a.style.height = 'auto'
      a.style.height = `${a.scrollHeight}px`
    }
    if (cardRef.current) onHeight(cardRef.current.offsetHeight)
  })

  useEffect(() => {
    if (autoFocus) areaRef.current?.focus({ preventScroll: true })
  }, [autoFocus])

  function save(value: string) {
    window.clearTimeout(saveTimer.current)
    saveTimer.current = window.setTimeout(() => {
      db.notes.update(note.id, { text: value, updatedAt: now() })
    }, 400)
  }

  async function remove() {
    window.clearTimeout(saveTimer.current)
    await db.notes.update(note.id, { deleted: 1, updatedAt: now() })
  }

  function onBlur() {
    window.clearTimeout(saveTimer.current)
    if (!text.trim()) {
      remove()
    } else if (text !== note.text) {
      db.notes.update(note.id, { text, updatedAt: now() })
    }
  }

  return (
    <div
      ref={cardRef}
      className={`note-card ${note.ai ? 'ai' : ''}`}
      style={{ top, borderLeftColor: accent ? colorCss(accent).replace(/\/ [\d.]+\)/, '/ 1)') : undefined }}
    >
      {note.ai ? <span className="ai-badge" title="훑어보기 정리로 자동으로 뽑은 메모예요. 직접 고칠 수 있어요.">자동</span> : null}
      <textarea
        ref={areaRef}
        value={text}
        rows={1}
        placeholder="메모"
        onChange={(e) => {
          setText(e.target.value)
          save(e.target.value)
        }}
        onBlur={onBlur}
      />
      <button className="note-del" aria-label="메모 삭제" onPointerDown={(e) => e.preventDefault()} onClick={remove}>
        ×
      </button>
    </div>
  )
}
