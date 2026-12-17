import type { Rect } from './db'

export interface SelectionInfo {
  page: number
  rects: Rect[]
  text: string
  /** 화면 기준 선택 영역 (툴바 위치용) */
  box: { left: number; top: number; right: number; bottom: number }
  sentence: string
  isWord: boolean
}

const WORD_RE = /^[A-Za-z][A-Za-z'’-]*[A-Za-z]$/

/** 같은 줄에 붙어 있는 사각형을 하나로 합친다. */
function mergeRects(rects: Rect[]): Rect[] {
  const sorted = [...rects].sort((a, b) => a.y - b.y || a.x - b.x)
  const out: Rect[] = []
  for (const r of sorted) {
    const last = out[out.length - 1]
    const sameLine = last && Math.abs(last.y - r.y) < last.h * 0.5 && Math.abs(last.h - r.h) < last.h * 0.6
    if (last && sameLine && r.x <= last.x + last.w + 0.01) {
      const x2 = Math.max(last.x + last.w, r.x + r.w)
      const y2 = Math.max(last.y + last.h, r.y + r.h)
      last.x = Math.min(last.x, r.x)
      last.y = Math.min(last.y, r.y)
      last.w = x2 - last.x
      last.h = y2 - last.y
    } else {
      out.push({ ...r })
    }
  }
  return out
}

/** 텍스트 레이어의 글자를 이어 붙이고, 선택 시작 위치가 그 안에서 몇 번째 글자인지 찾는다. */
function textWithOffset(layer: Element, node: Node, offset: number) {
  const walker = document.createTreeWalker(layer, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT)
  let text = ''
  let at = -1
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    if (n.nodeType === Node.TEXT_NODE) {
      if (n === node) at = text.length + offset
      text += n.textContent ?? ''
    } else if ((n as Element).tagName === 'BR') {
      text += ' '
    } else if (n === node) {
      at = text.length
    }
  }
  return { text, at: at < 0 ? 0 : at }
}

/** 선택한 곳이 들어 있는 문장을 뽑는다 (단어장에 예문으로 저장). */
export function sentenceAround(layer: Element, node: Node, offset: number): string {
  const { text, at } = textWithOffset(layer, node, offset)
  const before = text.slice(Math.max(0, at - 400), at)
  const after = text.slice(at, at + 400)
  const startM = /[.?!]\s+(?=[^.?!]*$)/.exec(before)
  const start = startM ? startM.index + startM[0].length : 0
  const endM = /[.?!](\s|$)/.exec(after)
  const end = endM ? endM.index + 1 : after.length
  return (before.slice(start) + after.slice(0, end)).replace(/\s+/g, ' ').replace(/-\s(?=[a-z])/g, '').trim()
}

export function readSelection(): SelectionInfo | null {
  const sel = window.getSelection()
  if (!sel || sel.isCollapsed || sel.rangeCount === 0) return null
  const range = sel.getRangeAt(0)
  const startEl = range.startContainer instanceof Element ? range.startContainer : range.startContainer.parentElement
  const frame = startEl?.closest<HTMLElement>('[data-page]')
  const layer = startEl?.closest('.textLayer')
  if (!frame || !layer) return null
  const page = Number(frame.dataset.page)
  const fr = frame.getBoundingClientRect()
  const rects: Rect[] = []
  for (const r of Array.from(range.getClientRects())) {
    if (r.width < 1 || r.height < 1) continue
    const x = (Math.max(r.left, fr.left) - fr.left) / fr.width
    const y = (Math.max(r.top, fr.top) - fr.top) / fr.height
    const x2 = (Math.min(r.right, fr.right) - fr.left) / fr.width
    const y2 = (Math.min(r.bottom, fr.bottom) - fr.top) / fr.height
    const w = x2 - x
    const h = y2 - y
    // 텍스트 레이어 끝의 투명 상자처럼 줄보다 훨씬 큰 사각형은 버린다
    if (w <= 0 || h <= 0 || h > 0.06) continue
    rects.push({ x, y, w, h })
  }
  const text = sel.toString().replace(/\s+/g, ' ').trim()
  if (!rects.length || !text) return null
  const b = range.getBoundingClientRect()
  return {
    page,
    rects: mergeRects(rects),
    text,
    box: { left: b.left, top: b.top, right: b.right, bottom: b.bottom },
    sentence: sentenceAround(layer, range.startContainer, range.startOffset),
    isWord: WORD_RE.test(text),
  }
}
