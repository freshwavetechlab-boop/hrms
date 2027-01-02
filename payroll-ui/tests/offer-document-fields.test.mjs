import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'
import ts from 'typescript'
import { createServer } from 'vite'

function load(file, modules = {}) {
  const source = readFileSync(new URL('../src/utils/' + file, import.meta.url), 'utf8')
  const { outputText } = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } })
  const exports = {}
  new Function('exports', 'require', outputText)(exports, name => modules[name])
  return exports
}

const { isMissingOfferField, offerDateValue, offerFieldError } = load('offerDocumentFieldValues.ts', {
  './employeeImportDate': load('employeeImportDate.ts'),
})

test('PDF value checks distinguish missing draft details, unsupported numbers and Indian date formats', () => {
  const field = { type: 'text', required: true, emptyValues: ['NA'] }
  assert.equal(isMissingOfferField(field, ' na '), true)
  assert.equal(offerFieldError(field, '  '), 'Required for PDF')
  assert.equal(offerFieldError({ ...field, required: false }, 'NA'), '')
  assert.equal(offerFieldError(field, 'A'.repeat(4001)), 'Use up to 4,000 characters.')
  assert.equal(offerDateValue('Till 31st December 2027'), '2027-12-31')
  assert.equal(offerDateValue('1.5.2027'), '2027-05-01')
  assert.equal(offerDateValue('45292'), '2024-01-01')
  assert.equal(offerFieldError({ type: 'date' }, '2027-02-29'), 'Enter a valid date.')
  assert.equal(offerFieldError({ type: 'date' }, '29/02/2028'), '')
  for (const value of ['30%', '0.3', '0']) assert.equal(offerFieldError({ type: 'percent' }, value), '')
  for (const value of ['₹1,23,000/-', 'INR 25,000.00', '0']) assert.equal(offerFieldError({ type: 'money' }, value), '')
  for (const value of ['0xFF', 'INR', '1000000000000', 'twenty']) assert.ok(offerFieldError({ type: 'number' }, value))
})

const fixture = `
<div id="app"></div>
<script type="module">
import React from 'react'
import { createRoot } from 'react-dom/client'
import { WorkspaceTheme } from '/src/theme/WorkspaceTheme.tsx'
import { RecruitmentQOffer } from '/src/components/recruitment-q/RecruitmentQOffer.tsx'
import OfferLetterPreview from '/src/components/OfferLetterPreview.tsx'
import 'antd/dist/reset.css'
import '/src/index.css'
const root = createRoot(document.getElementById('app'))
const props = {
  row: { id: 7, candidateId: 11, clientId: 42, positionId: 9, candidateName: 'QA Candidate', positionTitle: 'Researcher' },
  offer: { id: 53, applicationId: 7, clientId: 42, offerNumber: 'D-53', offerTemplateId: 4, status: 'Draft', currency: 'INR',
    proposedJoiningDate: '2030-01-01', offeredCtc: 450000, offerLetterAttachmentPublicId: 'old-pdf' },
  templateMapping: { clientId: 42, templateId: 4, templateName: 'Research contract', layout: true },
  canIssue: true, onChanged: () => {}, onPendingChange: () => {},
  onReview: () => { window.action = 'review' }, onClose: () => { window.action = 'closed' },
}
window.edit = (windows, mapped = true, create = false, expired = false) => {
  window.action = ''
  root.render(React.createElement(WorkspaceTheme, { windows }, React.createElement(RecruitmentQOffer, {
    ...props, key: String(windows) + mapped + create + expired, templateMapping: mapped ? props.templateMapping : undefined,
    offer: create ? undefined : { ...props.offer, expiryDate: expired ? '2001-01-01' : null }
  })))
}
root.render(React.createElement(OfferLetterPreview, {
  templatePreviewPath: '/api/recruitment/quick/offers/53/preview-pdf?clientId=42&templateId=4',
  onCompleteDetails: () => window.edit(true)
}))
</script>`

test('failed preview opens edit, scopes fields, saves revised inputs and permits incomplete drafts only', {
  skip: !process.env.FREVO_PLAYWRIGHT_MODULE,
}, async t => {
  const { chromium } = await import(pathToFileURL(process.env.FREVO_PLAYWRIGHT_MODULE).href)
  const vite = await createServer({
    root: fileURLToPath(new URL('../', import.meta.url)), envDir: false, cacheDir: 'node_modules/.vite-offer-inputs-test',
    define: { 'import.meta.env.VITE_API_URL': JSON.stringify('/') },
    server: { host: '127.0.0.1', hmr: false, port: 0 }, logLevel: 'error',
    plugins: [{ name: 'offer-fields', configureServer(server) {
      server.middlewares.use(async (req, res, next) => {
        if (req.url !== '/offer.html') return next()
        res.setHeader('Content-Type', 'text/html')
        res.end(await server.transformIndexHtml(req.url, fixture))
      })
    } }],
  })
  t.after(() => vite.close())
  await vite.listen()
  const origin = vite.resolvedUrls.local[0]
  const browser = await chromium.launch({ headless: true, executablePath: process.env.FREVO_CHROMIUM_PATH })
  t.after(() => browser.close())
  const page = await browser.newPage({ viewport: { width: 1366, height: 768 } })
  const errors = [], reads = [], writes = []
  let wrongClient = false, noLayout = false, stale = false, expired = false
  page.on('pageerror', error => errors.push(error.message))
  await page.route('**/*', route => {
    const req = route.request()
    if (!req.url().startsWith(origin)) return route.abort()
    const { pathname, searchParams } = new URL(req.url())
    if (!pathname.startsWith('/api/')) return route.continue()
    if (pathname.endsWith('/preview-pdf'))
      return route.fulfill({ status: 400, json: { error: 'Complete the document details: Project name.' } })
    if (pathname.endsWith('/document-fields')) {
      reads.push(Object.fromEntries(searchParams))
      return route.fulfill({ json: {
        clientId: wrongClient ? 12 : 42, applicationId: 7, offerId: Number(searchParams.get('offerId')),
        proposedJoiningDate: '2030-01-01T00:00:00', offeredCtc: stale ? 460000 : 450000, currency: 'INR',
        offerLetterAttachmentPublicId: 'old-pdf', expiryDate: expired ? '2001-01-01' : null, remarks: '',
        templateId: noLayout ? 0 : 4, templateName: 'Research contract', revision: 'revision-1',
        fields: noLayout ? [] : [
          { key: 'project', label: 'Project name', type: 'text', required: true },
          { key: 'end', label: 'Contract end', type: 'date', required: true },
          { key: 'rate', label: 'HRA rate', type: 'percent', required: true },
          { key: 'budget', label: 'Salary', type: 'money', required: false },
        ], values: { end: '5/6/2030', rate: '30%', calculated: '1200' }, issues: ['Project name'],
      } })
    }
    if (req.method() === 'POST' && pathname.endsWith('/quick/offers')) {
      const body = req.postDataJSON()
      writes.push(body)
      return route.fulfill({ json: { ...body, documentIssues: body.documentValues && !body.documentValues.project ? ['Project name'] : [] } })
    }
    return route.fulfill({ json: [] })
  })
  await page.goto(origin + 'offer.html')
  const button = name => page.getByRole('button', { name, exact: true })
  const input = name => page.getByLabel(name, { exact: true })
  const checkSize = async () => {
    for (const width of [1366, 375]) {
      await page.setViewportSize({ width, height: 730 })
      const overflow = await page.locator('.q-offer-document').evaluate(el => {
        if (el.scrollWidth <= el.clientWidth + 1) return []
        return [el, ...el.querySelectorAll('*')].filter(child => child.scrollWidth > child.clientWidth + 1)
          .map(child => [child.nodeName, String(child.className), child.scrollWidth, child.clientWidth]).slice(0, 10)
      })
      assert.deepEqual(overflow, [], 'Offer fields overflow at ' + width + 'px ' + JSON.stringify(overflow))
    }
  }
  await page.getByRole('button', { name: /View offer/ }).click()
  page.setDefaultTimeout(7000)
  await button('Complete details').click()
  await input('Project name').waitFor()
  assert.deepEqual(reads[0], { clientId: '42', applicationId: '7', offerId: '53', templateId: '4' })
  assert.equal(await input('Contract end').inputValue(), '2030-06-05')
  assert.equal(await input('HRA rate').inputValue(), '30%')
  await checkSize()
  assert.equal(await button('Save & review').isDisabled(), true)
  await button('Go to missing field').click()
  assert.equal(await input('Project name').evaluate(el => document.activeElement === el), true)
  await input('Project name').fill('Weekly study')
  await input('Salary').fill('not a number')
  assert.equal(await button('Save draft').isDisabled(), true)
  await input('Salary').fill('12,500')
  await button('Save & review').click()
  await page.waitForFunction(() => window.action === 'review')
  assert.equal(writes[0].documentRevision, 'revision-1')
  assert.equal(writes[0].offerLetterAttachmentPublicId, null)
  assert.equal(writes[0].expectedOfferTemplateId, 4)
  assert.deepEqual(writes[0].documentValues, { project: 'Weekly study', rate: '30%', end: '2030-06-05', budget: '12,500' })
  await page.setViewportSize({ width: 375, height: 730 })
  wrongClient = true
  await page.evaluate(() => window.edit(false, false))
  await button('Retry').waitFor()
  assert.equal(await button('Save draft').isDisabled(), true)
  assert.equal(await input('Project name').count(), 0)
  wrongClient = false
  stale = true
  await button('Retry').click()
  await page.getByText(/This draft has changed/).waitFor()
  assert.equal(await button('Save draft').isDisabled(), true)
  stale = false
  await button('Retry').click()
  await input('Project name').waitFor()
  assert.equal(reads.at(-1).templateId, undefined)
  await checkSize()
  await button('Save draft').click()
  await page.waitForFunction(() => window.action === 'closed')
  assert.equal(writes[1].documentValues.project, '')
  assert.equal(writes[1].expectedOfferTemplateId, 4)
  noLayout = true
  await page.evaluate(() => window.edit(true, false))
  await button('Save & review').click()
  await page.waitForFunction(() => window.action === 'review')
  assert.equal(writes[2].documentValues, undefined)
  assert.equal(writes[2].offerLetterAttachmentPublicId, 'old-pdf')
  noLayout = false
  await page.evaluate(() => window.edit(true, false, true))
  await input('Project name').waitFor()
  assert.deepEqual(reads.at(-1), { clientId: '42', applicationId: '7', offerId: '0' })
  expired = true
  await page.evaluate(() => window.edit(false, true, false, true))
  await page.getByText(/Clear the past deadline/).waitFor()
  await input('Project name').waitFor()
  assert.equal(await button('Save draft').isDisabled(), true)
  await button('Reset to default deadline').click()
  await button('Save draft').click()
  await page.waitForFunction(() => window.action === 'closed')
  assert.equal(writes.at(-1).expiryDate, null)
  assert.deepEqual(errors, [])
})
