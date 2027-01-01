import assert from 'node:assert/strict'
import { test } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { createServer } from 'vite'

const fixture = `
  <div class="iv-meet"><div class="iv-summary"><div class="iv-report" id="report"></div></div></div>
  <script type="module">
    import React from 'react'
    import { createRoot } from 'react-dom/client'
    import { WorkspaceTheme } from '/src/theme/WorkspaceTheme.tsx'
    import Review from '/src/components/InterviewEvidenceReview.tsx'
    import 'antd/dist/reset.css'
    import '/src/pages/InterviewWindows.css'
    const root = createRoot(document.querySelector('#report'))
    const qa = window.qa = { requests: 0, tickets: [] }
    const record = (id, answerEventId, clipIndex, interviewId = 71, status = 'Ready') => ({
      id, interviewId, status, answerEventId, clipIndex, contentType: answerEventId ? 'audio/wav' : 'video/mp4',
      startedAtUtc: '2026-01-01T10:00:00Z'
    })
    const client = { id: 71, async recordings() {
      qa.requests++
      return [record('room'), record('b',17,2), record('other',17,3,72), record('a',17,1),
        record('wrong',12,4), record('c',20,1), record('failed',17,5,71,'Failed')]
    }, async recordingSource(id) {
      qa.tickets.push(id)
      if (qa.block) await new Promise(done => qa.resume = done)
      return '/clip.wav?id=' + id
    } }
    const event = (id, kind, text, questionEventId) => ({ id, interviewId: 71, kind, text, questionEventId,
      actor: kind === 'answer' ? 'candidate' : 'ai-assistant', createdAtUtc: '2026-01-01T10:00:01Z' })
    const events = [event(12,'question','How would you recover?'), event(17,'answer','I would retry twice.',12),
      event(18,'question','How long would you wait?',12), event(20,'answer','Five seconds.',18),
      event(22,'question','What else would you do?'), event(23,'answer','Contact support.',22)]
    qa.render = (windows, recordingConsent = true, isCandidate = false) => {
      const view = { interviewId: 71, transcriptionConsent: true, isCandidate, recordingConsent,
        status: 'Completed', configuration: { recordingEnabled: true, mode: 'AI' } }
      root.render(React.createElement(WorkspaceTheme, { windows }, React.createElement(Review, { view, client, events })))
    }
    qa.render(true)
  </script>`

test('panel plays only the selected answer audio, separate from full room video', {
  skip: !process.env.FREVO_PLAYWRIGHT_MODULE,
}, async t => {
  const { chromium } = await import(pathToFileURL(process.env.FREVO_PLAYWRIGHT_MODULE).href)
  const server = await createServer({
    root: fileURLToPath(new URL('../', import.meta.url)),
    server: { host: '127.0.0.1', hmr: false, port: 0 },
    logLevel: 'error',
    plugins: [{ name: 'replay-fixture', configureServer(vite) {
      vite.middlewares.use(async (req, res, next) => {
        if (req.url !== '/review.html') return next()
        res.setHeader('Content-Type', 'text/html')
        res.end(await vite.transformIndexHtml('/review.html', fixture))
      })
    } }],
  })
  t.after(() => server.close())
  await server.listen()
  const browser = await chromium.launch({ headless: true, executablePath: process.env.FREVO_CHROMIUM_PATH, args: ['--mute-audio'] })
  t.after(() => browser.close())
  const page = await browser.newPage()
  const origin = server.resolvedUrls.local[0]
  // One second of silent PCM. Exercise native media playback without any real recordings.
  const wav = Buffer.alloc(16044)
  wav.write('RIFF'); wav.writeUInt32LE(wav.length - 8, 4); wav.write('WAVEfmt ', 8)
  wav.writeUInt32LE(16, 16); wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22)
  wav.writeUInt32LE(8000, 24); wav.writeUInt32LE(16000, 28); wav.writeUInt16LE(2, 32); wav.writeUInt16LE(16, 34)
  wav.write('data', 36); wav.writeUInt32LE(wav.length - 44, 40)
  await page.route('**/*', route => {
    const url = route.request().url()
    if (url.startsWith(origin + 'clip.wav')) return route.fulfill({ body: wav, contentType: 'audio/wav' })
    return url.startsWith(origin) ? route.continue() : route.abort()
  })
  await page.goto(origin + 'review.html')
  const button = name => page.getByRole('button', { name, exact: true })
  const tickets = () => page.evaluate(() => window.qa.tickets)
  const audio = page.locator('.ire-answer audio')
  await button('Part 1').waitFor()
  assert.deepEqual(await tickets(), [])
  assert.deepEqual(await page.locator('.ire-voice button').allTextContents(), ['Part 1', 'Part 2'])
  await button('Part 1').click()
  await page.waitForFunction(() => document.querySelector('audio').currentTime > 0)
  for (const windows of [true, false]) {
    await page.evaluate(mode => window.qa.render(mode), windows)
    for (const [width, height] of [[1366, 768], [768, 1024], [390, 844]]) {
      await page.setViewportSize({ width, height })
      assert.ok(await audio.evaluate(el => el.offsetWidth <= el.parentElement.clientWidth
        && document.documentElement.scrollWidth <= innerWidth))
    }
  }
  await button('Part 2').click()
  await page.waitForFunction(() => document.querySelector('audio').src.endsWith('id=b'))
  assert.equal(await audio.count(), 1)
  await button('Next question').click()
  await page.evaluate(() => { window.qa.block = true })
  await button('Play original audio').click()
  await page.waitForFunction(() => !!window.qa.resume)
  await button('Next question').click()
  await page.evaluate(() => window.qa.resume())
  assert.equal(await audio.count(), 0)
  assert.deepEqual(await tickets(), ['a', 'b', 'c'])
  assert.equal(await page.evaluate(() => window.qa.requests), 1)
  await button('Recording').click()
  await button('Load protected replay').waitFor()
  assert.equal(await button('Load protected replay').count(), 1)
  await page.evaluate(() => window.qa.render(true, false))
  await button('Questions').click()
  await button('Previous question').click()
  assert.equal(await audio.count(), 0)
  await page.evaluate(() => window.qa.render(true, true, true))
  await page.locator('.ire').waitFor({ state: 'detached' })
  assert.equal(await page.evaluate(() => window.qa.requests), 2)
})
