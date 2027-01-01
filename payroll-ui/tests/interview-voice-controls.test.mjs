import assert from 'node:assert/strict'
import { test } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { createServer } from 'vite'

// Real candidate turn and MediaRecorder, synthetic meeting track, no device or remote API.
const fixture = `
  <style>* { box-sizing: border-box } #root { display: flex; height: 510px; width: 430px }</style>
  <div id="root" class="fm-shell"></div>
  <script type="module">
    import React from 'react'
    import { createRoot } from 'react-dom/client'
    import Interviewer from '/src/components/FrevMeetInterviewer.tsx'
    import '/src/components/FrevMeet.css'
    const qa = window.qa = { played: [], clips: [], submitted: [], attempts: [], micRequests: 0, observing: false }
    const originals = []
    navigator.mediaDevices.getUserMedia = async () => { qa.micRequests++; throw Error('Reuse the meeting track') }
    const context = new AudioContext()
    const output = context.createMediaStreamDestination()
    const source = context.createOscillator()
    source.connect(output)
    source.start()
    const media = {
      get microphoneActive() { return output.stream.active },
      resume() { void context.resume() },
      async playQuestion(clip) { qa.played.push(await clip.text()) },
      answerInput() {
        return { stream: output.stream, observe() {
          if (qa.observing) throw Error('Microphone still in use')
          qa.observing = true
          const started = context.currentTime
          qa.hasAudio = () => context.currentTime > started + 0.25
          return () => { qa.observing = false }
        } }
      },
    }
    const client = {
      async speak(id) { return new Blob([String(id)]) },
      async clarify() { return 'Describe a project.' },
      async transcribe(id, clip) {
        qa.clips.push({ id, size: clip.size })
        originals.push(clip)
        return { text: qa.words || 'My draft', audioReceipt: qa.noReceipt ? undefined : 'clip-' + originals.length }
      },
    }
    const view = { speechEnabled: location.hash !== '#disabled', transcriptionConsent: location.hash !== '#no-consent',
      configuration: { recordingEnabled: location.hash === '#record', language: 'en', answerSeconds: 120, maxQuestions: 2, questionFormat: 'Mixed' } }
    const first = { id: 11, kind: 'question', actor: 'ai-assistant', text: 'What did you build?' }
    const second = { id: 12, kind: 'question', actor: 'ai-assistant', text: 'Pick a colour.',
      questionType: 'MCQ', options: ['Blue', 'Green', 'Gold', 'White'] }
    function Fixture() {
      const [text, onText] = React.useState('')
      const [events, setEvents] = React.useState([first])
      const [recordingConsent, consent] = React.useState(true)
      qa.consent = consent
      qa.followUp = () => { onText(''); setEvents([first, { ...first, id: 13, text: 'How?', questionEventId: 11 }]) }
      return React.createElement(Interviewer, {
        view: { ...view, recordingConsent }, events, text, onText, media, client, candidate: true, muted: false, blocked: false,
        busy: false, speaking: true, enableMicrophone: async () => { qa.micRequests++; return false },
        submit(id, voice) {
          qa.attempts.push({ id, key: voice?.eventKey, clips: voice?.clips.map(c =>
            ({ receipt: c.receipt, original: originals.indexOf(c.audio) + 1 })) })
          if (qa.fail) return
          qa.submitted.push(text); onText(''); setEvents([first, second])
        },
      })
    }
    createRoot(document.getElementById('root')).render(React.createElement(Fixture))
  </script>`

test('AI candidate can dictate on the first turn, cancel, review and submit before a choice-only turn', {
  skip: !process.env.FREVO_PLAYWRIGHT_MODULE,
}, async t => {
  const { chromium } = await import(pathToFileURL(process.env.FREVO_PLAYWRIGHT_MODULE).href)
  const server = await createServer({
    root: fileURLToPath(new URL('../', import.meta.url)),
    server: { host: '127.0.0.1', hmr: false, port: 0 },
    logLevel: 'error',
    plugins: [{ name: 'interview-voice-fixture', configureServer(vite) {
      vite.middlewares.use(async (req, res, next) => {
        if (req.url.split('?')[0] !== '/turn.html') return next()
        res.setHeader('Content-Type', 'text/html')
        res.end(await vite.transformIndexHtml('/turn.html', fixture))
      })
    } }],
  })
  t.after(() => server.close())
  await server.listen()
  const browser = await chromium.launch({ headless: true, executablePath: process.env.FREVO_CHROMIUM_PATH,
    args: ['--autoplay-policy=no-user-gesture-required'] })
  t.after(() => browser.close())
  const page = await browser.newPage()
  const origin = server.resolvedUrls.local[0]
  await page.route('**/*', route => route.request().url().startsWith(origin) ? route.continue() : route.abort())
  await page.goto(origin + 'turn.html')
  const button = name => page.getByRole('button', { name, exact: true })
  const start = button('Start talking')
  const stop = button('Stop and transcribe')
  const answer = page.locator('#fm-turn-text')
  await page.waitForFunction(() => window.qa?.played.includes('11'))
  await start.waitFor()
  assert.ok(await start.isEnabled())
  // A normal click scrolls offscreen controls into view. Check before it can do that.
  const visibleWithoutScroll = button => button.evaluate(button => {
    const box = button.getBoundingClientRect()
    return button.contains(document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2))
  })
  assert.ok(await visibleWithoutScroll(start), 'The candidate must see the mic without scrolling')
  await button('Voice settings').click()
  await button('Done').click()
  await start.click()
  await stop.waitFor()
  await page.locator('.pilot-mic-orb .iv-voice-ripples').waitFor()
  await button('Cancel dictation').click()
  await start.waitFor()
  assert.equal(await page.evaluate(() => window.qa.observing), false)
  assert.equal(await page.evaluate(() => window.qa.clips.length), 0)

  await start.click()
  await stop.waitFor()
  await page.waitForFunction(() => window.qa.hasAudio())
  await stop.click()
  await page.waitForFunction(() => document.querySelector('#fm-turn-text')?.value === 'My draft')
  const clips = await page.evaluate(() => window.qa.clips)
  assert.equal(clips.length, 1)
  assert.equal(clips[0].id, 11)
  assert.ok(clips[0].size > 0)
  assert.deepEqual(await page.evaluate(() => window.qa.submitted), [])
  await page.locator('#root').evaluate(root => { root.style.cssText = 'width:330px;height:376px' })
  assert.ok(await visibleWithoutScroll(button('Submit answer')), 'A small panel must keep Submit visible')
  await button('Add more').click()
  await button('Cancel dictation').click()
  assert.equal(await answer.inputValue(), 'My draft')
  assert.equal(await page.evaluate(() => window.qa.clips.length), 1)
  await answer.fill('My reviewed answer')
  await button('Submit answer').click()
  await page.getByRole('radio').first().waitFor()
  assert.deepEqual(await page.evaluate(() => window.qa.submitted), ['My reviewed answer'])
  assert.equal(await page.evaluate(() => window.qa.attempts[0].clips), undefined)
  assert.equal(await page.getByRole('radio').count(), 4)
  assert.equal(await start.count(), 0)
  assert.equal(await stop.count(), 0)
  assert.equal(await answer.count(), 0)
  assert.equal(await page.evaluate(() => window.qa.micRequests), 0)

  for (const mode of ['disabled', 'no-consent']) {
    await page.goto(origin + 'turn.html?mode=' + mode + '#' + mode)
    await answer.waitFor()
    assert.equal(await page.locator('.pilot-mic-bar').count(), 0)
    assert.equal(await button('Voice settings').count(), 0)
    await answer.fill('Typed answer')
    await button('Submit answer').click()
    await page.getByRole('radio').first().waitFor()
    assert.deepEqual(await page.evaluate(() => window.qa.submitted), ['Typed answer'])
    assert.deepEqual(await page.evaluate(() => window.qa.played), [])
  }

  const dictate = async () => {
    await button((await answer.inputValue()).trim() ? 'Add more' : 'Start talking').click()
    await stop.waitFor()
    await page.waitForFunction(() => window.qa.hasAudio())
    await stop.click()
    await page.waitForFunction(() => !document.querySelector('#fm-turn-text').readOnly)
  }
  const submitAudio = button('Submit with audio')
  const attachment = page.getByRole('checkbox', { name: /Attach .* original voice clip/ })
  await page.goto(origin + 'turn.html?mode=record#record')
  await start.waitFor()
  await page.evaluate(() => { window.qa.words = 'Please explain this differently' })
  await dictate()
  await button('Back to question').waitFor()
  assert.equal(await answer.inputValue(), '')
  await page.evaluate(() => { window.qa.words = '' })
  await dictate()
  await button('Clear').click()
  await dictate()
  await answer.fill('  ')
  await dictate()
  await page.evaluate(() => window.qa.followUp())
  await start.waitFor()
  await dictate()
  await dictate()
  await answer.fill('Reviewed answer')
  assert.equal(await attachment.getAttribute('aria-label'), 'Attach 2 original voice clips')
  assert.ok(await attachment.isChecked())
  assert.deepEqual(await page.evaluate(() => window.qa.attempts), [])
  await page.locator('#root').evaluate(root => { root.style.cssText = 'width:330px;height:376px' })
  assert.ok(await visibleWithoutScroll(submitAudio))
  assert.ok(await visibleWithoutScroll(attachment))
  await page.evaluate(() => { window.qa.fail = true })
  await submitAudio.click()
  await page.evaluate(() => { window.qa.fail = false })
  await submitAudio.click()
  const attempts = await page.evaluate(() => window.qa.attempts)
  assert.ok(attempts[0].key)
  assert.equal(attempts[0].id, 13)
  assert.deepEqual(attempts[0].clips, [{ receipt: 'clip-5', original: 5 }, { receipt: 'clip-6', original: 6 }])
  assert.deepEqual(attempts[0], attempts[1])
  assert.deepEqual(await page.evaluate(() => window.qa.submitted), ['Reviewed answer'])

  await page.goto(origin + 'turn.html?mode=text#record')
  await dictate()
  await page.evaluate(() => window.qa.consent(false))
  await button('Submit answer').waitFor()
  await dictate()
  assert.equal(await attachment.count(), 0)
  await page.evaluate(() => { window.qa.noReceipt = true; window.qa.consent(true) })
  await dictate()
  assert.equal(await attachment.count(), 0)
  await page.evaluate(() => { window.qa.noReceipt = false })
  await dictate()
  await attachment.uncheck()
  await button('Submit text only').click()
  assert.equal(await page.evaluate(() => window.qa.attempts[0].clips), undefined)
})
