import assert from 'node:assert/strict'
import { test } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { createServer } from 'vite'

test('ATS and interview review share a drawer and preserve unsaved edits, comparison and application scope', {
  skip: !process.env.FREVO_PLAYWRIGHT_MODULE,
}, async t => {
  const { chromium } = await import(pathToFileURL(process.env.FREVO_PLAYWRIGHT_MODULE).href)
  const row = { id: 31, clientId: 7, candidateId: 22, candidateName: 'Test candidate', positionTitle: 'Quality lead',
    currentStage: 'Interview', applicationCode: 'QA1', atsScore: 72, hasPriorInterview: true }
  const round = { clientId: 7, applicationId: 31, candidateId: 22, status: 'Completed', mode: 'Telephonic', scheduledStart: '2027-01-01T12:00' }
  const rounds = [{ ...round, id: 5, roundCode: 'First' }, { ...round, id: 9, roundCode: 'Second' },
    { ...round, id: 11, applicationId: 42, roundCode: 'Other job' }, { ...round, id: 12, clientId: 8, roundCode: 'Other client' }]
  const detail = {
    candidate: { candidateName: row.candidateName, id: 22, clientId: 7 }, applications: [row], interviews: rounds,
    scores: [{ id: 123, applicationId: 31, isCurrent: true, totalScore: 72, shortlistThreshold: 60, components: [], skillMatches: [], evidence: [] }],
    skills: [], experience: [], education: [], certifications: [], resumes: [],
  }
  const server = await createServer({
    root: fileURLToPath(new URL('../', import.meta.url)), logLevel: 'error',
    server: { host: '127.0.0.1', hmr: false, port: 0 },
    plugins: [{ name: 'ats-review-test', configureServer(vite) {
      vite.middlewares.use(async (req, res, next) => {
        if (req.url.split('?')[0] !== '/review.html') return next()
        res.setHeader('Content-Type', 'text/html')
        res.end(await vite.transformIndexHtml('/review.html', `
          <div id="root"></div>
          <script type="module">
            import React from 'react'
            import { createRoot } from 'react-dom/client'
            import { WorkspaceTheme } from '/src/theme/WorkspaceTheme.tsx'
            import Review from '/src/components/recruitment-q/RecruitmentQAtsReview.tsx'
            createRoot(document.getElementById('root')).render(React.createElement(WorkspaceTheme, {windows: location.hash === '#windows'},
              React.createElement(Review, {row: ${JSON.stringify(row)}, mode: 'score', canOverride: true, canReviewRounds: true,
                onClose: () => { window.closedReview = true }})))
          </script>`))
      })
    } }],
  })
  t.after(() => server.close())
  await server.listen()
  const browser = await chromium.launch({ headless: true, executablePath: process.env.FREVO_CHROMIUM_PATH })
  t.after(() => browser.close())
  const origin = server.resolvedUrls.local[0]
  const page = await browser.newPage()
  page.setDefaultTimeout(16000)
  const button = name => page.getByRole('button').filter({ hasText: name })
  const requests = []
  await page.route('**/*', route => {
    const request = route.request()
    const url = new URL(request.url())
    if (url.pathname.startsWith('/api/')) {
      requests.push(request.method() + ' ' + url.pathname + url.search)
      return route.fulfill({ json: url.pathname.endsWith('/candidates/22') ? detail : url.pathname.endsWith('/interviews') ? rounds :
        { applicationId: 31, scoreId: 123, items: [] } })
    }
    return request.url().startsWith(origin) ? route.continue() : route.abort()
  })
  for (const [width, height, hash] of [[1366, 768, 'windows'], [390, 844, 'q']]) {
    await page.setViewportSize({ width, height })
    await page.goto(origin + 'review.html?mode=' + hash + '#' + hash)
    const reason = page.locator('#recruitment-q-ats-override-reason')
    await reason.fill('Pending verification')
    await button('Interview review').click()
    await page.locator('.cir-rounds').waitFor()
    assert.equal(await page.getByRole('dialog').count(), 1)
    assert.equal(await page.locator('.cir-rounds button').count(), 2)
    assert.equal(await button('Save score override').count(), 0)
    assert.ok(await page.locator('.ant-drawer-body').evaluate(body => body.scrollWidth <= body.clientWidth + 1))
    await button('Back to assessment').click()
    assert.equal(await reason.inputValue(), 'Pending verification')
    await button('View comparison').click()
    await button('Interview review').click()
    await page.locator('.cir-rounds').waitFor()
    await button('Back to comparison').click()
    await button('Back to assessment').click()
    assert.equal(await reason.inputValue(), 'Pending verification')
    await page.locator('.ant-drawer-footer').getByRole('button', {name:'Close'}).click()
    await button('Keep editing').click()
    assert.equal(await page.evaluate(() => !!window.closedReview), false)
  }
  assert.ok(requests.some(r => r.includes('clientId=7&applicationId=31')))
  assert.ok(requests.every(r => r.startsWith('GET ')))
})
