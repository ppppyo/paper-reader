// AI 정리: 선택한 본문(예: Introduction의 선행 연구 소개)을 여백용 짧은 한국어 메모로 정리한다.
// Claude API 키는 이 서버 함수의 비밀값(ANTHROPIC_API_KEY)에만 있고, 브라우저로는 절대 가지 않는다.
// Supabase가 로그인한 사용자의 요청만 이 함수로 보내도록 "Verify JWT"를 켜 둔다(기본값).

import Anthropic from 'npm:@anthropic-ai/sdk@^1.22.0'

const client = new Anthropic() // ANTHROPIC_API_KEY 비밀값을 읽는다

const MAX_CHARS = 40_000

const SYSTEM = `You help a graduate student skim parts of a research paper they have decided not to read closely, such as the related-work overview in an Introduction.
Turn the passage into margin notes in Korean that can be read in a few seconds.

- One bullet per prior work or idea: "이름/저자(연도) — 무엇을 했는지 — 이 논문이 지적하는 한계" when the passage gives these. Skip parts it doesn't give.
- End with one bullet starting with "→ 이 논문:" saying what gap this paper claims to fill, only if the passage states it.
- Keep technical terms, model names and citations in English as written. Do not add facts that are not in the passage.
- At most 10 bullets, each under 80 Korean characters where possible. Plain "- " bullets only, no headings, no preamble, no closing remarks.`

const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, 'Content-Type': 'application/json' } })

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors })
  if (req.method !== 'POST') return json({ error: 'POST만 받아요' }, 405)

  let text = ''
  let title = ''
  try {
    const body = await req.json()
    text = String(body?.text ?? '').trim()
    title = String(body?.title ?? '').slice(0, 300)
  } catch {
    return json({ error: '요청 형식이 잘못됐어요' }, 400)
  }
  if (text.length < 40) return json({ error: '정리할 글이 너무 짧아요. 한 문단 이상 선택해 주세요.' }, 400)
  if (text.length > MAX_CHARS) return json({ error: `한 번에 ${MAX_CHARS.toLocaleString()}자까지 정리할 수 있어요.` }, 413)

  try {
    const response = await client.beta.messages.create({
      model: 'claude-opus-5-5',
      max_tokens: 16000,
      output_config: { effort: 'medium' },
      // 안전 분류기가 거절하면 서버에서 다른 모델로 자동으로 다시 시도한다
      betas: ['server-side-fallback-2026-07-01'],
      fallbacks: 'default',
      system: SYSTEM,
      messages: [
        {
          role: 'user',
          content: `${title ? `Paper title: ${title}\n\n` : ''}<passage>\n${text}\n</passage>`,
        },
      ],
    })

    if (response.stop_reason === 'refusal') return json({ error: '이 부분은 정리할 수 없다는 응답을 받았어요.' }, 422)

    const notes = response.content
      .filter((b): b is Anthropic.Beta.BetaTextBlock => b.type === 'text')
      .map((b) => b.text)
      .join('\n')
      .trim()
    if (!notes) return json({ error: '빈 응답을 받았어요. 다시 시도해 주세요.' }, 502)

    return json({ notes, model: response.model, usage: response.usage })
  } catch (error) {
    if (error instanceof Anthropic.AuthenticationError) return json({ error: '서버의 Claude API 키가 맞지 않아요.' }, 500)
    if (error instanceof Anthropic.RateLimitError) return json({ error: '요청이 많아요. 잠시 뒤 다시 시도해 주세요.' }, 429)
    if (error instanceof Anthropic.APIError) return json({ error: `Claude API 오류 (${error.status})` }, 502)
    return json({ error: 'AI 정리 중 문제가 생겼어요.' }, 500)
  }
})
