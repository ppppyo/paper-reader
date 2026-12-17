import { FunctionsHttpError } from '@supabase/supabase-js'
import { getClient } from './sync/supabase'

const AI_KEY = 'pr:aiOn'

/** AI 정리 버튼은 기본으로 숨겨 둔다. 동기화 화면에서 직접 켜야 보인다. */
export const aiEnabled = () => localStorage.getItem(AI_KEY) === '1'
export const setAiEnabled = (on: boolean) => localStorage.setItem(AI_KEY, on ? '1' : '0')

/** 선택한 글을 서버 함수(ai-summarize)로 보내 여백용 메모를 받는다. */
export async function summarizeForMargin(text: string, title: string): Promise<string> {
  const sb = getClient()
  if (!sb) throw new Error('AI 정리는 동기화 서버에 로그인해야 쓸 수 있어요.')
  const { data: session } = await sb.auth.getSession()
  if (!session.session) throw new Error('AI 정리는 로그인한 뒤에 쓸 수 있어요.')
  const { data, error } = await sb.functions.invoke<{ notes: string }>('ai-summarize', { body: { text, title } })
  if (error) {
    if (error instanceof FunctionsHttpError) {
      const body = await error.context.json().catch(() => null)
      throw new Error(body?.error ?? `AI 정리 실패 (${error.context.status})`)
    }
    throw new Error('AI 서버에 연결할 수 없어요. 서버 함수가 배포됐는지 확인해 주세요.')
  }
  if (!data?.notes) throw new Error('빈 응답을 받았어요.')
  return data.notes
}
