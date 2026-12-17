import { memo, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { colorCss, db, now, type Highlight, type MarginNote, type Rect } from './db'
import { pdfjs, type PDFDocumentProxy } from './pdf'

export const MARGIN_WIDTH = 260

interface Props {
  doc: PDFDocumentProxy
  pageNum: number
  baseSize: { w: number; h: number }
  scale: number
  highlights: Highlight[]
  notes: MarginNote[]
  marginOpen: boolean
  focusNoteId: string | null
  /** 따라 읽기로 지금 읽는 곳 (이 쪽이 아니면 빈 배열) */
  focusRects: Rect[]
  onFrameTap: (page: number, rx: number, ry: number, clientX: number, clientY: number) => void
  onMarginTap: (page: number, ry: number) => void
}

function PageRow({ doc, pageNum, baseSize, scale, highlights, notes, marginOpen, focusNoteId, focusRects, onFrameTap, onMarginTap }: Props) {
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

  function handleFrameClick(e: React.MouseEvent<HTMLDivElement>) {
    const sel = window.getSelection()
    if (sel && !sel.isCollapsed) return
    const r = e.currentTarget.getBoundingClientRect()
    onFrameTap(pageNum, (e.clientX - r.left) / r.width, (e.clientY - r.top) / r.height, e.clientX, e.clientY)
  }

  return (
    <div className="page-row" ref={rowRef} data-row={pageNum}>
      <div
        className="pageFrame"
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
        <div className="page-num">{pageNum}</div>
      </div>
      {marginOpen && (
        <NotesColumn
          pageNum={pageNum}
          pageWidth={W}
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
  pageNum: number
  pageWidth: number
  height: number
  notes: MarginNote[]
  highlights: Highlight[]
  focusNoteId: string | null
  onMarginTap: (page: number, ry: number) => void
}

/** 여백: 빈 곳을 누르면 그 높이에 메모 카드가 생긴다. 카드끼리 겹치지 않게 아래로 밀어 쌓는다. */
function NotesColumn({ pageNum, pageWidth, height, notes, highlights, focusNoteId, onMarginTap }: ColumnProps) {
  const [heights, setHeights] = useState<Record<string, number>>({})
  const sorted = [...notes].sort((a, b) => a.y - b.y)
  const tops: Record<string, number> = {}
  let bottom = -Infinity
  for (const n of sorted) {
    const t = Math.max(n.y * height - 14, bottom + 8, 0)
    tops[n.id] = t
    bottom = t + (heights[n.id] ?? 60)
  }
  const colHeight = Math.max(height, bottom + 16)

  function handleClick(e: React.MouseEvent<HTMLDivElement>) {
    if (e.target !== e.currentTarget) return
    const r = e.currentTarget.getBoundingClientRect()
    const ry = Math.min(1, Math.max(0, (e.clientY - r.top) / height))
    onMarginTap(pageNum, ry)
  }

  return (
    <div className="margin" style={{ width: MARGIN_WIDTH, height: colHeight }} onClick={handleClick}>
      <svg className="connectors" style={{ left: -pageWidth, width: pageWidth + MARGIN_WIDTH, height: colHeight }}>
        {sorted.map((n) => {
          const h = n.highlightId ? highlights.find((x) => x.id === n.highlightId) : undefined
          const r = h?.rects[0]
          if (!h || !r) return null
          // 본문 글자를 가로지르지 않도록 페이지 오른쪽 가장자리에서 출발한다
          const x1 = pageWidth - 6
          const y1 = (r.y + r.h / 2) * height
          const x2 = pageWidth + 8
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
      {sorted.map((n) => (
        <NoteCard
          key={n.id}
          note={n}
          top={tops[n.id]}
          accent={n.highlightId ? highlights.find((x) => x.id === n.highlightId)?.color : undefined}
          autoFocus={n.id === focusNoteId}
          onHeight={(h) => setHeights((prev) => (prev[n.id] === h ? prev : { ...prev, [n.id]: h }))}
        />
      ))}
      {notes.length === 0 && <div className="margin-hint">여백을 눌러 메모</div>}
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
      className="note-card"
      style={{ top, borderLeftColor: accent ? colorCss(accent).replace(/\/ [\d.]+\)/, '/ 1)') : undefined }}
    >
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
