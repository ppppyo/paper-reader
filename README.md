# 논문 읽기

AI에 기대지 않고 스스로 논문을 읽도록 돕는 웹 앱(PWA)입니다. 아이패드에서 읽고, Windows PC에서 같은 앱으로 정리합니다.

## 지금 되는 것 (1단계)

- **PDF 서재**: PDF를 추가하면 이 기기 안(IndexedDB)에 저장됩니다. 마지막으로 읽던 쪽을 기억합니다.
- **하이라이트 4색**: 글자를 선택하면 아래에 도구 막대가 뜹니다. 노랑=핵심 주장, 초록=방법, 파랑=결과, 빨강=의문.
  이미 칠한 곳을 누르면 색 바꾸기, 메모 달기, 지우기를 할 수 있습니다.
- **여백 메모 (양쪽)**: 페이지 왼쪽·오른쪽 여백의 빈 곳을 누르면 그 높이에 메모가 생깁니다. 선택 후 "메모"를 누르면 하이라이트와 선으로 이어진 메모가 가까운 쪽 여백에 생깁니다.
  "여백" 버튼으로 여백을 접고 펼 수 있습니다.
- **펜 메모**: Apple Pencil로 여백에 바로 손글씨를 씁니다 (손가락은 그대로 스크롤·메모 만들기). 위쪽 막대에서 색(검정·파랑·빨강)과 지우개를 고릅니다.
  PC에서는 "손으로 쓰기"를 켜면 마우스로도 그릴 수 있습니다.
- **따라 읽기**: 켜면 지금 읽는 문장(또는 문단)에 밑줄 띠가 생기고, 오른쪽 아래 ↓ ↑ 버튼, 본문 탭, PC 키보드(↓ ↑ 스페이스 j k)로 넘깁니다.
  논문마다 읽던 위치를 기억하고 다른 기기와 동기화합니다.
- **단어장(영한)**: 단어 하나를 선택하고 "단어"를 누르면 한국어 위키낱말사전(ko.wiktionary.org)의 뜻이 뜹니다.
  저장하면 원형, 사전 뜻, 내 뜻, 그 단어가 나온 문장·논문·쪽이 단어장에 쌓입니다. 단어장은 CSV로 내보낼 수 있습니다.
- 뜻은 사전에서만 가져옵니다. AI 요약·번역 기능은 일부러 넣지 않았습니다.

## 아직 안 되는 것

- (2단계 동기화는 아래 참고)
- 아는 단어 밑줄 표시, 단어 복습 (4단계)
- 스캔본 PDF(글자 레이어가 없는 PDF)는 선택·하이라이트가 안 됩니다.

## 실행

```bash
npm install
npm run dev      # 개발 서버
npm run build    # dist/에 배포용 파일 생성
```

`dist/`를 HTTPS 정적 호스팅(GitHub Pages, Cloudflare Pages, Netlify 등)에 올린 뒤,
아이패드 Safari에서 열고 공유 → "홈 화면에 추가"를 누르면 앱처럼 쓸 수 있습니다.

## 구조

| 파일 | 역할 |
| --- | --- |
| `src/db.ts` | IndexedDB 표 정의 (papers, files, highlights, notes, words, occurrences). 모든 기록에 `updatedAt`·`deleted`가 있어 2단계 동기화에 그대로 씁니다. |
| `src/Reader.tsx` | 읽기 화면, 선택 도구 막대, 하이라이트 메뉴 |
| `src/PageRow.tsx` | 한 쪽 그리기 (PDF.js 캔버스 + 텍스트 레이어 + 하이라이트) 와 여백 메모 |
| `src/selection.ts` | 선택 영역을 페이지 비율 좌표로 바꾸기, 예문 문장 뽑기 |
| `src/dictionary.ts` | 영한 사전 조회와 원형 추정 |
| `src/LookupSheet.tsx` | 단어 사전 창 |
| `src/Vocab.tsx` | 단어장 화면 |

## 2단계: 기기 간 동기화 (Supabase)

1. [supabase.com](https://supabase.com)에서 무료 프로젝트를 만든다.
2. 대시보드 **SQL Editor**에 [`supabase/schema.sql`](supabase/schema.sql)을 통째로 붙여 넣고 **Run**. (기록 표, 나중 수정이 이기는 규칙, 본인 기록만 보이는 보안 규칙, PDF 저장소가 만들어진다.)
3. (선택) **Authentication → Sign In / Providers → Email**에서 "Confirm email"을 끄면 가입 확인 메일 없이 바로 쓸 수 있다.
4. 앱의 **동기화** 화면에서 Project URL과 anon public key를 넣고, 이메일·비밀번호로 가입/로그인한다. 아이패드와 PC에서 같은 계정으로 로그인하면 된다.
   - Cloudflare Pages 환경 변수에 `VITE_SUPABASE_URL`, `VITE_SUPABASE_ANON_KEY`를 넣으면 기기마다 서버 설정을 넣을 필요가 없다.

동작 방식: 모든 기록은 먼저 기기에 저장되고, 앱을 열 때·돌아올 때·고친 지 3초 뒤·30초마다 서버와 맞춘다.
같은 항목을 두 기기에서 고치면 나중에 고친 쪽이 남는다. PDF는 올린 기기에서 서버로 올라가고, 다른 기기에서는 처음 열 때 내려받는다.

`npm test`는 아이패드·PC 두 기기를 흉내 내 동기화 규칙(충돌, 삭제, 같은 단어 합치기)을 확인한다.

## AI 정리 (선택, 기본 꺼짐)

Introduction처럼 이전 연구 소개가 많은 부분을 빠르게 훑을 때 쓰는 기능이다. 문단을 길게 선택하고 **AI 정리**를 누르면,
선택한 부분만 Claude에게 보내고 오른쪽 여백에 보라색 **AI** 메모로 핵심을 정리해 준다. 다른 부분은 보내지 않는다.

API 키는 브라우저에 두지 않고 Supabase 서버(Edge Function)에만 둔다.

1. [console.anthropic.com](https://console.anthropic.com) → **API Keys**에서 키를 만든다. (사용량만큼 과금, 정리 한 번에 약 50원)
2. Supabase 대시보드 **Edge Functions → Secrets**에 이름 `ANTHROPIC_API_KEY`로 키를 저장한다. 키는 채팅·코드·앱 화면 어디에도 붙여 넣지 않는다.
3. **Edge Functions → Deploy a new function → Via Editor**에서 이름을 `ai-summarize`로 하고
   [`supabase/functions/ai-summarize/index.ts`](supabase/functions/ai-summarize/index.ts) 내용을 붙여 넣은 뒤 **Deploy function**. (JWT 확인은 켜 둔다: 로그인한 사용자만 부를 수 있다.)
4. 앱의 **동기화** 화면에서 "AI 정리" 체크를 켠다. (기기마다 따로 켠다.)

모델은 `claude-opus-5-5`이고, 요청이 안전 필터에 걸리면 서버가 다른 모델로 자동 재시도하는 기능(server-side fallback)을 켜 두었다.
