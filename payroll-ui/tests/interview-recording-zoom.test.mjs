import assert from 'node:assert/strict'
import { test } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { createServer } from 'vite'

// Produce the relay's split-screen layout locally without opening the camera,
// microphone, screen picker, or any real recording.
const fixture = `
  <div id="root" class="ire"></div>
  <script type="module">
    import React from 'react'
    import { createRoot } from 'react-dom/client'
    import Review from '/src/components/InterviewRecordingReview.tsx'
    import '/src/components/InterviewEvidenceReview.css'
    import 'antd/dist/reset.css'
    const qa = window.qa = { requests: [], errors: [] }
    const start = '2026-01-01T10:00:00.000Z'
    const client = { id: 7, async recordings() {
      return [{ id: 'movie', interviewId: 7, status: 'Ready', contentType: 'video/mp4', startedAtUtc: start }]
    }, async recordingSource(id) {
      qa.requests.push(id)
      const canvas = document.body.appendChild(document.createElement('canvas'))
      canvas.width = 320; canvas.height = 180
      const ctx = canvas.getContext('2d')
      const stream = canvas.captureStream(10)
      const mimeType = 'video/mp4;codecs=avc1.42001f'
      const recorder = new MediaRecorder(stream, { mimeType })
      const data = []
      recorder.ondataavailable = e => data.push(e.data)
      const done = new Promise(resolve => recorder.onstop = resolve)
      recorder.start()
      for (let i = 0; i < 14; i++) {
        ctx.fillStyle = i % 2 ? '#036' : '#079'
        ctx.fillRect(0, 0, 240, 180)
        ctx.fillStyle = '#da5'
        ctx.fillRect(240, 0, 80, 180)
        stream.getVideoTracks()[0].requestFrame()
        await new Promise(r => setTimeout(r, 110))
      }
      recorder.stop()
      await done
      stream.getTracks().forEach(t => t.stop())
      canvas.remove()
      return URL.createObjectURL(new Blob(data, { type: mimeType }))
    }}
    const view = { interviewId: 7, applicationId: 3, startedAtUtc: '2026-01-01T09:59:50Z',
      configuration: { mode:'Hybrid' }, status:'Completed', isCandidate:false, transcriptionConsent:true }
    const event = (id, kind, offsetMs, candidate = false) => ({ id, kind, offsetMs, interviewId: 7,
      eventKey:'e' + id, text:'', createdAtUtc: new Date(Date.parse(view.startedAtUtc) + offsetMs).toISOString(),
      actor: candidate ? 'candidate' : 'server', source: candidate ? 'candidate-reported' : 'server' })
    const events = [
      event(1, 'questions-accepted', 9900, true), event(2, 'session-ai', 9900),
      { ...event(3, 'question', 10000), actor: 'ai-assistant', source: 'bank:1', text: 'What did you build?' },
      event(4, 'question-hidden', 10500, true),
      { ...event(5, 'tab-warning', 10600), eventKey: 'switch:4', text: 'Warning 1 of 3.' },
      event(6, 'visibility-visible', 11000, true), event(7, 'session-complete', 11200)
    ]
    createRoot(document.getElementById('root')).render(React.createElement(Review,
      { client, events, view, onError: error => qa.errors.push(error) }))
  </script>`

test('protected recording stays playable while zooming, moving, seeking and changing screen size', {
  skip: !process.env.FREVO_PLAYWRIGHT_MODULE,
}, async t => {
  const { chromium } = await import(pathToFileURL(process.env.FREVO_PLAYWRIGHT_MODULE).href)
  const server = await createServer({
    root: fileURLToPath(new URL('../', import.meta.url)),
    cacheDir: 'node_modules/.vite-interview-zoom',
    server: { host: '127.0.0.1', hmr: false, port: 0 },
    logLevel: 'error',
    plugins: [{ name: 'zoom-fixture', configureServer(vite) {
      vite.middlewares.use(async (req, res, next) => {
        if (req.url !== '/zoom.html') return next()
        res.setHeader('Content-Type', 'text/html')
        res.end(await vite.transformIndexHtml('/zoom.html', fixture))
      })
    } }],
  })
  t.after(() => server.close())
  await server.listen()
  const browser = await chromium.launch({ headless: true, executablePath: process.env.FREVO_CHROMIUM_PATH,
    args: ['--mute-audio', '--disable-gpu'] })
  t.after(() => browser.close())
  const page = await browser.newPage({ hasTouch: true })
  const origin = server.resolvedUrls.local[0]
  await page.route('**/*', route => route.request().url().startsWith(origin) ? route.continue() : route.abort())
  await page.goto(origin + 'zoom.html')
  const button = name => page.getByRole('button', { name, exact: true })
  const stage = page.locator('.irv-stage')
  const film = page.locator('video')
  await button('Load protected replay').click()
  await page.waitForFunction(() => document.querySelector('video')?.duration > 0)
  await button('Camera').click()
  const box = await stage.boundingBox()
  const zoomed = await film.boundingBox()
  assert.ok(Math.abs(zoomed.width - box.width * 4) < 1)
  assert.ok(Math.abs(zoomed.x + zoomed.width - box.x - box.width) < 1)
  await button('Play recording').click()
  await page.waitForFunction(() => document.querySelector('video').currentTime > 0)
  await button('Pause recording').click()
  await button('Mute recording').click()
  await button('Unmute recording').click()
  const switchMarker = page.locator('.ira-rows button').filter({hasText:'Warning 1 of 3'})
  assert.equal(await switchMarker.count(), 1)
  await switchMarker.click()
  assert.equal(await film.evaluate(video => video.currentTime), .5)
  const warning = page.locator('.ira-now')
  await warning.waitFor()
  assert.match(await warning.textContent(), /Warning 1 of 3Trust −5 pts/)
  assert.equal(await page.locator('.ira-key b').textContent(), '95/100')
  assert.ok((await warning.boundingBox()).y < box.y + box.height)
  await page.locator('.irv-timeline button').first().click()
  assert.equal(await film.evaluate(video => video.currentTime), 0)
  await button('Shared screen').click()
  assert.ok(Math.abs((await film.boundingBox()).x - box.x) < 1)
  await stage.press('+')
  const before = (await film.boundingBox()).x
  await stage.press('ArrowRight')
  assert.ok((await film.boundingBox()).x < before)
  await stage.press('Home')
  await stage.tap()
  assert.equal(await page.locator('.irv-zoom output').textContent(), '200%')
  const x = (await film.boundingBox()).x
  const centre = await stage.boundingBox()
  await page.mouse.move(centre.x + centre.width / 2, centre.y + centre.height / 2)
  await page.mouse.down()
  await page.mouse.move(centre.x + centre.width / 2 + 40, centre.y + centre.height / 2)
  await page.mouse.up()
  assert.ok((await film.boundingBox()).x > x)
  await button('Full view').click()
  for (const [width, height] of [[1366, 768], [768, 1024], [450, 700], [320, 720]]) {
    await page.setViewportSize({ width, height })
    assert.ok((await stage.boundingBox()).height >= 140)
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth
      && document.querySelector('.irv-controls').scrollWidth <= document.querySelector('.irv-controls').clientWidth))
  }
  await button('Full screen').click()
  await button('Exit full screen').waitFor()
  assert.ok(await page.evaluate(() => document.fullscreenElement.contains(document.querySelector('video'))))
  await button('Exit full screen').click()
  assert.deepEqual(await page.evaluate(() => window.qa), { requests: ['movie'], errors: [] })
})
