const SKIM_KEY = 'pr:aiOn'

/** 훑어보기 정리 버튼은 기본으로 숨겨 둔다. 동기화 화면에서 직접 켜야 보인다. */
export const aiEnabled = () => localStorage.getItem(SKIM_KEY) === '1'
export const setAiEnabled = (on: boolean) => localStorage.setItem(SKIM_KEY, on ? '1' : '0')
