import { useState } from 'react'
import { routeHref } from './App'
import { startSync, syncNow, useSyncState } from './sync'
import { configFromBuild, getClient, normalizeUrl, readConfig, saveConfig } from './sync/supabase'
import { aiEnabled, setAiEnabled } from './ai'
import { loadNmt, nmtEnabled, setNmtEnabled } from './nmt'
import { canTranslate } from './translate'

function ago(t: number | null) {
  if (!t) return '아직 안 함'
  const s = Math.round((Date.now() - t) / 1000)
  if (s < 60) return '방금'
  if (s < 3600) return `${Math.round(s / 60)}분 전`
  return new Date(t).toLocaleString('ko-KR')
}

export default function Account() {
  const st = useSyncState()
  const fromBuild = configFromBuild()
  const cfg = readConfig()
  const [url, setUrl] = useState(cfg?.url ?? '')
  const [key, setKey] = useState(cfg?.anonKey ?? '')
  const [emailIn, setEmailIn] = useState('')
  const [pw, setPw] = useState('')
  const [msg, setMsg] = useState('')
  const [busy, setBusy] = useState(false)
  const [aiOn, setAiOn] = useState(aiEnabled)
  const [nmtOn, setNmtOn] = useState(nmtEnabled)
  const [nmtMsg, setNmtMsg] = useState('')
  const [nmtBusy, setNmtBusy] = useState(false)

  async function getModel() {
    setNmtBusy(true)
    setNmtMsg('시작하는 중…')
    let lastAt = Date.now()
    let lastText = ''
    const watch = setInterval(() => {
      const quiet = Math.round((Date.now() - lastAt) / 1000)
      if (quiet >= 30) setNmtMsg(`${lastText} — ${quiet}초째 변화가 없어요. 네트워크를 확인하거나, 앱을 새로 고친 뒤 다시 눌러 주세요.`)
    }, 5000)
    try {
      await loadNmt((p, mb, stage) => {
        lastAt = Date.now()
        lastText = `${Math.round(p)}%${mb ? ` / 전체 약 ${Math.round(mb)}MB` : ''} · ${stage}`
        setNmtMsg(lastText)
      })
      setNmtEnabled(true)
      setNmtOn(true)
      setNmtMsg('받았어요. 이제 이 기기에서도 훑어보기 정리 문장이 한국어로 나와요.')
    } catch (e) {
      const m = `${(e as Error).name ?? ''} ${(e as Error).message ?? ''}`
      setNmtMsg(
        /load failed|failed to fetch|network|HTTP 5/i.test(m)
          ? '받기가 중간에 끊겼어요. 다시 누르면 받은 데까지 이어서 받아요. 다 받을 때까지 이 화면을 켜 두세요. (와이파이 권장)'
          : /quota/i.test(m)
            ? '기기 저장 공간이 부족해요. 약 700MB가 필요해요.'
            : /memory|RangeError|allocation/i.test(m)
              ? '기기 메모리가 부족해서 번역 모델을 열지 못했어요. 다른 앱을 닫고 다시 해 보세요.'
              : `받기 실패: ${m.trim()}`,
      )
    } finally {
      clearInterval(watch)
      setNmtBusy(false)
    }
  }

  function saveServer() {
    const fixed = normalizeUrl(url)
    if (!fixed) {
      setMsg('Project URL을 확인해 주세요. Supabase의 Project Settings → Data API(또는 API)에 있는 https://xxxx.supabase.co 주소예요.')
      return
    }
    if (url.replace(/\s+/g, '').startsWith('eyJ')) {
      setMsg('URL 칸에 키가 들어간 것 같아요. 위 칸에는 https://xxxx.supabase.co 주소를 넣어 주세요.')
      return
    }
    if (key.replace(/\s+/g, '').length < 20) {
      setMsg('anon public key를 확인해 주세요.')
      return
    }
    saveConfig({ url: fixed, anonKey: key })
    setUrl(fixed)
    setMsg(fixed === url.trim() ? '서버 설정을 저장했어요.' : `주소를 ${fixed} 로 고쳐서 저장했어요.`)
    startSync()
  }

  async function auth(kind: 'in' | 'up') {
    const sb = getClient()
    if (!sb) return
    setBusy(true)
    setMsg('')
    try {
      if (kind === 'in') {
        const { error } = await sb.auth.signInWithPassword({ email: emailIn.trim(), password: pw })
        if (error) throw error
      } else {
        const { data, error } = await sb.auth.signUp({ email: emailIn.trim(), password: pw })
        if (error) throw error
        if (!data.session) setMsg('가입 확인 메일을 보냈어요. 메일의 링크를 누른 뒤 여기서 로그인하세요.')
      }
    } catch (e) {
      const m = (e as Error).message
      setMsg(
        /invalid login/i.test(m)
          ? '이메일이나 비밀번호가 맞지 않아요.'
          : /not confirmed/i.test(m)
            ? '가입 확인 메일의 링크를 먼저 눌러 주세요.'
            : /invalid path|failed to fetch|load failed|networkerror/i.test(m)
              ? '서버 주소가 맞지 않는 것 같아요. 아래 서버 설정의 Project URL이 https://xxxx.supabase.co 꼴인지 확인해 주세요.'
              : /invalid api key|no api key/i.test(m)
                ? 'anon public key가 맞지 않아요. 서버 설정에서 키를 다시 넣어 주세요.'
                : m,
      )
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="screen">
      <header className="topbar">
        <a className="btn" href={routeHref({ name: 'library' })}>
          ← 서재
        </a>
        <h1>동기화</h1>
      </header>

      <div className="panel">
        {st.phase === 'off' && (
          <p>아직 서버가 연결되지 않았어요. 지금은 이 기기 안에만 저장돼요.</p>
        )}
        {st.phase === 'signed-out' && <p>로그인하면 아이패드와 PC의 기록이 자동으로 맞춰져요.</p>}
        {(st.phase === 'idle' || st.phase === 'syncing') && (
          <>
            <p>
              <b>{st.email}</b>(으)로 로그인했어요.
            </p>
            <p className="muted">
              마지막 동기화: {st.phase === 'syncing' ? '맞추는 중…' : ago(st.lastAt)}
            </p>
            {st.phase === 'idle' && st.error && <p className="error">{st.error}</p>}
            <div className="row">
              <button className="btn primary" disabled={st.phase === 'syncing'} onClick={syncNow}>
                지금 동기화
              </button>
              <button className="btn" onClick={() => getClient()?.auth.signOut()}>
                로그아웃
              </button>
            </div>
            <p className="muted small">
              앱을 열 때, 다시 돌아올 때, 무언가 고친 지 3초 뒤, 그리고 화면이 켜져 있는 동안 30초마다 자동으로 맞춰요.
            </p>
          </>
        )}
      </div>

      {st.phase === 'signed-out' && (
        <div className="panel">
          <h2>로그인</h2>
          <label className="field">
            <span>이메일</span>
            <input type="email" autoCapitalize="off" value={emailIn} onChange={(e) => setEmailIn(e.target.value)} />
          </label>
          <label className="field">
            <span>비밀번호 (6자 이상)</span>
            <input type="password" value={pw} onChange={(e) => setPw(e.target.value)} />
          </label>
          <div className="row">
            <button className="btn primary" disabled={busy} onClick={() => auth('in')}>
              로그인
            </button>
            <button className="btn" disabled={busy} onClick={() => auth('up')}>
              처음이면 가입
            </button>
          </div>
        </div>
      )}

      <div className="panel">
        <h2>훑어보기 정리 (선택)</h2>
        <p className="muted small">
          켜면 본문을 선택했을 때 "훑어보기 정리" 버튼이 생겨요. 누른 부분에서 선행 연구·한계·이 논문 문장과 모델 이름을 골라
          오른쪽 여백에 보라색 "자동" 메모로 붙여요. AI가 아니라 기기 안에서 규칙으로 문장을 뽑는 방식이라 돈이 들지 않고 인터넷도 필요 없어요.
          위쪽 개요(선행 연구·한계·이 논문)는 한국어로 나와요. 뽑은 문장은 PC의 Chrome·Edge에서는 기기 안 번역으로 한국어가 되고,
          아이패드에서는 영어 원문 그대로 남아요.
        </p>
        <label className="check">
          <input
            type="checkbox"
            checked={aiOn}
            onChange={(e) => {
              setAiEnabled(e.target.checked)
              setAiOn(e.target.checked)
            }}
          />
          이 기기에서 훑어보기 정리 버튼 보이기
        </label>
        {canTranslate() ? (
          <p className="muted small">이 브라우저는 내장 번역이 있어서 문장도 한국어로 나와요.</p>
        ) : (
          <>
            <h3 className="small-h">이 기기용 번역 모델 (선택)</h3>
            <p className="muted small">
              이 브라우저(아이패드 Safari 등)에는 내장 번역이 없어요. 무료 번역 모델을 한 번 받아 두면 문장도 한국어로 바뀌어요.
              처음 한 번 약 640MB를 받으니 와이파이에서, 다 받을 때까지 화면을 켜 둔 채로 받으세요. 끊기면 다시 눌러 이어 받을 수 있어요. 번역은 기기 안에서만 하고, 문단 하나에 몇 초~수십 초 걸릴 수 있어요.
            </p>
            <div className="row">
              <button className="btn primary" disabled={nmtBusy} onClick={getModel}>
                {nmtOn ? '번역 모델 다시 확인' : nmtMsg.includes('이어서') ? '이어서 받기' : '번역 모델 받기'}
              </button>
              {nmtOn && (
                <button
                  className="btn"
                  disabled={nmtBusy}
                  onClick={() => {
                    setNmtEnabled(false)
                    setNmtOn(false)
                    setNmtMsg('번역 모델을 쓰지 않아요.')
                  }}
                >
                  끄기
                </button>
              )}
            </div>
            {nmtMsg && <p className="panel-msg small">{nmtMsg}</p>}
          </>
        )}
      </div>

      {!fromBuild && (
        <details className="panel" open={st.phase === 'off'}>
          <summary>서버 설정 (Supabase)</summary>
          <p className="muted small">
            Supabase 프로젝트의 Settings → API에 있는 값을 넣으세요. 기기마다 한 번씩 넣어야 해요.
          </p>
          <label className="field">
            <span>Project URL</span>
            <input value={url} placeholder="https://xxxx.supabase.co" autoCapitalize="off" onChange={(e) => setUrl(e.target.value)} />
          </label>
          <label className="field">
            <span>anon public key</span>
            <input value={key} autoCapitalize="off" onChange={(e) => setKey(e.target.value)} />
          </label>
          <div className="row">
            <button className="btn primary" onClick={saveServer}>
              저장
            </button>
          </div>
        </details>
      )}

      {msg && <p className="panel-msg">{msg}</p>}
      <p className="muted small center app-version">앱 버전 {__APP_VERSION__}</p>
    </div>
  )
}
