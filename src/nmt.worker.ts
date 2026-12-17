/// <reference lib="webworker" />
/**
 * 기기 안 번역 모델(M2M100 418M, 8비트, 약 630MB) 일꾼.
 * 처음 한 번 모델을 받아 브라우저 저장소(Cache)에 두고, 그다음부터는 인터넷 없이 번역한다.
 */
import { env, pipeline, type TranslationPipeline } from '@huggingface/transformers'

env.allowLocalModels = false
env.useBrowserCache = true
declare const __ORT_VERSION__: string
// 실행기(wasm)는 CDN에서 받아 브라우저가 캐시한다 (앱 파일에 넣기엔 너무 크다)
if (env.backends.onnx.wasm) env.backends.onnx.wasm.wasmPaths = `https://cdn.jsdelivr.net/npm/onnxruntime-web@${__ORT_VERSION__}/dist/`

// Meta M2M100(418M)을 브라우저용(ONNX)으로 바꾼 것. 영→한 품질을 직접 확인함.
export const NMT_MODEL = 'Xenova/m2m100_418M'

type In = { id: number; kind: 'load' } | { id: number; kind: 'translate'; texts: string[] }

let ready: Promise<TranslationPipeline> | null = null

function load(report: (p: number, loaded: number, total: number) => void) {
  if (!ready) {
    ready = pipeline('translation', NMT_MODEL, {
      dtype: 'q8',
      device: 'wasm',
      progress_callback: (info: { status: string; progress?: number; loaded?: number; total?: number }) => {
        if (info.status === 'progress_total') report(info.progress ?? 0, info.loaded ?? 0, info.total ?? 0)
      },
    }) as Promise<TranslationPipeline>
    ready.catch(() => (ready = null))
  }
  return ready
}

self.onmessage = async (e: MessageEvent<In>) => {
  const m = e.data
  const post = (x: object) => (self as unknown as Worker).postMessage({ id: m.id, ...x })
  try {
    const t = await load((progress, loaded, total) => post({ kind: 'progress', progress, loaded, total }))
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
