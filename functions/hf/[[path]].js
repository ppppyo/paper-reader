// Cloudflare Pages Function: /hf/<repo>/resolve/main/<file> → huggingface.co
// 아이패드 Safari가 huggingface.co에 직접 받지 못하는 경우가 있어, 같은 주소(이 사이트)로 대신 받아 넘겨준다.
// 번역 모델 하나만 허용한다. 무료 플랜 안에서 동작 (요청 수만 세고, 전송량은 과금하지 않음).
const ALLOWED = ['Xenova/m2m100_418M/resolve/main/']
const PASS = ['content-type', 'content-length', 'content-range', 'accept-ranges', 'etag', 'last-modified']

export async function onRequest({ request, params }) {
  if (request.method !== 'GET' && request.method !== 'HEAD') return new Response('method not allowed', { status: 405 })
  const path = [].concat(params.path ?? []).join('/')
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
