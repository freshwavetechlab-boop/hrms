import assert from 'node:assert/strict'
import { test } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { createServer } from 'vite'

const fixture = `
<div id="offers" class="recruitment-q"></div>
<script type="module">
import React from 'react'
import { createRoot } from 'react-dom/client'
import ToastProvider from '/src/components/ToastProvider.tsx'
import { RecruitmentQOffersPage } from '/src/components/recruitment-q/RecruitmentQOffer.tsx'
import { notifyRecruitmentChanged, useRecruitmentRefresh } from '/src/hooks/useRecruitmentRefresh.ts'
import 'antd/dist/reset.css'
window.sessionUser = { id: 7, isActive: true, roles: [], permissions: ['recruitment.manage'] }
const changed = () => notifyRecruitmentChanged({ clientId: 42 })
function Offers() {
  const [revision, refresh] = React.useState(0)
  const [busy, setBusy] = React.useState(false)
  useRecruitmentRefresh(42, () => refresh(n => n + 1), !busy)
  const pending = React.useCallback(state => setBusy(state.busy), [])
  return React.createElement(RecruitmentQOffersPage, { clientId: 42, refreshKey: revision, onChanged: changed, onPendingChange: pending })
}
const root = createRoot(document.getElementById('offers'))
window.renderOffers = () => root.render(React.createElement(ToastProvider, null, React.createElement(Offers)))
window.renderOffers()
</script>`

test('Q Offers confirms authorized permanent deletion separately from withdrawal and refreshes the correct source', {
  skip: !process.env.FREVO_PLAYWRIGHT_MODULE,
}, async t => {
  const { chromium } = await import(pathToFileURL(process.env.FREVO_PLAYWRIGHT_MODULE).href)
  const server = await createServer({
    root: fileURLToPath(new URL('../', import.meta.url)),
    cacheDir: 'node_modules/.vite-q-offer-delete-test', envDir: false,
    define: { 'import.meta.env.VITE_API_URL': JSON.stringify('/') },
    server: { host: '127.0.0.1', hmr: false, port: 0 }, logLevel: 'error',
    plugins: [{
      name: 'q-offer-delete', enforce: 'pre',
      load(id) {
        if (id.endsWith('/components/AuthGate.tsx')) return 'export const useAuthSession = () => ({ user: window.sessionUser })'
      },
      configureServer(vite) {
        vite.middlewares.use(async (req, res, next) => {
          if (req.url !== '/offers.html') return next()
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
  const errors = [], writes = []
  const offers = [{ id: 8, clientId: 42, offerNumber: 'P-8', candidateName: 'Pipeline Candidate', status: 'Draft', currency: 'INR', offeredCtc: 500000 }]
  const roster = [{ id: 8, clientId: 42, offerNumber: 'R-8', candidateName: 'Roster Candidate', values: {}, documentIssues: [] }]
  let reads = 0
  page.on('pageerror', err => errors.push(err.message))
  await page.route('**/*', route => {
    const request = route.request()
    if (!request.url().startsWith(origin)) return route.abort()
    const { pathname, search } = new URL(request.url())
    if (!pathname.startsWith('/api/')) return route.continue()
    if (request.method() !== 'GET') {
      writes.push([request.method(), pathname + search])
      if (writes.length === 1) return route.fulfill({ status: 409, json: { message: 'Offer is in use.' } })
      if (pathname === '/api/recruitment/offers/8') offers.length = 0
      if (pathname === '/api/recruitment/document-roster/rows/8') roster.length = 0
      return route.fulfill({ status: 204 })
    }
    if (pathname === '/api/recruitment/offers') { reads++; return route.fulfill({ json: offers }) }
    if (pathname === '/api/recruitment/document-roster/rows') return route.fulfill({ json: roster })
    if (pathname.endsWith('/pipelines')) return route.fulfill({ json: [{ clientId: 42, isActive: false }] })
    return route.fulfill({ json: [] })
  })
  await page.goto(origin + 'offers.html')
  const button = name => page.getByRole('button', { name, exact: true })
  const pipeline = button('Hard delete P-8'), employee = button('Hard delete R-8')
  await page.getByRole('heading', { name: 'Roster Candidate' }).waitFor()
  assert.equal(await page.getByRole('button', { name: /Hard delete/ }).count(), 0)
  await page.evaluate(() => { window.sessionUser.roles = ['super_admin']; window.renderOffers() })
  await pipeline.waitFor()
  await employee.waitFor()
  await page.getByRole('button', { name: /offer actions for Pipeline Candidate/ }).click()
  await page.getByRole('menuitem', { name: /Withdraw/ }).waitFor()
  await page.getByRole('heading', { name: 'Offers', exact: true }).click()
  await pipeline.click()
  await page.getByText(/Joined applications are protected/).waitFor()
  await button('Cancel').click()
  assert.deepEqual(writes, [])
  await pipeline.click()
  await button('Hard delete').click()
  await button('Hard delete').waitFor({ state: 'hidden' })
  assert.equal(await pipeline.isVisible(), true)
  assert.equal(reads, 1)
  await pipeline.click()
  await Promise.all([page.waitForResponse(/offers\?clientId=42/), button('Hard delete').click()])
  await pipeline.waitFor({ state: 'detached' })
  await page.setViewportSize({ width: 375, height: 812 })
  await employee.click()
  await page.getByText(/employee-list entry and released PDFs/).waitFor()
  await Promise.all([page.waitForResponse(/offers\?clientId=42/), button('Hard delete').click()])
  await employee.waitFor({ state: 'detached' })
  assert.equal(reads, 3)
  assert.deepEqual(writes, [
    ['DELETE', '/api/recruitment/offers/8'], ['DELETE', '/api/recruitment/offers/8'],
    ['DELETE', '/api/recruitment/document-roster/rows/8?clientId=42'],
  ])
  assert.deepEqual(errors, [])
})
