// 영한 사전 조회: 한국어 위키낱말사전(ko.wiktionary.org)의 "영어" 항목에서 뜻을 가져온다.
// AI가 만든 뜻이 아니라 사전에 실린 뜻만 보여 준다.

export interface LookupResult {
  lemma: string
  meanings: string[]
  source: 'ko.wiktionary' | 'none'
  url?: string
}

const API = 'https://ko.wiktionary.org/w/api.php'

/** 굴절형(mitigated, studies, running …)에서 원형 후보를 만든다. 앞쪽일수록 우선. */
export function lemmaCandidates(word: string): string[] {
  const w = word.toLowerCase().replace(/[’']s$/, '').replace(/[^a-z-]/g, '')
  const out = [w]
  const add = (s: string) => {
    if (s.length >= 2 && !out.includes(s)) out.push(s)
  }
  const undouble = (s: string) => (/([b-df-hj-np-tv-z])\1$/.test(s) ? s.slice(0, -1) : s)

  if (w.endsWith('ies')) add(w.slice(0, -3) + 'y')
  if (w.endsWith('ied')) add(w.slice(0, -3) + 'y')
  if (w.endsWith('es')) add(w.slice(0, -2))
  if (w.endsWith('s') && !w.endsWith('ss')) add(w.slice(0, -1))
  if (w.endsWith('ed')) {
    add(w.slice(0, -1)) // used -> use
    add(w.slice(0, -2)) // walked -> walk
    add(undouble(w.slice(0, -2))) // stopped -> stop
  }
  if (w.endsWith('ing')) {
    add(w.slice(0, -3) + 'e') // making -> make
    add(w.slice(0, -3)) // walking -> walk
    add(undouble(w.slice(0, -3))) // running -> run
  }
  if (w.endsWith('ily')) add(w.slice(0, -3) + 'y')
  if (w.endsWith('ly')) add(w.slice(0, -2))
  return out
}

/** 위키 문법을 걷어 내고 읽을 수 있는 글자만 남긴다. */
export function stripWikitext(s: string): string {
  let t = s
  t = t.replace(/<ref[^>]*\/>/g, '').replace(/<ref[^>]*>[\s\S]*?<\/ref>/g, '')
  t = t.replace(/<[^>]+>/g, '')
  // 템플릿은 안쪽부터 여러 번 걷어 낸다. {{lb|en|...}} 같은 꼬리표는 버린다.
  for (let i = 0; i < 5 && /\{\{[^{}]*\}\}/.test(t); i++) {
    t = t.replace(/\{\{([^{}]*)\}\}/g, (_m, inner: string) => {
      const parts = inner.split('|')
      const name = parts[0].trim()
      // {{[[링크]]}}나 {{뜻|...}}처럼 마지막 인자가 뜻인 경우만 살린다
      if (/^(뜻|gloss|gl|w|링크|l)$/i.test(name) && parts.length > 1) return parts[parts.length - 1]
      return ''
    })
  }
  t = t.replace(/\[\[(?:[^\]|]*\|)?([^\]]+)\]\]/g, '$1')
  t = t.replace(/\[https?:\/\/\S+\s([^\]]+)\]/g, '$1')
  t = t.replace(/'{2,}/g, '')
  t = t.replace(/\s+/g, ' ').replace(/\s+([,.;)])/g, '$1').replace(/\(\s*\)/g, '')
  return t.trim().replace(/^[,;:\s]+|[,;:\s]+$/g, '')
}

/** 문서 위키 문법에서 "영어" 절의 뜻풀이(# 줄)만 뽑는다. */
export function parseEnglishMeanings(wikitext: string): string[] {
  const lines = wikitext.split('\n')
  let inEnglish = false
  let pos = ''
  const out: string[] = []
  for (const raw of lines) {
    const line = raw.trim()
    const h2 = /^==\s*([^=].*?)\s*==$/.exec(line)
    if (h2) {
      inEnglish = /^(\[\[)?영어(\]\])?$/.test(h2[1].trim())
      pos = ''
      continue
    }
    if (!inEnglish) continue
    const h3 = /^={3,}\s*(.+?)\s*={3,}$/.exec(line)
    if (h3) {
      pos = stripWikitext(h3[1])
      continue
    }
    // 보통은 "# 뜻" 줄이고, 일부 문서는 "* '''1.뜻'''"처럼 번호 붙은 글머리표를 쓴다
    const numbered = /^\*\s*(?:'''\s*)?\d+\s*[.)]/.test(line)
    if (/^#(?![:*#])/.test(line) || numbered) {
      const text = stripWikitext(
        line
          .replace(/^[#*]+/, '')
          .replace(/^\s*(?:'''\s*)?\d+\s*[.)]\s*/, '')
          // 영한사전식 가산/불가산 표시(U, C)를 걷어 낸다: "U 추론, 추리;C 추론의 결과"
          .replace(/(^|;)\s*[UC]\s+(?=\S)/g, '$1')
          .replace(/;/g, '; '),
      )
      if (text) out.push(pos && !/어원|발음|참고|파생/.test(pos) ? `(${pos}) ${text}` : text)
    }
  }
  return out.slice(0, 8)
}

export async function lookupKo(word: string): Promise<LookupResult> {
  const candidates = lemmaCandidates(word)
  const params = new URLSearchParams({
    action: 'query',
    prop: 'revisions',
    rvprop: 'content',
    rvslots: 'main',
    titles: candidates.join('|'),
    redirects: '1',
    format: 'json',
    formatversion: '2',
    origin: '*',
  })
  const res = await fetch(`${API}?${params}`)
  if (!res.ok) throw new Error(`사전 서버 오류 (${res.status})`)
  const data = await res.json()
  const pages: { title: string; missing?: boolean; revisions?: { slots: { main: { content: string } } }[] }[] =
    data?.query?.pages ?? []
  const redirects: { from: string; to: string }[] = data?.query?.redirects ?? []
  const byTitle = new Map(pages.map((p) => [p.title, p]))

  for (const c of candidates) {
    const title = redirects.find((r) => r.from === c)?.to ?? c
    const page = byTitle.get(title)
    const content = page?.revisions?.[0]?.slots?.main?.content
    if (!content) continue
    const meanings = parseEnglishMeanings(content)
    if (meanings.length) {
      return {
        lemma: c,
        meanings,
        source: 'ko.wiktionary',
        url: `https://ko.wiktionary.org/wiki/${encodeURIComponent(title)}`,
      }
    }
  }
  return { lemma: candidates[0], meanings: [], source: 'none' }
}
