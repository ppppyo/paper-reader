/**
 * 아이패드처럼 브라우저 내장 번역이 없는 기기를 위한 무료 번역 모델.
 * 사용자가 "번역 모델 받기"를 눌러야만 내려받는다 (한 번, 수백 MB). 그 뒤로는 기기 안에서만 번역한다.
 */
const ON_KEY = 'pr:nmtOn'

export const nmtEnabled = () => localStorage.getItem(ON_KEY) === '1'
export const setNmtEnabled = (on: boolean) => localStorage.setItem(ON_KEY, on ? '1' : '0')

type Out =
  | { id: number; kind: 'progress'; progress: number; loaded: number; total: number; stage?: string }
  | { id: number; kind: 'done'; out?: string[] }
  | { id: number; kind: 'error'; message: string }

let worker: Worker | null = null
let seq = 0
const waiting = new Map<number, { res: (o: string[]) => void; rej: (e: Error) => void; onProgress?: (p: number, mb: number, stage: string) => void }>()

function getWorker() {
  if (!worker) {
    worker = new Worker(new URL('./nmt.worker.ts', import.meta.url), { type: 'module' })
    worker.onmessage = (e: MessageEvent<Out>) => {
      const m = e.data
      const w = waiting.get(m.id)
      if (!w) return
      if (m.kind === 'progress') w.onProgress?.(m.progress, m.total / 1e6, m.stage ?? '')
      else if (m.kind === 'done') {
        waiting.delete(m.id)
        w.res(m.out ?? [])
      } else {
        waiting.delete(m.id)
        w.rej(new Error(m.message))
      }
    }
    worker.onerror = (e) => {
      for (const w of waiting.values()) w.rej(new Error(e.message || '번역 모델을 실행할 수 없어요'))
      waiting.clear()
      worker = null
    }
  }
  return worker
}

function call(msg: { kind: 'load' } | { kind: 'translate'; texts: string[] }, onProgress?: (p: number, mb: number, stage: string) => void) {
  const id = ++seq
  return new Promise<string[]>((res, rej) => {
    waiting.set(id, { res, rej, onProgress })
    getWorker().postMessage({ id, ...msg })
  })
}

/** 모델을 받아 둔다 (이미 받았으면 저장소에서 읽기만 한다) */
export async function loadNmt(onProgress?: (percent: number, totalMb: number, stage: string) => void) {
  // 브라우저가 저장 공간을 마음대로 비우지 않게 부탁한다 (기다리지 않음)
  void navigator.storage?.persist?.().catch(() => false)
  onProgress?.(0, 0, '번역 도구 불러오는 중')
  await call({ kind: 'load' }, onProgress)
}

export async function nmtTranslate(texts: string[], onProgress?: (percent: number, totalMb: number, stage: string) => void) {
  return call({ kind: 'translate', texts }, onProgress)
}
