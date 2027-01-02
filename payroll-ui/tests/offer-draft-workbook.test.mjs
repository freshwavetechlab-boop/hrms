import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { test } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { createServer } from 'vite'

const fixture = `
<div id="root" class="recruitment-q"></div>
<script type="module">
import React from 'react'
import { createRoot } from 'react-dom/client'
import ToastProvider from '/src/components/ToastProvider.tsx'
import Workbook from '/src/components/recruitment-q/RecruitmentQOfferWorkbook.tsx'
import { parseImportSourceSheets } from '/src/utils/importPreview.ts'
import { buildXlsxBlob } from '/src/utils/xlsx.ts'
import 'antd/dist/reset.css'
const props = { clientId: 42, onChanged() { window.refreshed = true }, onBusy() {} }
createRoot(document.getElementById('root')).render(React.createElement(ToastProvider, null, React.createElement(Workbook, props)))
window.edit = async (data, action) => {
  const sheets = await parseImportSourceSheets(new File([new Uint8Array(data)], 'drafts.xlsx'))
  const book = sheets.map(sheet => ({ name: sheet.name, rows: sheet.rows.map(row => row.values) }))
  const rows = book.find(sheet => sheet.name === 'Offer drafts').rows
  const [headers, row] = rows
  const index = name => headers.findIndex(h => h.includes(name))
  if (action === 'read') return rows
  row[index('Project name')] = 'Community research'
  row[index('Contract end')] = '30-04-2030'
  row[index('HRA rate')] = '20%'
  if (action === 'stale') row[index('Reference revision')] = 'old'
  if (action === 'duplicate') rows.push([...row])
  if (action === 'identity') row[index('Candidate')] = 'Changed'
  if (action === 'invalid') row[index('Joining date')] = '2029-02-29'
  if (action === 'deleted') row[index('Reference offerId')] = '99'
  return Array.from(new Uint8Array(await buildXlsxBlob(book).arrayBuffer()))
}
</script>`

test('Offer Excel keeps draft identity and custom fields, rejects unsafe edits and posts only changed offers', {
  skip: !process.env.FREVO_PLAYWRIGHT_MODULE,
}, async t => {
  const { chromium } = await import(pathToFileURL(process.env.FREVO_PLAYWRIGHT_MODULE).href)
  const server = await createServer({
    root: fileURLToPath(new URL('../', import.meta.url)), envDir: false, cacheDir: 'node_modules/.vite-draft-workbook-test',
    define: { 'import.meta.env.VITE_API_URL': JSON.stringify('/') }, logLevel: 'error',
    server: { host: '127.0.0.1', hmr: false, port: 0 },
    plugins: [{
      name: 'offer-workbook',
      configureServer(vite) {
        vite.middlewares.use(async (req, res, next) => {
          if (req.url !== '/drafts.html') return next()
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
  const page = await browser.newPage({ viewport: { width: 1366, height: 768 } })
  const writes = [], errors = []
  page.on('pageerror', error => errors.push(error.message))
  const draft = {
    clientId: 42, applicationId: 15, offerId: 7, templateId: 8, offerNumber: 'OFF-7', candidateName: 'Manual entry',
    positionTitle: 'Researcher', templateName: 'Research', offeredCtc: 540000, currency: 'INR', proposedJoiningDate: '2029-01-01T00:00:00',
    expiryDate: null, remarks: '', revision: 'current', offerLetterAttachmentPublicId: null, issues: [],
    fields: [{ key: 'project', label: 'Project name', type: 'text', required: true },
      { key: 'contract', label: 'Contract end', type: 'date', required: true }, { key: 'hra', label: 'HRA rate', type: 'percent', required: true }],
    values: { project: 'Original project', contract: '', hra: '10%' },
  }
  const drafts = [draft, { ...draft, applicationId: 16, offerNumber: 'OFF-9', offerId: 9, templateId: 18,
    templateName: 'Template unavailable', unavailableReason: 'Select an active template.', fields: [], values: {} }]
  await page.route('**/*', route => {
    const req = route.request()
    if (!req.url().startsWith(origin)) return route.abort()
    const url = new URL(req.url())
    if (!url.pathname.startsWith('/api/')) return route.continue()
    if (req.method() === 'GET' && url.pathname.endsWith('/document-workbook') && url.search === '?clientId=42')
      return route.fulfill({ json: drafts })
    writes.push({ path: url.pathname, body: req.postDataJSON() })
    return route.fulfill({ json: { id: 7, documentIssues: [] } })
  })
  await page.goto(origin + 'drafts.html')
  await page.getByRole('button', { name: 'Offer Excel' }).click()
  const [download] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Download Excel' }).click()])
  const original = [...await readFile(await download.path())]
  const edit = action => page.evaluate(([data, kind]) => window.edit(data, kind), [original, action])
  const [headers, first, second] = await edit('read')
  assert.equal(first[headers.indexOf('Candidate')], 'Manual entry')
  assert.equal(first[headers.findIndex(h => h.includes('Project name'))], 'Original project')
  assert.equal(second[0], 'OFF-9')
  const upload = async data => page.locator('input[accept=".xlsx"]').setInputFiles({
    name: 'drafts.xlsx', mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', buffer: Buffer.from(data),
  })
  await upload(original)
  await page.getByText(/No changes found/).waitFor()
  for (const [action, check] of [['invalid', 'Use valid dates'], ['identity', 'Keep the offer, candidate'], ['duplicate', 'Repeated offer'],
    ['deleted', 'Draft unavailable'], ['stale', 'Draft or template changed']]) {
    await upload(await edit(action))
    await page.getByText(check, { exact: false }).first().waitFor()
    assert.ok(await page.getByRole('button', { name: /^Update / }).isDisabled())
  }
  assert.equal(writes.length, 0)
  await page.setViewportSize({ width: 390, height: 844 })
  await upload(await edit('valid'))
  await page.getByRole('button', { name: 'Update 1 draft' }).click()
  await page.getByText(/1 of 1 draft/).waitFor()
  assert.equal(writes.length, 1)
  assert.equal(writes[0].path, '/api/recruitment/quick/offers')
  const body = writes[0].body
  assert.equal(body.id, 7)
  assert.equal(body.applicationId, 15)
  assert.equal(body.documentRevision, 'current')
  assert.equal(body.expectedOfferTemplateId, 8)
  assert.deepEqual(body.documentValues, { project: 'Community research', contract: '2030-04-30', hra: '20%' })
  assert.ok(await page.evaluate(() => window.refreshed && document.documentElement.scrollWidth <= innerWidth))
  assert.deepEqual(errors, [])
})
