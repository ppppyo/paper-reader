// Cloudflare Worker 입구.
// 앱 파일(dist)은 정적 자산으로 먼저 나가고, 그 밖의 주소만 여기로 온다.
// /hf/... 는 번역 모델 파일을 huggingface.co에서 대신 받아 넘겨준다 (아이패드 Safari가 직접 받지 못하는 경우 대비).
const ALLOWED = ['Xenova/m2m100_418M/resolve/main/']
const PASS = ['content-type', 'content-length', 'content-range', 'accept-ranges', 'etag', 'last-modified']

async function relay(request, path) {
  if (request.method !== 'GET' && request.method !== 'HEAD') return new Response('method not allowed', { status: 405 })
  if (!ALLOWED.some((p) => path.startsWith(p)) || path.includes('..')) return new Response('not allowed', { status: 403 })
  const headers = new Headers()
  const range = request.headers.get('range')
  if (range) headers.set('range', range)
  const r = await fetch(`https://huggingface.co/${path}`, { method: request.method, headers, redirect: 'follow' })
  const out = new Headers()
  for (const h of PASS) {
    const v = r.headers.get(h)
    if (v) out.set(h, v)
  }
  out.set('cache-control', 'public, max-age=604800')
  return new Response(request.method === 'HEAD' ? null : r.body, { status: r.status, headers: out })
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url)
    const i = url.pathname.indexOf('/hf/')
    if (i >= 0) return relay(request, url.pathname.slice(i + 4))
    if (env.ASSETS) return env.ASSETS.fetch(request)
    return new Response('not found', { status: 404 })
  },
}
