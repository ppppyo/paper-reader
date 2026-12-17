/**
 * 기기 안에서 도는 무료 영→한 번역.
 * Chrome·Edge(PC) 138 이상에 들어 있는 Translator API를 쓴다. 글이 밖으로 나가지 않고 돈도 들지 않는다.
 * 아이패드 Safari에는 이 기능이 없어서 null을 돌려준다.
 */
interface BuiltinTranslator {
  translate(text: string): Promise<string>
}
interface TranslatorStatic {
  availability(o: { sourceLanguage: string; targetLanguage: string }): Promise<string>
  create(o: { sourceLanguage: string; targetLanguage: string }): Promise<BuiltinTranslator>
}

const api = (): TranslatorStatic | null =>
  (globalThis as unknown as { Translator?: TranslatorStatic }).Translator ?? null

export const canTranslate = () => api() !== null

let pending: Promise<BuiltinTranslator | null> | null = null

/** 버튼을 누른 순간에 불러야 한다(처음 한 번 번역 모델을 내려받을 때 사용자 동작이 필요). */
export function getEnKo(): Promise<BuiltinTranslator | null> {
  const T = api()
  if (!T) return Promise.resolve(null)
  if (!pending) {
    const opts = { sourceLanguage: 'en', targetLanguage: 'ko' }
    pending = T.availability(opts)
      .then((a) => (a === 'unavailable' ? null : T.create(opts)))
      .catch(() => null)
      .then((t) => {
        if (!t) pending = null
        return t
      })
  }
  return pending
}
