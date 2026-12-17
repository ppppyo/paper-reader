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

export function skimSummary(text: string): string {
  const sentences = splitSentences(text)
  const picked: { i: number; kind: Kind; score: number }[] = []
  sentences.forEach((s, i) => {
    const cites = (s.match(CITATION) ?? []).length
    const names = findNames(s).length
    let kind: Kind | null = null
    if (CONTRIB.test(s)) kind = 'contrib'
    else if (GAP.test(s)) kind = 'gap'
    else if (cites > 0 || PRIOR.test(s) || names > 0) kind = 'prior'
    if (kind) picked.push({ i, kind, score: cites * 2 + names + (kind === 'prior' ? 0 : 10) })
  })

  const keep = new Set<number>()
  for (const kind of ['contrib', 'gap', 'prior'] as Kind[]) {
    picked
      .filter((p) => p.kind === kind)
      .sort((a, b) => b.score - a.score || a.i - b.i)
      .slice(0, LIMIT[kind])
      .forEach((p) => keep.add(p.i))
  }

  const lines: string[] = []
  const names = findNames(text).slice(0, 8)
  if (names.length) lines.push(`언급: ${names.join(', ')}`)

  const chosen = picked.filter((p) => keep.has(p.i)).sort((a, b) => a.i - b.i)
  if (chosen.length) {
    for (const p of chosen) lines.push(`• [${LABEL[p.kind]}] ${shorten(sentences[p.i])}`)
  } else {
    // 단서가 없으면 첫 문장과 마지막 문장
    const ends = sentences.length > 1 ? [sentences[0], sentences[sentences.length - 1]] : sentences
    for (const s of ends) lines.push(`• ${shorten(s)}`)
  }
  return lines.join('\n')
}
