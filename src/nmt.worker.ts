/// <reference lib="webworker" />
/**
 * 기기 안 번역 모델(M2M100 418M, 8비트, 약 630MB) 일꾼.
 * 처음 한 번 모델을 받아 브라우저 저장소(Cache)에 두고, 그다음부터는 인터넷 없이 번역한다.
 */
import { env, pipeline, type TranslationPipeline } from '@huggingface/transformers'

env.allowLocalModels = false
// 큰 파일은 아래 chunkedFetch가 조각내어 받고 직접 저장한다 (중간에 끊겨도 이어 받기)
env.useBrowserCache = false
declare const __ORT_VERSION__: string
// 실행기(wasm)는 CDN에서 받아 브라우저가 캐시한다 (앱 파일에 넣기엔 너무 크다)
if (env.backends.onnx.wasm) env.backends.onnx.wasm.wasmPaths = `https://cdn.jsdelivr.net/npm/onnxruntime-web@${__ORT_VERSION__}/dist/`

// Meta M2M100(418M)을 브라우저용(ONNX)으로 바꾼 것. 영→한 품질을 직접 확인함.
export const NMT_MODEL = 'Xenova/m2m100_418M'

type In = { id: number; kind: 'load' } | { id: number; kind: 'translate'; texts: string[] }

const CACHE = 'pr-nmt-v2'
const CHUNK = 8 * 1024 * 1024
// Cache API는 주소의 #뒤를 무시하므로 조각마다 다른 가짜 주소를 키로 쓴다
const ck = (url: string, part: string) => `https://nmt-cache.invalid/${encodeURIComponent(url)}/${part}`
const EXPECTED_TOTAL = 640e6
let report: (loaded: number) => void = () => {}
let loadedBytes = 0

async function fetchRetry(url: string, init: RequestInit, tries = 5): Promise<Response> {
  let last: unknown
  for (let i = 0; i < tries; i++) {
    try {
      const r = await fetch(url, init)
      if (r.ok || r.status === 206) return r
      if (r.status === 404) return r
      last = new Error(`HTTP ${r.status}`)
    } catch (e) {
      last = e
    }
    await new Promise((res) => setTimeout(res, 1000 * 2 ** i))
  }
  throw last
}

/** 모델 파일 받기: 작은 파일은 통째로, .onnx는 8MB씩 나눠 받아 저장해 두고 이어 받는다. */
async function chunkedFetch(input: string | URL, init?: RequestInit): Promise<Response> {
  const url = String(input)
  // 라이브러리가 크기만 알아보려는 요청(Range: bytes=0-0)은 그대로 보낸다
  if (init?.method === 'HEAD' || new Headers(init?.headers).has('Range')) return fetchRetry(url, init ?? {})
  const cache = await caches.open(CACHE)
  const whole = await cache.match(ck(url, 'whole'))
  if (whole) return whole
  if (!url.endsWith('.onnx')) {
    const r = await fetchRetry(url, {})
    if (r.ok) await cache.put(ck(url, 'whole'), r.clone())
    return r
  }
  // 전체 크기 알아내기
  let size = Number((await cache.match(ck(url, 'size')))?.headers.get('x-size') ?? 0)
  if (!size) {
    const head = await fetchRetry(url, { headers: { Range: 'bytes=0-0' } })
    size = Number(head.headers.get('content-range')?.split('/')[1] ?? head.headers.get('content-length') ?? 0)
    await head.arrayBuffer().catch(() => null)
    if (!size) throw new Error('모델 파일 크기를 알 수 없어요')
    await cache.put(ck(url, 'size'), new Response('', { headers: { 'x-size': String(size) } }))
  }
  const parts: Blob[] = []
  for (let start = 0, i = 0; start < size; start += CHUNK, i++) {
    const key = ck(url, String(i))
    let hit = await cache.match(key)
    if (!hit) {
      const end = Math.min(size, start + CHUNK) - 1
      const r = await fetchRetry(url, { headers: { Range: `bytes=${start}-${end}` } })
      const buf = await r.arrayBuffer()
      if (buf.byteLength !== end - start + 1) throw new Error(`조각 크기가 맞지 않아요 (${buf.byteLength})`)
      await cache.put(key, new Response(buf))
      hit = await cache.match(key)
    }
    const b = await hit!.blob()
    parts.push(b)
    loadedBytes += b.size
    report(loadedBytes)
  }
  return new Response(new Blob(parts), { headers: { 'content-length': String(size), 'content-type': 'application/octet-stream' } })
}
env.fetch = chunkedFetch as typeof env.fetch

let ready: Promise<TranslationPipeline> | null = null

function load() {
  if (!ready) {
    loadedBytes = 0
    ready = pipeline('translation', NMT_MODEL, { dtype: 'q8', device: 'wasm' }) as Promise<TranslationPipeline>
    ready.catch(() => (ready = null))
  }
  return ready
}

self.onmessage = async (e: MessageEvent<In>) => {
  const m = e.data
  const post = (x: object) => (self as unknown as Worker).postMessage({ id: m.id, ...x })
  report = (loaded) => post({ kind: 'progress', progress: Math.min(99, (loaded / EXPECTED_TOTAL) * 100), loaded, total: EXPECTED_TOTAL })
  try {
    await navigator.storage?.persist?.().catch(() => false)
    const t = await load()
    if (m.kind === 'load') return post({ kind: 'done' })
    const out: string[] = []
    for (const s of m.texts) {
      const r = (await t(s, { src_lang: 'en', tgt_lang: 'ko', max_new_tokens: 256 } as never)) as unknown as { translation_text: string }[]
      out.push(r[0]?.translation_text ?? s)
    }
    post({ kind: 'done', out })
  } catch (err) {
    post({ kind: 'error', message: (err as Error)?.message ?? String(err) })
  }
}
