import { useEffect, useState } from 'react'
import Account from './Account'
import Library from './Library'
import Reader from './Reader'
import { startSync } from './sync'
import Vocab from './Vocab'

export type Route =
  | { name: 'library' }
  | { name: 'vocab' }
  | { name: 'account' }
  | { name: 'paper'; id: string; page?: number }

function parseHash(hash: string): Route {
  const m = /^#\/paper\/([^?]+)(?:\?page=(\d+))?/.exec(hash)
  if (m) return { name: 'paper', id: decodeURIComponent(m[1]), page: m[2] ? Number(m[2]) : undefined }
  if (hash.startsWith('#/vocab')) return { name: 'vocab' }
  if (hash.startsWith('#/account')) return { name: 'account' }
  return { name: 'library' }
}

export function routeHref(r: Route): string {
  if (r.name === 'paper') return `#/paper/${encodeURIComponent(r.id)}${r.page ? `?page=${r.page}` : ''}`
  if (r.name === 'vocab') return '#/vocab'
  if (r.name === 'account') return '#/account'
  return '#/'
}

export default function App() {
  const [route, setRoute] = useState<Route>(() => parseHash(location.hash))
  useEffect(() => startSync(), [])
  useEffect(() => {
    const onHash = () => setRoute(parseHash(location.hash))
    window.addEventListener('hashchange', onHash)
    return () => window.removeEventListener('hashchange', onHash)
  }, [])

  if (route.name === 'paper') return <Reader key={route.id} paperId={route.id} startPage={route.page} />
  if (route.name === 'vocab') return <Vocab />
  if (route.name === 'account') return <Account />
  return <Library />
}
