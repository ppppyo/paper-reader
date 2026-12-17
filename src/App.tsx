import { useEffect, useState } from 'react'
import Library from './Library'
import Reader from './Reader'
import Vocab from './Vocab'

export type Route =
  | { name: 'library' }
  | { name: 'vocab' }
  | { name: 'paper'; id: string; page?: number }

function parseHash(hash: string): Route {
  const m = /^#\/paper\/([^?]+)(?:\?page=(\d+))?/.exec(hash)
  if (m) return { name: 'paper', id: decodeURIComponent(m[1]), page: m[2] ? Number(m[2]) : undefined }
  if (hash.startsWith('#/vocab')) return { name: 'vocab' }
  return { name: 'library' }
}

export function routeHref(r: Route): string {
  if (r.name === 'paper') return `#/paper/${encodeURIComponent(r.id)}${r.page ? `?page=${r.page}` : ''}`
  if (r.name === 'vocab') return '#/vocab'
  return '#/'
}

export default function App() {
  const [route, setRoute] = useState<Route>(() => parseHash(location.hash))
  useEffect(() => {
    const onHash = () => setRoute(parseHash(location.hash))
    window.addEventListener('hashchange', onHash)
    return () => window.removeEventListener('hashchange', onHash)
  }, [])

  if (route.name === 'paper') return <Reader key={route.id} paperId={route.id} startPage={route.page} />
  if (route.name === 'vocab') return <Vocab />
  return <Library />
}
