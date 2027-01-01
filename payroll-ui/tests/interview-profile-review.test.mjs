import assert from 'node:assert/strict'
import { test } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { createServer } from 'vite'

const fixture = `
<div id="profile"></div>
<script type="module">
import React from 'react'
import { createRoot } from 'react-dom/client'
import { WorkspaceTheme } from '/src/theme/WorkspaceTheme.tsx'
import Review from '/src/components/CandidateInterviewReview.tsx'
import 'antd/dist/reset.css'
import '/src/index.css'
const root = createRoot(document.getElementById('profile'))
const props = { clientId: 4, applicationId: 10, candidateId: 21, initialInterviewId: 30,
  detail: { candidate: { id:21,candidateName:'Test Candidate', email:'person@example.test', currentLocation:'Kolkata',
    currentTitle:'Consultant',highestQualification:'MBA',totalExperienceMonths:36 },
    applications: [{ id:10,clientId:4,candidateId:21,positionTitle:'Account Manager',applicationCode:'A-10',atsScore:85 },
      { id:11,clientId:4,candidateId:21,positionTitle:'Other role',atsScore:50 }],
    scores:[],skills:[{skillName:'Sales'}],experience:[],education:[],certifications:[] } }
window.renderReview = (windows, inline) => root.render(React.createElement(WorkspaceTheme,{windows},React.createElement(Review,{...props, inline})))
window.renderReview(true,false)
</script>`

test('candidate drawer scopes each round, loads all event pages and separates room video from audio', {
  skip: !process.env.FREVO_PLAYWRIGHT_MODULE,
}, async t => {
  const { chromium } = await import(pathToFileURL(process.env.FREVO_PLAYWRIGHT_MODULE).href)
  const vite = await createServer({
    root: fileURLToPath(new URL('../', import.meta.url)),
    server: { host: '127.0.0.1', hmr: false, port: 0 }, logLevel: 'error',
    plugins: [{ name: 'review-profile', configureServer(server) {
      server.middlewares.use(async (req, res, next) => {
        if (req.url !== '/profile.html') return next()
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
  const requests = []
  const round = (id, clientId = 4, applicationId = 10) => ({ id, clientId, applicationId, candidateId: 21,
    candidateName: 'Test Candidate', roundCode: 'Round ' + (id - 29), mode: 'Virtual', locationOrLink: 'Internal HRMS interview',
    scheduledStart: '2027-01-01T10:00:00', roomClosed: true, status: 'Completed', result: 'Pending', timeZoneId: 'Asia/Kolkata' })
  const start = '2027-01-01T04:30:00Z'
  await page.route('**/*', route => {
    const url = new URL(route.request().url())
    if (!url.pathname.startsWith('/api/')) return url.href.startsWith(origin) ? route.continue() : route.abort()
    const respond = json => route.fulfill({ json, headers: { 'Access-Control-Allow-Origin': new URL(origin).origin,
      'Access-Control-Allow-Credentials': 'true', 'Access-Control-Allow-Headers': route.request().headers()['access-control-request-headers'] || '*' } })
    if (route.request().method() === 'OPTIONS') return respond({})
    requests.push(url.pathname + url.search)
    if (url.pathname === '/api/recruitment/interviews') return respond([round(30),round(31),round(32,4,11),round(33,5),round(34)])
    const id = Number(url.pathname.split('/')[4])
    const view = { ...round(id), interviewId: id, startedAtUtc: start, endedAtUtc: '2027-01-01T04:40:00Z',
      transcriptionConsent:true, recordingConsent:id===30, isCandidate:false,
      configuration: { mode:'AI', recordingEnabled:id===30, transcriptionEnabled:true } }
    if (url.pathname.endsWith('/context')) return respond(id === 34 ? {...view, applicationId:11} : view)
    if (url.pathname.endsWith('/scorecard')) return respond({ interviewId:id, marks:{ total: id + 50, items:[] }, panel:{ total:75 } })
    if (url.pathname.endsWith('/events')) {
      const event = (n,kind,text) => ({ id:n, kind, text, interviewId:id, createdAtUtc:start, source:'server',
        actor:kind === 'answer' ? 'candidate' : 'ai-assistant' })
      if (id === 30 && url.searchParams.get('after') === '0') return respond(Array.from({length:500},(_,i)=>event(i+1,'note','')))
      return respond([event(501,'question','Question in room ' + id), { ...event(502,'answer','Answer in room ' + id),questionEventId:501 }])
    }
    if (url.pathname.endsWith('/recordings')) return respond([
      {id:'video',interviewId:id,contentType:'video/mp4',status:'Ready',startedAtUtc:start},
      {id:'audio',interviewId:id,contentType:'audio/wav',status:'Ready',answerEventId:502,clipIndex:1}])
    return respond(view)
  })
  page.setDefaultTimeout(15000)
  await page.goto(origin+'profile.html')
  const button = name => page.getByRole('button', {name})
  const checkWidth = () => page.locator('.cir-review').evaluate(el => el.scrollWidth <= el.clientWidth + 1)
  await button('Load protected replay').waitFor()
  assert.ok(await checkWidth())
  assert.equal(await page.locator('.cir-rounds button').count(),3)
  assert.ok(requests.some(path=>path.endsWith('/30/events?after=500')))
  await page.getByText('80 / 100',{exact:true}).waitFor()
  await page.getByText('Profile and ATS evidence').click()
  await page.getByText('Consultant',{exact:true}).waitFor()
  await page.getByText('Profile and ATS evidence').click()
  await button('Questions').click()
  await button('Play original audio').waitFor()
  await button('Round 2').click()
  await page.getByText('Answer in room 31',{exact:true}).first().waitFor()
  await button('Refresh').first().click()
  await page.getByText('Answer in room 31',{exact:true}).first().waitFor()
  assert.equal(await button('Play original audio').count(),0)
  assert.equal(await button('Recording').count(),0)
  await button('Round 5').click()
  await page.getByRole('status').filter({hasText:'access scope'}).waitFor()
  assert.ok(!requests.some(path=>path.includes('/34/events') || path.includes('/31/recordings') || path.includes('/playback-ticket')))
  await page.setViewportSize({ width:390, height:844 })
  await page.evaluate(()=>window.renderReview(false,true))
  await button('Load protected replay').waitFor()
  assert.ok(await checkWidth())
  await button('Questions').click()
  await button('Play original audio').waitFor()
  assert.ok(await checkWidth())
})
