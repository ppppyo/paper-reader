/**
 * 훑어보기 정리: AI 없이 기기 안에서만 도는 문장 뽑기 요약.
 * Introduction처럼 선행 연구 소개가 많은 부분에서
 * 선행 연구 / 한계 / 이 논문 문장을 골라 여백 메모용 글로 만든다.
 * 서버로 아무것도 보내지 않고 돈도 들지 않는다.
 */

const ABBREV = /\b(e\.g|i\.e|et al|etc|vs|cf|Fig|Figs|Eq|Eqs|Sec|Tab|Ref|Refs|No|resp|approx|Dr|Mr|Ms|St)\.$/i

export function splitSentences(text: string): string[] {
  const clean = text
    .replace(/(\w)-\s*\n\s*(\w)/g, '$1$2') // 줄 끝 하이픈 이어 붙이기
    .replace(/\s+/g, ' ')
    .trim()
  const out: string[] = []
  const re = /[.?!]["')\]]*\s+(?=["'([]?[A-Z0-9])/g
  let start = 0
  let m: RegExpExecArray | null
  while ((m = re.exec(clean))) {
    const end = m.index + m[0].length
    const chunk = clean.slice(start, end)
    if (ABBREV.test(chunk.trimEnd())) continue
    out.push(chunk.trim())
    start = end
  }
  const rest = clean.slice(start).trim()
  if (rest) out.push(rest)
  return out.filter((s) => s.length > 2)
}

const CONTRIB =
  /\b(in this (paper|work|study|article)|this (paper|work|study)|we (propose|present|introduce|develop|design|show|demonstrate|address|study|investigate|argue|find)|our (approach|method|model|framework|contributions?|results?|work)|contributions? (of|are))\b/i
const GAP =
  /\b(however|but|although|though|despite|nevertheless|limited|limitations?|fails?|failed|suffers?|challeng\w*|remains? (unclear|open|difficult|unknown|unexplored)|lacks?|struggles?|costly|expensive|insufficient|unable|bottleneck|drawbacks?|not (yet|well|been))\b/i
const CITATION = /\[\d+(?:\s*[,–-]\s*\d+)*\]|\([^()]*?(?:et al\.|\d{4}[a-z]?)[^()]*\)/g
const PRIOR =
  /\bet al\.|\b(previous|prior|existing|recent|earlier|traditional|conventional) (work|works|studies|methods|approaches|models|research)\b|\b(was|were|has been|have been) (proposed|introduced|developed|shown)\b/i

const NOT_NAMES = new Set([
  'I', 'A', 'We', 'In', 'On', 'For', 'The', 'This', 'These', 'However', 'II', 'III', 'IV', 'VI', 'VII',
  'Fig', 'Figure', 'Table', 'Section', 'Sec', 'Eq', 'AND', 'OR', 'NOT',
])

/** BERT, GPT-3, ResNet, ViT 같은 모델·방법 이름 후보 */
export function findNames(text: string): string[] {
  const counts = new Map<string, number>()
  const re = /\b([A-Z][a-z]+[A-Z][A-Za-z0-9]*(?:-[A-Za-z0-9]+)*|[A-Z][A-Z0-9]{1,}[a-z]?(?:-[A-Za-z0-9.]+)*)\b/g
  let m: RegExpExecArray | null
  while ((m = re.exec(text))) {
    const n = m[1].replace(/[.-]+$/, '')
    if (NOT_NAMES.has(n) || /^\d/.test(n)) continue
    counts.set(n, (counts.get(n) ?? 0) + 1)
  }
  return [...counts.entries()].sort((a, b) => b[1] - a[1]).map(([n]) => n)
}

function shorten(s: string, max = 170): string {
  const t = s.replace(CITATION, '').replace(/\s+([,.;:])/g, '$1').replace(/\s{2,}/g, ' ').trim()
  if (t.length <= max) return t
  const cut = t.slice(0, max)
  return cut.slice(0, Math.max(cut.lastIndexOf(' '), max - 20)) + '…'
}

type Kind = 'prior' | 'gap' | 'contrib'
const LABEL: Record<Kind, string> = { prior: '선행', gap: '한계', contrib: '이 논문' }
const LIMIT: Record<Kind, number> = { prior: 5, gap: 3, contrib: 3 }

export interface Skim {
  names: string[]
  picked: { kind: Kind; sentence: string }[]
  fallback: boolean
}

export function skim(text: string): Skim {
  const sentences = splitSentences(text)
  const scored: { i: number; kind: Kind; score: number }[] = []
  sentences.forEach((s, i) => {
    const cites = (s.match(CITATION) ?? []).length
    const names = findNames(s).length
    let kind: Kind | null = null
    if (CONTRIB.test(s)) kind = 'contrib'
    else if (GAP.test(s)) kind = 'gap'
    else if (cites > 0 || PRIOR.test(s) || names > 0) kind = 'prior'
    if (kind) scored.push({ i, kind, score: cites * 2 + names + (kind === 'prior' ? 0 : 10) })
  })
  const keep = new Set<number>()
  for (const kind of ['contrib', 'gap', 'prior'] as Kind[]) {
    scored
      .filter((p) => p.kind === kind)
      .sort((a, b) => b.score - a.score || a.i - b.i)
      .slice(0, LIMIT[kind])
      .forEach((p) => keep.add(p.i))
  }
  const chosen = scored.filter((p) => keep.has(p.i)).sort((a, b) => a.i - b.i)
  if (chosen.length) {
    return { names: findNames(text).slice(0, 8), picked: chosen.map((p) => ({ kind: p.kind, sentence: shorten(sentences[p.i]) })), fallback: false }
  }
  const ends = sentences.length > 1 ? [sentences[0], sentences[sentences.length - 1]] : sentences
  return { names: findNames(text).slice(0, 8), picked: ends.map((s) => ({ kind: 'prior' as Kind, sentence: shorten(s) })), fallback: true }
}

// ── 한국어 개요: 규칙으로 만드는 짧은 한 줄씩 ──
const GAP_KO: [RegExp, string][] = [
  [/\b(costly|expensive)\b/i, '비용이 큼'],
  [/\b(slow|inefficient)\b/i, '느리거나 비효율적'],
  [/\bsuffer(?:s|ed)?\b/i, '문제가 있음'],
  [/\bfail(?:s|ed)?\b/i, '잘 안 됨'],
  [/\b(limited|limitations?)\b/i, '한계가 있음'],
  [/\b(lacks?|insufficient)\b/i, '부족함'],
  [/\b(unclear|unknown)\b/i, '불분명함'],
  [/\b(challeng\w*|difficult|struggles?)\b/i, '어려움'],
  [/\b(unexplored|not yet|not been)\b/i, '아직 다뤄지지 않음'],
  [/\bbottleneck\b/i, '병목'],
  [/\bdrawbacks?\b/i, '단점'],
]
const GAP_OBJ = /\b(?:suffer(?:s|ed)? from|lacks?|fail(?:s|ed)? (?:to|on)|struggles? (?:with|to)|limited (?:to|in|by))\s+((?:[\w-]+\s*){1,4})/i
const CONTRIB_KO: [RegExp, string][] = [
  [/\bpropos/i, '제안'],
  [/\bintroduc/i, '도입'],
  [/\bpresent/i, '제시'],
  [/\b(develop|design)/i, '개발'],
  [/\b(show|demonstrat)/i, '보임'],
  [/\b(stud|investigat|analy)/i, '분석'],
  [/\baddress/i, '다룸'],
]

export function koreanOverview(r: Skim): string[] {
  const of = (k: Kind) => r.picked.filter((p) => p.kind === k).map((p) => p.sentence)
  const lines: string[] = []
  const priorNames = [...new Set(of('prior').flatMap(findNames))]
  if (priorNames.length) lines.push(`선행 연구: ${priorNames.slice(0, 8).join(', ')}`)
  else if (of('prior').length && !r.fallback) lines.push(`선행 연구 소개 ${of('prior').length}문장`)
  const gaps: string[] = []
  for (const s of of('gap')) {
    const m = s.match(GAP_OBJ)
    const obj = m?.[1]?.trim().replace(/\s+(and|or|the|a|an|of|in|to|with)$/i, '')
    const hits = GAP_KO.filter(([re]) => re.test(s))
    if (!hits.length) hits.push([/$^/, '문제 지적'])
    for (const [re, ko] of hits) {
      const phrase = obj && m && re.test(m[0]) ? `${ko} (${obj})` : ko
      if (!gaps.includes(phrase)) gaps.push(phrase)
    }
  }
  if (gaps.length) lines.push(`한계: ${gaps.join(' · ')}`)
  let best: { rank: number; s: string; verb: string } | null = null
  for (const s of of('contrib')) {
    const rank = CONTRIB_KO.findIndex(([re]) => re.test(s))
    if (rank >= 0 && (!best || rank < best.rank)) best = { rank, s, verb: CONTRIB_KO[rank][1] }
  }
  if (best) {
    const own = findNames(best.s).filter((n) => !priorNames.includes(n))
    const makes = best.rank <= 3 // 제안·도입·제시·개발
    lines.push(`이 논문: ${own.length ? `${own.join(', ')} ${best.verb}` : makes ? `새 방법 ${best.verb}` : `${best.verb}함`}`)
  }
  return lines
}

export type Translate = (s: string) => Promise<string>

/** 여백 메모 글. translate가 있으면(PC Chrome 내장 번역) 문장도 한국어로 바꾼다. */
export async function skimNote(text: string, translate?: Translate | null): Promise<string> {
  const r = skim(text)
  const lines = koreanOverview(r)
  const extra = r.names.filter((n) => !lines.some((l) => l.includes(n)))
  if (extra.length) lines.push(`그 밖에 언급: ${extra.join(', ')}`)
  if (lines.length) lines.push('')
  for (const p of r.picked) {
    let s = p.sentence
    if (translate) {
      try {
        s = await translate(s)
      } catch {
        // 번역 실패 시 원문 그대로
      }
    }
    lines.push(r.fallback ? `• ${s}` : `• [${LABEL[p.kind]}] ${s}`)
  }
  return lines.join('\n')
}

/** 예전 이름: 번역 없이 바로 만드는 버전 */
export function skimSummary(text: string): string {
  const r = skim(text)
  const lines = koreanOverview(r)
  const extra = r.names.filter((n) => !lines.some((l) => l.includes(n)))
  if (extra.length) lines.push(`그 밖에 언급: ${extra.join(', ')}`)
  if (lines.length) lines.push('')
  for (const p of r.picked) lines.push(r.fallback ? `• ${p.sentence}` : `• [${LABEL[p.kind]}] ${p.sentence}`)
  return lines.join('\n')
}
