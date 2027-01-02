import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { test } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { createServer } from 'vite'

const fixture = `
<div id="root"></div>
<script type="module">
import React from 'react'
import { createRoot } from 'react-dom/client'
import ToastProvider from '/src/components/ToastProvider.tsx'
import Candidates from '/src/components/recruitment-q/RecruitmentQBulkCandidates.tsx'
import { parseImportSourceSheets } from '/src/utils/importPreview.ts'
import { buildXlsxBlob } from '/src/utils/xlsx.ts'
import 'antd/dist/reset.css'
const props = { clientId: 42, positionId: Number(location.search.slice(1)), onClose() {}, onImported() {}, onBusy() {} }
createRoot(document.getElementById('root')).render(React.createElement(ToastProvider, null, React.createElement(Candidates, props)))
window.editWorkbook = async data => {
  const sheets = await parseImportSourceSheets(new File([new Uint8Array(data)], 'candidates.xlsx'))
  const book = sheets.map(sheet => ({ name: sheet.name, rows: sheet.rows.map(row => row.values) }))
  const rows = book.find(sheet => sheet.name === 'Candidates').rows
  rows[1][rows[0].indexOf('Current Job Title')] = 'Updated title'
  return Array.from(new Uint8Array(await buildXlsxBlob(book).arrayBuffer()))
}
</script>`

test('Bulk candidates downloads all visible applications and updates them by code without creating a job', {
  skip: !process.env.FREVO_PLAYWRIGHT_MODULE,
}, async t => {
  const { chromium } = await import(pathToFileURL(process.env.FREVO_PLAYWRIGHT_MODULE).href)
  const server = await createServer({
    root: fileURLToPath(new URL('../', import.meta.url)),
    cacheDir: 'node_modules/.vite-q-candidate-workbook-test', envDir: false,
    define: { 'import.meta.env.VITE_API_URL': JSON.stringify('/') },
    server: { host: '127.0.0.1', hmr: false, port: 0 }, logLevel: 'error',
    plugins: [{
      name: 'q-candidate-workbook',
      configureServer(vite) {
        vite.middlewares.use(async (req, res, next) => {
          if (!req.url.startsWith('/candidates.html')) return next()
          res.setHeader('Content-Type', 'text/html')
          res.end(await vite.transformIndexHtml(req.url, fixture))
        })
      },
    }],
  })
  t.after(() => server.close())
  await server.listen()
  const origin = server.resolvedUrls.local[0]
  const browser = await chromium.launch({ headless: true, executablePath: process.env.FREVO_CHROMIUM_PATH })
  t.after(() => browser.close())
  const page = await browser.newPage()
  const writes = [], errors = []
  const jobs = [
    { id: 7, code: 'LAB', positionId: 4, title: 'Lab Manager', location: 'Mumbai', stages: ['Offer'] },
    { id: 0, code: 'OPS', positionId: 5, title: 'Operations', location: 'Delhi', stages: ['Checking'] },
  ]
  const records = [
    { applicationCode: 'A-7', job: 'LAB', firstName: 'Example', status: 'Offer', annualCtc: '720000', joining: '09-01-2027' },
    { applicationCode: 'A-8', job: 'OPS', firstName: 'Manual', status: 'Checking' },
  ]
  let empty = false
  page.on('pageerror', err => errors.push(err.message))
  await page.route('**/*', route => {
    const request = route.request()
    if (!request.url().startsWith(origin)) return route.abort()
    const { pathname, search } = new URL(request.url())
    if (!pathname.startsWith('/api/')) return route.continue()
    if (pathname.endsWith('/choices')) return route.fulfill({ json: [{ ...jobs[0], candidateCount: 1 }] })
    const data = request.postDataJSON()
    writes.push({ pathname, search, data })
    if (pathname.endsWith('/template')) return route.fulfill({ json: empty ? { jobs: [jobs[0]], records: [] }
      : data.length ? { jobs: [jobs[0]], records: [records[0]] } : { jobs, records } })
    return route.fulfill({ json: { imported: data.rows.length, offerDrafts: 0, issues: [], positionIds: [4, 5] } })
  })
  for (const selected of [false, true]) {
    writes.length = 0
    await page.goto(origin + 'candidates.html?' + (selected ? 4 : 0))
    await page.getByText('Include existing data', { exact: true }).click()
    const downloadButton = page.getByRole('button', { name: /Download candidate template/ })
    const [download] = await Promise.all([page.waitForEvent('download'), downloadButton.click()])
    const original = await readFile(await download.path())
    const edited = await page.evaluate(data => window.editWorkbook(data), [...original])
    await page.locator('input[accept=".xlsx"]').setInputFiles({
      name: 'edited.xlsx', mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', buffer: Buffer.from(edited),
    })
    await page.getByRole('button', { name: 'Update candidates' }).click()
    await page.getByText(/applications saved · 0 offer drafts ready/).waitFor()
    assert.deepEqual(writes.map(r => r.search), ['?clientId=42&includeExisting=true', '?clientId=42&confirm=false', '?clientId=42&confirm=true'])
    assert.deepEqual(writes[0].data, selected ? [7] : [])
    for (const { data } of writes.slice(1)) {
      assert.equal(data.updateExisting, true)
      assert.equal(data.intake, undefined)
      assert.deepEqual(data.postingIds, selected ? [7] : [])
      assert.deepEqual(data.rows.map(row => row.cells.applicationCode), selected ? ['A-7'] : ['A-7', 'A-8'])
      assert.equal(data.rows[0].cells.title, 'Updated title')
      assert.equal(data.rows[0].cells.annualCtc, '720000')
      assert.equal(data.rows[0].cells.joining, '09-01-2027')
    }
  }
  empty = true
  await page.getByRole('button', { name: /Download candidate template/ }).click()
  await page.getByText(/No saved applications for the selected jobs/).waitFor()
  assert.deepEqual(errors, [])
})
