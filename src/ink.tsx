import { getStroke } from 'perfect-freehand'
import { createContext, useContext } from 'react'
import type { HighlightColor, InkStroke } from './db'

export interface InkTool {
  mode: 'pen' | 'highlighter' | 'eraser'
  color: string
  /** 형광펜 색 */
  hlColor: HighlightColor
  /** 손가락·마우스로도 쓰기 (꺼져 있으면 Apple Pencil만 쓰고, 손가락은 스크롤·메모 만들기) */
  anyPointer: boolean
}

export const PEN_COLORS = [
  { color: '#1d1d1f', label: '검정' },
  { color: '#1f5fd6', label: '파랑' },
  { color: '#d33a2c', label: '빨강' },
]

export const InkToolContext = createContext<InkTool>({ mode: 'pen', color: PEN_COLORS[0].color, hlColor: 'yellow', anyPointer: false })
export const useInkTool = () => useContext(InkToolContext)

/** 저장된 획(쪽 높이 비율 좌표)을 화면 픽셀 크기의 SVG 경로로 바꾼다. */
export function strokePath(p: number[], pageHeight: number): string {
  const pts: [number, number, number][] = []
  let pressured = false
  for (let i = 0; i + 2 < p.length; i += 3) {
    pts.push([p[i] * pageHeight, p[i + 1] * pageHeight, p[i + 2]])
    if (Math.abs(p[i + 2] - 0.5) > 0.01) pressured = true
  }
  const outline = getStroke(pts, {
    size: Math.max(1.6, pageHeight * 0.0026),
    thinning: 0.55,
    smoothing: 0.5,
    streamline: 0.35,
    simulatePressure: !pressured,
  })
  if (outline.length < 2) return ''
  const d = outline.reduce<string[]>((acc, [x0, y0], i, arr) => {
    const [x1, y1] = arr[(i + 1) % arr.length]
    acc.push(`${x0.toFixed(1)},${y0.toFixed(1)} ${((x0 + x1) / 2).toFixed(1)},${((y0 + y1) / 2).toFixed(1)}`)
    return acc
  }, [])
  return `M${d[0].split(' ')[0]} Q${d.join(' ')} Z`
}

/** 저장 크기를 줄이려고 좌표를 반올림한다 */
export const packPoint = (x: number, y: number, pressure: number) => [
  Math.round(x * 1e4) / 1e4,
  Math.round(y * 1e4) / 1e4,
  Math.round(pressure * 100) / 100,
]

/** (x, y)가 획에서 tol 안쪽인지 (쪽 높이 비율 단위) */
export function hitsStroke(ink: InkStroke, x: number, y: number, tol: number) {
  const p = ink.p
  if (ink.hl) tol = Math.max(tol, 0.009)
  for (let i = 0; i + 2 < p.length; i += 3) {
    if (Math.abs(p[i] - x) < tol && Math.abs(p[i + 1] - y) < tol) return true
  }
  return false
}

/** 형광펜 색 (겹쳐 칠해도 글자가 보이게 multiply로 섞는다) */
export const HL_INK: Record<HighlightColor, string> = {
  yellow: '#ffd60a',
  green: '#5fd47c',
  blue: '#5aaaff',
  red: '#ff7a70',
}

/** 형광펜 획: 굵고 반투명한 선 */
export function highlighterPath(p: number[], pageHeight: number): string {
  const parts: string[] = []
  for (let i = 0; i + 2 < p.length; i += 3) {
    parts.push(`${i ? 'L' : 'M'}${(p[i] * pageHeight).toFixed(1)} ${(p[i + 1] * pageHeight).toFixed(1)}`)
  }
  if (parts.length === 1) parts.push(parts[0].replace('M', 'L'))
  return parts.join(' ')
}

export const highlighterWidth = (pageHeight: number) => Math.max(8, pageHeight * 0.014)

/** 저장된 획 하나를 그린다 (펜이면 채운 모양, 형광펜이면 굵은 선) */
export function InkPath({ ink, height }: { ink: InkStroke; height: number }) {
  if (ink.hl) {
    return (
      <path
        className="hl-ink"
        d={highlighterPath(ink.p, height)}
        fill="none"
        stroke={HL_INK[ink.color as HighlightColor] ?? HL_INK.yellow}
        strokeWidth={highlighterWidth(height)}
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    )
  }
  return <path d={strokePath(ink.p, height)} fill={ink.color} />
}

/** 지금 도구로 만든 획 */
export const toolStroke = (tool: InkTool, p: number[]): InkStroke =>
  tool.mode === 'highlighter' ? { color: tool.hlColor, p, hl: 1 } : { color: tool.color, p }
