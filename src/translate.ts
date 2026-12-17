/**
 * 기기 안에서 도는 무료 영→한 번역.
 * Chrome·Edge(PC) 138 이상에 들어 있는 Translator API를 쓴다. 글이 밖으로 나가지 않고 돈도 들지 않는다.
 * 아이패드 Safari에는 이 기능이 없다.
 */
interface BuiltinTranslator {
  translate(text: string): Promise<string>
}
interface CreateMonitor {
  addEventListener(type: 'downloadprogress', cb: (e: Event & { loaded: number }) => void): void
}
interface TranslatorStatic {
  availability(o: { sourceLanguage: string; targetLanguage: string }): Promise<string>
  create(o: { sourceLanguage: string; targetLanguage: string; monitor?: (m: CreateMonitor) => void }): Promise<BuiltinTranslator>
}

const api = (): TranslatorStatic | null =>
  (globalThis as unknown as { Translator?: TranslatorStatic }).Translator ?? null

export const canTranslate = () => api() !== null

export const NO_TRANSLATOR_MSG =
  '이 브라우저에는 기기 안 번역 기능이 없어서 문장은 영어 원문으로 둬요. (PC의 Chrome·Edge 최신 버전에서만 번역돼요)'

export type EnKoResult = { ok: true; t: BuiltinTranslator } | { ok: false; reason: string }

let ready: BuiltinTranslator | null = null
let pending: Promise<EnKoResult> | null = null
const listeners = new Set<(s: string) => void>()

/**
 * 버튼을 누른 순간에 불러야 한다(처음 한 번 번역 모델을 내려받을 때 사용자 동작이 필요).
 * onStatus로 "번역 모델 받는 중 37%" 같은 진행 상황을 알려 준다.
 */
export function getEnKo(onStatus?: (s: string) => void): Promise<EnKoResult> {
  if (ready) return Promise.resolve({ ok: true, t: ready })
  const T = api()
  if (!T) return Promise.resolve({ ok: false, reason: NO_TRANSLATOR_MSG })
  if (onStatus) listeners.add(onStatus)
  const emit = (s: string) => listeners.forEach((l) => l(s))
  if (!pending) {
    const opts = { sourceLanguage: 'en', targetLanguage: 'ko' }
    // create는 클릭 직후(사용자 동작 안)에 바로 부른다. availability를 먼저 기다리면 동작이 끊길 수 있다.
    const created = T.create({
      ...opts,
      monitor(m) {
        m.addEventListener('downloadprogress', (e) => emit(`번역 모델 받는 중… ${Math.round((e.loaded ?? 0) * 100)}%`))
      },
    })
    pending = created
      .then((t): EnKoResult => {
        ready = t
        return { ok: true, t }
      })
      .catch(async (e: Error): Promise<EnKoResult> => {
        const a = await T.availability(opts).catch(() => 'unknown')
        const reason =
          a === 'unavailable'
            ? '이 브라우저에서는 영→한 번역을 쓸 수 없어요.'
            : e?.name === 'NotAllowedError'
              ? '번역 모델을 받으려면 버튼을 한 번 더 눌러 주세요.'
              : `번역 준비 실패 (${e?.name ?? ''} ${e?.message ?? ''}).`
        return { ok: false, reason }
      })
      .finally(() => {
        pending = null
        listeners.clear()
      })
  }
  return pending
}
