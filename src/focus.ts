// 따라 읽기: 한 쪽의 텍스트 레이어를 문장 또는 문단 단위로 나누고, 각 조각이 화면 어디에 있는지 계산한다.
// 좌표는 페이지 크기에 대한 비율(0~1)이라 확대·축소해도 다시 계산할 필요가 없다.

import type { Rect } from './db'

export type FocusUnit = 'sentence' | 'paragraph'

export interface Segment {
  start: number
  end: number
  rects: Rect[]
  text: string
}

interface Piece {
  node: Text
  start: number // 이 텍스트 노드가 페이지 전체 글자에서 시작하는 위치
  top: number
  height: number
}

interface PageText {
  text: string
  pieces: Piece[]
  /** 문단이 바뀌는 글자 위치들 */
  breaks: number[]
}

// 마침표가 있어도 문장이 끝나지 않는 흔한 약어
const ABBREV = /(?:\b(?:e\.g|i\.e|et al|etc|vs|cf|Fig|Figs|Eq|Eqs|Sec|Tab|Ref|Refs|No|Dr|Mr|Ms|Prof|approx|resp|al|Vol|pp|ca)\.|\b[A-Z]\.)$/

function collect(layer: Element, frameRect: DOMRect): PageText {
  const walker = document.createTreeWalker(layer, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT)
  let text = ''
  const pieces: Piece[] = []
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    if (n.nodeType === Node.TEXT_NODE) {
      const s = n.textContent ?? ''
      if (!s) continue
      const span = n.parentElement!
      const r = span.getBoundingClientRect()
      // 줄 끝의 하이픈으로 나뉜 단어는 이어 붙인다 ("miti-" + "gated")
      if (/[a-z]-$/.test(text.trimEnd()) && /^[a-z]/.test(s) && text.endsWith(' ')) text = text.trimEnd()
      pieces.push({ node: n as Text, start: text.length, top: (r.top - frameRect.top) / frameRect.height, height: r.height / frameRect.height })
      text += s
    } else if ((n as Element).tagName === 'BR') {
      if (!text.endsWith(' ')) text += ' '
    }
  }

  // 문단 경계: 다음 줄과의 세로 간격이 평소 줄 간격보다 확실히 클 때
  const lineTops: { top: number; h: number; at: number }[] = []
  for (const p of pieces) {
    const last = lineTops[lineTops.length - 1]
    if (!last || Math.abs(p.top - last.top) > last.h * 0.5) lineTops.push({ top: p.top, h: p.height, at: p.start })
  }
  const gaps = lineTops.slice(1).map((l, i) => l.top - lineTops[i].top).filter((g) => g > 0)
  const sorted = [...gaps].sort((a, b) => a - b)
  const typical = sorted[Math.floor(sorted.length * 0.4)] ?? 0
  const breaks: number[] = []
  for (let i = 1; i < lineTops.length; i++) {
    const g = lineTops[i].top - lineTops[i - 1].top
    // 간격이 크거나, 위로 돌아가면(다음 단) 새 문단으로 본다
    if (g < 0) {
      // 2단 논문에서 오른쪽 단으로 넘어가는 것: 문단 경계로 보지 않고 넘어간다
      continue
    }
    if (typical && g > typical * 1.45) breaks.push(lineTops[i].at)
  }
  return { text, pieces, breaks }
}

function sentenceStarts(text: string, breaks: number[]): number[] {
  const starts = new Set<number>([0, ...breaks])
  const re = /[.?!]["')\]]*\s+(?=["'([]?[A-Z0-9])/g
  for (let m = re.exec(text); m; m = re.exec(text)) {
    const before = text.slice(Math.max(0, m.index - 12), m.index + 1)
    if (ABBREV.test(before)) continue
    // 소수점(3.5)이나 번호(1.)는 위 정규식의 공백 조건으로 대부분 걸러진다
    starts.add(m.index + m[0].length)
  }
  return [...starts].filter((s) => s < text.length).sort((a, b) => a - b)
}

function locate(pieces: Piece[], offset: number): { node: Text; offset: number } {
  let lo = 0
  let hi = pieces.length - 1
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1
    if (pieces[mid].start <= offset) lo = mid
    else hi = mid - 1
  }
  const p = pieces[lo]
  return { node: p.node, offset: Math.min(Math.max(0, offset - p.start), p.node.length) }
}

function rectsFor(pieces: Piece[], start: number, end: number, frameRect: DOMRect): Rect[] {
  const range = document.createRange()
  const a = locate(pieces, start)
  const b = locate(pieces, end)
  range.setStart(a.node, a.offset)
  range.setEnd(b.node, b.offset)
  const out: Rect[] = []
  for (const r of Array.from(range.getClientRects())) {
    if (r.width < 1 || r.height < 1) continue
    const h = r.height / frameRect.height
    if (h > 0.06) continue
    const rect = { x: (r.left - frameRect.left) / frameRect.width, y: (r.top - frameRect.top) / frameRect.height, w: r.width / frameRect.width, h }
    const last = out[out.length - 1]
    // 같은 줄 조각은 합친다
    if (last && Math.abs(last.y - rect.y) < last.h * 0.5 && rect.x <= last.x + last.w + 0.02) {
      const x2 = Math.max(last.x + last.w, rect.x + rect.w)
      last.x = Math.min(last.x, rect.x)
      last.w = x2 - last.x
      last.h = Math.max(last.h, rect.h)
    } else out.push(rect)
  }
  return out
}

/** 렌더된 한 쪽을 문장 또는 문단으로 나눈다. 텍스트 레이어가 없으면 null. */
export function segmentPage(frame: HTMLElement, unit: FocusUnit): Segment[] | null {
  const layer = frame.querySelector('.textLayer')
  if (!layer || frame.dataset.textReady !== '1') return null
  const fr = frame.getBoundingClientRect()
  const pt = collect(layer, fr)
  if (!pt.text.trim()) return []
  const starts = unit === 'sentence' ? sentenceStarts(pt.text, pt.breaks) : [0, ...pt.breaks]
  const segs: Segment[] = []
  for (let i = 0; i < starts.length; i++) {
    const s = starts[i]
    const e = i + 1 < starts.length ? starts[i + 1] : pt.text.length
    const raw = pt.text.slice(s, e)
    const lead = raw.length - raw.trimStart().length
    const trail = raw.length - raw.trimEnd().length
    if (!raw.trim()) continue
    const rects = rectsFor(pt.pieces, s + lead, e - trail, fr)
    if (rects.length) segs.push({ start: s + lead, end: e - trail, rects, text: raw.trim() })
  }
  return segs
}

/** 탭한 점이 들어 있는 조각 (없으면 가장 가까운 조각) */
export function segmentAt(segs: Segment[], rx: number, ry: number): number {
  let best = -1
  let bestD = Infinity
  segs.forEach((s, i) => {
    for (const r of s.rects) {
      const dx = rx < r.x ? r.x - rx : rx > r.x + r.w ? rx - r.x - r.w : 0
      const dy = ry < r.y ? r.y - ry : ry > r.y + r.h ? ry - r.y - r.h : 0
      const d = dx * 0.3 + dy
      if (d < bestD) {
        bestD = d
        best = i
      }
    }
  })
  return bestD < 0.03 ? best : -1
}
