import assert from 'node:assert/strict'
import { test } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { createServer } from 'vite'

// Include the same legacy fieldset rules as the signed-in app. A DOM-only
// "visible" assertion misses an input hidden by opacity:0.
const fixture = `
  <meta name="viewport" content="width=device-width,initial-scale=1">
  <main class="internal-interview-page iv-meet fm-shell"><section class="ir-room" id="setup"></section></main>
  <script type="module">
    import React from 'react'
    import { createRoot } from 'react-dom/client'
    import 'antd/dist/reset.css'
    import '/src/index.css'
    import '/src/OrganizationSetup.css'
    import '/src/pages/InternalInterviewPage.css'
    import '/src/pages/InterviewWindows.css'
    import '/src/components/FrevMeet.css'
    import { WorkspaceTheme } from '/src/theme/WorkspaceTheme.tsx'
    import Setup from '/src/components/InternalInterviewSetup.tsx'
    const context = { clientId: 3, positionId: 5, interviewId: 9, positionTitle: 'Support analyst', roundCode: 'Round 1' }
    window.saves = 0
    createRoot(document.querySelector('#setup')).render(React.createElement(WorkspaceTheme, { windows: location.hash !== '#standard' },
      React.createElement(Setup, { context, speechEnabled: true, onSaved: () => window.saves++ })))
  </script>`

test('room recording, transcript and question limits remain visible and independent under shell CSS', {
  skip: !process.env.FREVO_PLAYWRIGHT_MODULE,
}, async t => {
  const { chromium } = await import(pathToFileURL(process.env.FREVO_PLAYWRIGHT_MODULE).href)
  const server = await createServer({
    root: fileURLToPath(new URL('../', import.meta.url)), envDir: false,
    // Other browser tests may be serving different dependency graphs at the same time.
    cacheDir: 'node_modules/.vite-interview-setup-test',
    server: { host: '127.0.0.1', hmr: false, port: 0 }, logLevel: 'error',
    plugins: [{ name: 'setup-fixture', configureServer(vite) {
      vite.middlewares.use(async (req, res, next) => {
        if (req.url !== '/setup.html') return next()
        res.setHeader('Content-Type', 'text/html')
        res.end(await vite.transformIndexHtml('/setup.html', fixture))
      })
    } }],
  })
  t.after(() => server.close())
  await server.listen()
  const browser = await chromium.launch({ headless: true, executablePath: process.env.FREVO_CHROMIUM_PATH })
  t.after(() => browser.close())
  const origin = server.resolvedUrls.local[0]
  const questions = [1, 2, 3, 4, 5].map(id => ({ id, clientId: 3, positionId: 5, skill: 'Support',
    question: 'How would you resolve incident ' + id + '?', evaluationCriteria: 'Verify the outcome.',
    followUpInstructions: '', language: 'en', difficulty: 'Intermediate', isActive: true }))
  const configuration = { mode: 'AI', language: 'en', difficulty: 'Intermediate', questionIds: [1, 2, 3, 4, 5],
    maxQuestions: 5, answerSeconds: 120, followUpLimit: 1, transcriptionEnabled: true, recordingEnabled: false }
  const checks = [], saves = []
  let release, delayedCheck
  const page = await browser.newPage()
  page.setDefaultTimeout(10000)
  page.on('pageerror', error => assert.fail(error.message))
  await page.route('**/*', async route => {
    const request = route.request(), url = new URL(request.url())
    const json = (body, status = 200) => route.fulfill({ json: body, status, headers: { 'Access-Control-Allow-Origin': '*' } })
    if (request.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: {
      'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Methods': 'GET,POST', 'Access-Control-Allow-Headers': '*',
    } })
    if (url.pathname.endsWith('/questions')) return json(questions)
    if (url.pathname.endsWith('/studio/plan')) return json({ configuration, questions })
    if (url.pathname.endsWith('/9/capture-check')) {
      const flags = Object.fromEntries(url.searchParams)
      checks.push(flags)
      if (flags.transcript === 'true' && delayedCheck) await delayedCheck
      return flags.transcript === 'true' ? json({ error: 'Room transcript unavailable. Turn it off for recording only.' }, 503)
        : json({ available: true })
    }
    if (url.pathname.endsWith('/9/configuration')) {
      saves.push(request.postDataJSON())
      if (saves.at(-1).roomTranscriptEnabled) return json({ error: 'Room transcript could not be saved.' }, 503)
      return json({})
    }
    return request.url().startsWith(origin) ? route.continue() : route.abort()
  })
  const control = (role, name) => page.getByRole(role, { name, exact: true })
  const record = control('switch', 'Recording'), transcript = control('switch', 'Room transcript')
  const max = control('spinbutton', 'Maximum questions'), seconds = control('spinbutton', 'Seconds per answer')
  const button = name => control('button', name)
  for (const [width, height, hash] of [[1366, 768, 'windows'], [768, 1024, 'standard'], [390, 844, 'windows']]) {
    await page.setViewportSize({ width, height })
    await page.goto(origin + 'setup.html#' + hash)
    if (width !== 1366) await page.reload()
    await max.waitFor({ timeout: 30000 })
    assert.equal(await record.getAttribute('aria-checked'), 'false')
    assert.equal(await transcript.getAttribute('aria-checked'), 'false')
    assert.equal(await max.inputValue(), '5')
    assert.equal(await seconds.inputValue(), '120')
    await page.locator('.ir-list summary').click()
    for (const item of [max, seconds, record, transcript, page.getByRole('checkbox').first()]) {
      assert.equal(await item.evaluate(el => {
        const css = getComputedStyle(el)
        return css.opacity === '1' && css.position !== 'absolute' && el.clientHeight >= 16 && el.clientWidth >= 16
      }), true)
    }
    await page.locator('.ir-list summary').click()
    await button('Decrease Maximum questions by 1').click()
    await button('Increase Seconds per answer by 15').click()
    assert.equal(await max.inputValue(), '4')
    assert.equal(await seconds.inputValue(), '135')
    await seconds.fill('14')
    assert.equal(await seconds.evaluate(el => el.validity.rangeUnderflow), true)
    await seconds.fill('93')
    await record.click()
    await page.getByText('Recording available', { exact: true }).waitFor()
    assert.deepEqual(checks.at(-1), { recording: 'true', transcript: 'false', language: 'en' })
    assert.equal(await page.evaluate(() => document.querySelector('main').scrollWidth <= innerWidth &&
      document.querySelector('.ir-setup').scrollWidth <= document.querySelector('.ir-setup').clientWidth + 1), true)
    if (process.env.FREVO_SETUP_PREVIEW) {
      await page.setViewportSize({ width, height: 2200 })
      await page.locator('.ir-room').screenshot({ path: process.env.FREVO_SETUP_PREVIEW + width + '.png' })
      await page.setViewportSize({ width, height })
    }
    if (width === 1366) {
      // An obsolete failure must not overwrite a more recent recording-only result.
      delayedCheck = new Promise(resolve => { release = resolve })
      const sent = page.waitForRequest(request => request.url().includes('transcript=true'))
      await transcript.click()
      await sent
      assert.equal(await button('Checking…').isDisabled(), true)
      await transcript.click()
      await page.getByText('Recording available', { exact: true }).waitFor()
      release()
      delayedCheck = undefined
    }
    await transcript.press('Space')
    await page.getByText(/Room transcript unavailable/).waitFor()
    assert.equal(await record.getAttribute('aria-checked'), 'true')
    assert.equal(await transcript.getAttribute('aria-checked'), 'true')
    await button('Save interview').click()
    await page.getByText('Room transcript could not be saved.', { exact: true }).first().waitFor()
    assert.equal(await page.evaluate(() => window.saves), 0)
    assert.equal(saves.at(-1).roomTranscriptEnabled, true)
    await transcript.click()
    await page.getByText('Recording available', { exact: true }).waitFor()
    assert.equal(await page.locator('.ir-error').count(), 0)
    await button('Save interview').click()
    await page.waitForFunction(() => window.saves === 1)
    const saved = saves.at(-1)
    assert.deepEqual([saved.maxQuestions, saved.answerSeconds, saved.recordingEnabled, saved.roomTranscriptEnabled, saved.transcriptionEnabled],
      [4, 93, true, false, true])
    await button('Use job default · 5 questions').click()
    assert.equal(await record.getAttribute('aria-checked'), 'true')
    await page.getByRole('combobox', { name: /Interview mode/ }).selectOption('Human')
    assert.equal(await max.count(), 0)
    assert.equal(await seconds.count(), 0)
    await record.click()
    await button('Save interview').click()
    await page.waitForFunction(() => window.saves === 2)
    assert.equal(saves.at(-1).recordingEnabled, false)
    assert.equal(saves.at(-1).transcriptionEnabled, false)
  }
})
