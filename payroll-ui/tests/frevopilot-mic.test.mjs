import { test } from 'node:test'
import assert from 'node:assert/strict'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { createServer } from 'vite'

// Use a synthetic audio track and the real MediaRecorder. Never open a physical mic or send audio off-device.
test('FrevoPilot only ripples on sound, Stop transcribes once, Cancel discards', {
  skip: !process.env.FREVO_PLAYWRIGHT_MODULE,
}, async t => {
  const { chromium } = await import(pathToFileURL(process.env.FREVO_PLAYWRIGHT_MODULE).href)
  const server = await createServer({
    root: fileURLToPath(new URL('../', import.meta.url)),
    server: { host: '127.0.0.1', hmr: false, port: 0 },
    logLevel: 'error',
    plugins: [{ name: 'mic-fixture', configureServer(vite) {
      vite.middlewares.use(async (req, res, next) => {
        if (req.url !== '/mic.html') return next()
        res.setHeader('Content-Type', 'text/html')
        res.end(await vite.transformIndexHtml('/mic.html', `
          <div id="root"></div><script type="module">
          import React from 'react'
          import { createRoot } from 'react-dom/client'
          import Mic from '/src/components/FrevoPilotMic.tsx'
          function Fixture() {
            const [value, onChange] = React.useState('Existing')
            return React.createElement('div', null, React.createElement(Mic, {value, onChange}), React.createElement('output', null, value))
          }
          createRoot(document.querySelector('#root')).render(React.createElement(Fixture))
          </script>`))
      })
    } }],
  })
  t.after(() => server.close())
  await server.listen()
  const browser = await chromium.launch({ headless: true, executablePath: process.env.FREVO_CHROMIUM_PATH })
  t.after(() => browser.close())
  const page = await browser.newPage()
  const origin = server.resolvedUrls.local[0]
  const uploads = []
  await page.route('**/*', route => {
    const req = route.request()
    if (new URL(req.url()).pathname === '/api/agentic/transcribe') {
      if (req.method() === 'POST') uploads.push(req.postDataBuffer().length)
      return route.fulfill({ json: { text: 'dictation' }, headers: {
        'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': '*', 'Access-Control-Allow-Methods': 'POST, OPTIONS',
      } })
    }
    return req.url().startsWith(origin) ? route.continue() : route.abort()
  })
  await page.addInitScript(() => {
    navigator.mediaDevices.getUserMedia = async () => {
      const ctx = window.context ??= new AudioContext()
      const source = ctx.createOscillator(), out = ctx.createMediaStreamDestination()
      const volume = window.volume = ctx.createGain()
      volume.gain.value = 0
      source.connect(volume).connect(out)
      source.start()
      window.track = out.stream.getAudioTracks()[0]
      return out.stream
    }
  })
  await page.goto(origin + 'mic.html')
  const start = page.getByRole('button', { name: 'Dictate with FrevoPilot' })
  const stop = page.getByRole('button', { name: 'Stop and transcribe' })
  const waves = page.locator('.iv-voice-ripples')
  await start.click()
  await stop.waitFor()
  assert.equal(await waves.count(), 0)
  await page.evaluate(() => { window.volume.gain.value = .1 })
  await waves.waitFor()
  await page.evaluate(() => { window.volume.gain.value = 0 })
  await waves.waitFor({ state: 'detached' })
  await page.getByRole('button', { name: 'Cancel dictation' }).click()
  await start.waitFor()
  assert.equal(await page.evaluate(() => window.track.readyState), 'ended')
  assert.equal(await page.locator('output').textContent(), 'Existing')
  await start.click()
  await stop.waitFor()
  await page.evaluate(() => { window.volume.gain.value = .1 })
  await waves.waitFor()
  assert.equal(uploads.length, 0)
  await stop.click()
  await start.waitFor()
  assert.equal(uploads.length, 1)
  assert.ok(uploads[0] > 0)
  assert.equal(await page.locator('output').textContent(), 'Existing dictation')
  assert.equal(await page.evaluate(() => window.track.readyState), 'ended')
})
