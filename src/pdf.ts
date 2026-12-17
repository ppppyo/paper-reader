import * as pdfjs from 'pdfjs-dist'
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url'

pdfjs.GlobalWorkerOptions.workerSrc = workerUrl

export { pdfjs }
export type { PDFDocumentProxy, PDFPageProxy } from 'pdfjs-dist'

/** PDF를 연다. 다 쓰면 돌려받은 task.destroy()로 정리한다. */
export async function openPdf(blob: Blob) {
  const data = new Uint8Array(await blob.arrayBuffer())
  const task = pdfjs.getDocument({ data })
  return { task, doc: await task.promise }
}

/** 새 PDF를 추가할 때 제목과 페이지 수를 읽는다. 제목 메타데이터가 없으면 파일 이름을 쓴다. */
export async function readPdfInfo(file: File) {
  const { task, doc } = await openPdf(file)
  let title = ''
  try {
    const meta = await doc.getMetadata()
    const info = meta.info as { Title?: string }
    title = (info?.Title ?? '').trim()
  } catch {
    // 메타데이터가 없어도 괜찮다
  }
  const pageCount = doc.numPages
  await task.destroy()
  if (!title || /^untitled|^microsoft word/i.test(title)) title = file.name.replace(/\.pdf$/i, '')
  return { title, pageCount }
}
