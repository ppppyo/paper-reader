import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'
import { VitePWA } from 'vite-plugin-pwa'
import { readFileSync } from 'node:fs'
import { execSync } from 'node:child_process'

function commit() {
  if (process.env.CF_PAGES_COMMIT_SHA) return process.env.CF_PAGES_COMMIT_SHA.slice(0, 7)
  try {
    return execSync('git rev-parse --short HEAD').toString().trim()
  } catch {
    return 'dev'
  }
}
const built = new Date().toLocaleString('ko-KR', { timeZone: 'Asia/Seoul', month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false })
const appVersion = `${commit()} · ${built} 빌드`

const ortVersion = JSON.parse(readFileSync('node_modules/onnxruntime-web/package.json', 'utf8')).version as string

// base를 './'로 두어 어느 주소(GitHub Pages 하위 경로 포함)에 올려도 동작하게 한다.
export default defineConfig({
  base: './',
  define: {
    __ORT_VERSION__: JSON.stringify(ortVersion),
    __APP_VERSION__: JSON.stringify(appVersion),
  },
  worker: { format: 'es' },
  plugins: [
    react(),
    {
      // 번역 모델 실행기(wasm, 26MB)는 CDN에서 받는다. Cloudflare Pages는 25MB가 넘는 파일을 올릴 수 없다.
      name: 'drop-ort-wasm',
      generateBundle(_o, bundle) {
        for (const k of Object.keys(bundle)) if (/ort-wasm.*\.wasm$/.test(k)) delete bundle[k]
      },
    },
    VitePWA({
      registerType: 'autoUpdate',
      includeAssets: ['apple-touch-icon.png'],
      manifest: {
        name: '논문 읽기',
        short_name: '논문 읽기',
        description: 'AI 없이 스스로 논문을 읽도록 돕는 리더: 여백 메모, 하이라이트, 자동 단어장',
        lang: 'ko',
        display: 'standalone',
        start_url: './',
        scope: './',
        background_color: '#f4f3ef',
        theme_color: '#f4f3ef',
        icons: [
          { src: 'icon-192.png', sizes: '192x192', type: 'image/png' },
          { src: 'icon-512.png', sizes: '512x512', type: 'image/png' },
          { src: 'icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
        ],
      },
      workbox: {
        globPatterns: ['**/*.{js,mjs,css,html,png,svg}'],
        maximumFileSizeToCacheInBytes: 6 * 1024 * 1024,
      },
    }),
  ],
})
