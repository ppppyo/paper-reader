import Dexie, { type EntityTable } from 'dexie'

// 모든 기록 표에는 id(UUID), updatedAt, deleted를 둔다.
// 2단계 동기화에서 "마지막 동기화 이후 바뀐 행"을 고르는 데 쓴다.
interface Synced {
  id: string
  updatedAt: number
  deleted: 0 | 1
}

export interface Paper extends Synced {
  title: string
  addedAt: number
  pageCount: number
  lastPage: number
  /** 따라 읽기 위치: 쪽과 그 쪽 글자 위치 */
  readingPos?: { page: number; offset: number }
}

export interface PaperFile {
  paperId: string
  blob: Blob
  /** 서버 저장소에 올렸는지 (2단계 동기화) */
  uploaded?: 0 | 1
}

/** 페이지 크기에 대한 비율(0~1)로 저장해 화면 크기가 달라도 같은 자리에 그린다. */
export interface Rect {
  x: number
  y: number
  w: number
  h: number
}

export type HighlightColor = 'yellow' | 'green' | 'red' | 'blue'

export interface Highlight extends Synced {
  paperId: string
  page: number
  rects: Rect[]
  text: string
  color: HighlightColor
}

/** 펜 획 하나: p = [x, y, 필압, x, y, 필압, …]. x·y는 쪽 높이에 대한 비율이라 화면 크기가 달라도 모양이 유지된다. */
export interface InkStroke {
  /** 펜: CSS 색. 형광펜: 하이라이트 색 이름(yellow 등) */
  color: string
  p: number[]
  /** 형광펜 획 */
  hl?: 1
}

export interface MarginNote extends Synced {
  paperId: string
  page: number
  /** 페이지 높이에 대한 비율(0~1) */
  y: number
  text: string
  highlightId?: string
  /** 어느 쪽 여백인지 (없으면 오른쪽) */
  side?: 'left' | 'right' | 'page'
  /** 손글씨 획이면 들어 있다 (획 하나 = 기록 하나) */
  ink?: InkStroke
  /** AI가 정리한 메모 (직접 쓴 메모와 구분해서 보여 준다) */
  ai?: 1
}

export interface Word extends Synced {
  /** 원형, 소문자 (예: mitigate) */
  lemma: string
  /** 사전에서 가져온 뜻 */
  meanings: string[]
  /** 내가 고쳐 쓴 뜻 */
  myMeaning: string
  createdAt: number
}

export interface WordOccurrence extends Synced {
  wordId: string
  paperId: string
  page: number
  /** 실제로 나온 형태 (예: mitigated) */
  surface: string
  sentence: string
  createdAt: number
}

export type AppDb = Dexie & {
  papers: EntityTable<Paper, 'id'>
  files: EntityTable<PaperFile, 'paperId'>
  highlights: EntityTable<Highlight, 'id'>
  notes: EntityTable<MarginNote, 'id'>
  words: EntityTable<Word, 'id'>
  occurrences: EntityTable<WordOccurrence, 'id'>
}

/** 테스트에서는 이름과 IndexedDB 구현을 바꿔 여러 "기기"를 흉내 낸다. */
export function createDb(name: string, options?: ConstructorParameters<typeof Dexie>[1]): AppDb {
  const d = new Dexie(name, options) as AppDb
  d.version(1).stores({
    papers: 'id, updatedAt, deleted',
    files: 'paperId',
    highlights: 'id, paperId, [paperId+page], updatedAt',
    notes: 'id, paperId, [paperId+page], highlightId, updatedAt',
    words: 'id, &lemma, updatedAt',
    occurrences: 'id, wordId, paperId, updatedAt',
  })
  return d
}

export const db = createDb('paper-reader')

/** 같은 단어는 어느 기기에서 저장해도 같은 id가 되게 한다 (동기화 때 하나로 합쳐짐). */
export const wordId = (lemma: string) => `w:${lemma}`

export const newId = () => crypto.randomUUID()
export const now = () => Date.now()

export const HIGHLIGHT_COLORS: { color: HighlightColor; label: string; css: string }[] = [
  { color: 'yellow', label: '핵심 주장', css: 'rgb(255 214 10 / 0.45)' },
  { color: 'green', label: '방법', css: 'rgb(52 199 89 / 0.35)' },
  { color: 'blue', label: '결과', css: 'rgb(10 132 255 / 0.30)' },
  { color: 'red', label: '의문', css: 'rgb(255 59 48 / 0.30)' },
]

export const colorCss = (c: HighlightColor) =>
  HIGHLIGHT_COLORS.find((h) => h.color === c)?.css ?? HIGHLIGHT_COLORS[0].css
