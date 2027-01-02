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
    applications: [{ id:10,clientId:4,candidateId:21,positionTitle:'Account Manager',applicationCode:'A-10',
        eligibilityStatus:'NotAssessed',profileAtsScore:85 },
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
    cacheDir: 'node_modules/.vite-interview-profile-test', envDir: false,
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
  let graded = false, rechecking = false, rechecked = false
  const cases = [
    { skill: 'Billing', question: 'A customer reports a duplicate charge. What would you check first?',
      evaluationCriteria: 'Compare the invoices and payment references before issuing a refund.',
      answer: 'I would refund it immediately without checking either invoice.',
      feedback: 'The proposed refund comes before any verification of the duplicate charge.' },
    { skill: 'Escalation', question: 'How would you keep a customer informed during an outage?',
      evaluationCriteria: 'Explain the impact, name an owner and give a specific time for the next update.',
      answer: 'I would explain who is affected, share the incident owner and promise a follow-up by 3 PM.',
      feedback: 'The response covers the affected users, the incident owner and a specific update time.' },
  ]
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
    if (url.pathname === '/api/recruitment/interviews') return respond([round(30),round(31),round(32,4,11),round(33,5),round(34),round(35)])
    const id = Number(url.pathname.split('/')[4])
    if (id === 35 && url.pathname.endsWith('/ai-retry') && url.searchParams.get('recheck') === 'true') {
      rechecking = true
      return respond({ message: 'Requested.' })
    }
    const view = { ...round(id), interviewId: id, startedAtUtc: start, endedAtUtc: '2027-01-01T04:40:00Z',
      transcriptionConsent:true, recordingConsent:id===30, isCandidate:false,
      questions: id === 35 ? cases.map(({ skill, question, evaluationCriteria }, i) =>
        ({ id:i + 1, skill, question, evaluationCriteria, questionWeight:10, questionType:'Open' }))
        : [{ id:1, skill:'Support', question:'Question in room ' + id, evaluationCriteria:'Describe the response' }],
      configuration: { mode:'AI', recordingEnabled:id===30, transcriptionEnabled:true } }
    if (url.pathname.endsWith('/context')) return respond(id === 34 ? {...view, applicationId:11} : view)
    if (url.pathname.endsWith('/scorecard')) {
      const panel = { total:null, submitted:0, required:1, awaitingOwn:false, method:'Average' }
      if (id === 31) return respond({ interviewId:id, panel:{ ...panel, awaitingOwn:true, method:'Own' } })
      const item = { questionEventId:501, skill:'Support', weight:10 }
      if (id === 35) return respond({ interviewId:id, panel:{ ...panel, required:0 }, marks:{ total:rechecked ? 50 : null, planned:2,
        items:[{ ...item, result:'contradicted', skill:cases[0].skill, points:0 },
          { ...item, questionEventId:504, skill:cases[1].skill, result:rechecked ? 'complete' : 'manual', points:rechecked ? 4 : null,
            reason:rechecked ? null : 'missingGrade', canRecheck:!rechecked }] } })
      return respond({ interviewId:id, panel:{ ...panel, total:75, submitted:1 }, marks:{ planned:1, total:graded ? 75 : null,
        items:[{ ...item, result:graded ? 'substantial' : 'manual', points:graded ? 3 : null, canRecheck:!graded }] } })
    }
    if (url.pathname.endsWith('/events')) {
      const event = (n,kind,text) => ({ id:n, kind, text, interviewId:id, createdAtUtc:start, source:'server',
        actor:kind === 'answer' ? 'candidate' : 'ai-assistant' })
      const after = Number(url.searchParams.get('after'))
      if (id === 30 && after === 0) return respond(Array.from({length:500},(_,i)=>event(i+1,'note','')))
      if (id === 35) {
        const review = (n, i, grade) => {
          const q = cases[i]
          const observation = { kind:'skillEvidence', note:q.feedback, questionEventId:501+3*i, answerEventId:502+3*i,
            evidenceQuote:q.answer, criterionQuote:q.evaluationCriteria, rubricBand:grade }
          return { ...event(n,'ai-review',JSON.stringify([observation])), source:'frevopilot', questionEventId:observation.questionEventId,
            eventKey:'review:' + observation.answerEventId + (n === 510 ? ':grade' : '') }
        }
        const timeline = cases.flatMap((q,i) => [
          { ...event(501+3*i,'question',q.question), source:'bank:' + (i + 1) },
          { ...event(502+3*i,'answer',q.answer), questionEventId:501+3*i },
          review(503+3*i, i, i ? undefined : 'contradicted'),
        ])
        const browserEvent = (n,kind) => ({ ...event(n,kind,''), actor:'candidate', source:'candidate-reported', offsetMs:(n-494)*1000 })
        timeline.unshift(browserEvent(494,'questions-accepted'), event(495,'session-ai',''),
          browserEvent(496,'question-hidden'), browserEvent(497,'visibility-visible'),
          browserEvent(498,'frame-empty'), browserEvent(499,'frame-single'), browserEvent(500,'connection-lost'))
        // A combined summary alone must not end polling while a re-grade is queued.
        if (rechecking) timeline.push(
          { ...event(507,'ai-summary',JSON.stringify({questionCount:2, answerCount:2, unansweredQuestionEventIds:[], observations:[]})),
            source:'frevopilot', eventKey:'review:summary' },
          { ...event(508,'ai-recheck','Re-evaluate this answer.'), eventKey:'request:review:505:grade', source:'panel', questionEventId:504 },
          { ...event(509,'ai-retry','Requested'), eventKey:'request', source:'panel' })
        if (rechecking && after === 509) rechecked = true
        if (rechecked) timeline.push(review(510,1,'complete'))
        return respond(timeline.filter(e => e.id > after))
      }
      const answer = 'Answer in room ' + id
      const page = [{ ...event(501,'question','Question in room ' + id), source:'bank:1' },
        { ...event(502,'answer',answer), questionEventId:501 }]
      if (id === 30) {
        const observation = { kind:'answerSummary', note:'A supported observation', questionEventId:501, answerEventId:502, evidenceQuote:answer }
        page.push({ ...event(503,'ai-review', JSON.stringify([observation])), source:'frevopilot', questionEventId:501, eventKey:'review:502' },
          { ...event(504,'ai-retry','Requested'), eventKey:'retry', source:'panel', actor:'panel:3' })
        if (after === 504) graded = true
        if (graded) page.push(
          { ...event(505,'ai-review',JSON.stringify([{ ...observation, criterionQuote:'the response', rubricBand:'substantial' }])),
            source:'frevopilot', questionEventId:501, eventKey:'review:502:grade' },
          { ...event(506,'ai-summary',JSON.stringify({ questionCount:1, answerCount:1, unansweredQuestionEventIds:[],
            observations:[{ kind:'interviewSummary', note:'Combined interview summary', evidence:[{ ...observation, answeredAtUtc:start }] }] })),
            source:'frevopilot', eventKey:'review:summary' })
      }
      return respond(page.filter(event => event.id > after))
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
  const checkMobileReview = async () => {
    await button('FrevoPilot summary').click()
    await page.getByText('Answer highlights',{exact:true}).first().waitFor()
    assert.ok(await checkWidth())
    assert.ok(await page.locator('.ire-digest').evaluate(el => el.scrollWidth <= el.clientWidth + 1))
    await button('Score comparison').click()
    await page.getByText('AI and panel scores',{exact:true}).waitFor()
    assert.ok(await checkWidth())
    assert.ok(await page.locator('.ire-scoring').evaluate(el => el.scrollWidth <= el.clientWidth + 1))
  }
  await button('Load protected replay').waitFor()
  assert.ok(await checkWidth())
  assert.equal(await page.locator('.cir-rounds button').count(),4)
  assert.ok(requests.some(path=>path.endsWith('/30/events?after=500')))
  const metrics = page.locator('.cir-metrics')
  assert.match(await page.locator('.cir-ats').innerText(),/Profile ATS\s+85 \/ 100/)
  await metrics.getByText('Feedback only',{exact:true}).waitFor()
  await metrics.getByText('Replay ready',{exact:true}).waitFor()
  await metrics.getByText('1 answer clip',{exact:true}).waitFor()
  await metrics.getByText('1/1 graded',{exact:true}).waitFor()
  assert.ok(requests.some(path => path.endsWith('/30/events?after=504')))
  assert.equal(await metrics.getByText('75 / 100',{exact:true}).count(), 2)
  assert.ok(await button('Load protected replay').isVisible())
  await button('FrevoPilot summary').click()
  await page.getByText('Combined interview summary',{exact:true}).first().waitFor()
  await page.getByText('Profile and ATS evidence').click()
  await page.getByText('Consultant',{exact:true}).waitFor()
  await page.getByText('Profile and ATS evidence').click()
  await button('Questions').click()
  await button('Play original audio').waitFor()
  await button('Round 2').click()
  await page.getByText('Answer in room 31',{exact:true}).first().waitFor()
  await metrics.getByText('After feedback',{exact:true}).waitFor()
  assert.equal(await metrics.getByText('75 / 100',{exact:true}).count(), 0)
  await button('Refresh').first().click()
  await page.getByText('Answer in room 31',{exact:true}).first().waitFor()
  assert.equal(await button('Play original audio').count(),0)
  assert.equal(await button('Recording').count(),0)
  await button('Round 6').click()
  await metrics.getByText('1/2 graded',{exact:true}).waitFor()
  await metrics.getByText('Not visible',{exact:true}).waitFor()
  await metrics.getByText('−8 pts observed · coverage unknown',{exact:true}).waitFor()
  await metrics.getByText('Unconfirmed',{exact:true}).waitFor()
  await button('FrevoPilot summary').click()
  await page.getByText('Answer highlights',{exact:true}).first().waitFor()
  await page.getByText(cases[1].feedback,{exact:false}).first().waitFor()
  if (process.env.FREVO_DRAWER_PREVIEW) {
    await page.setViewportSize({ width:1440, height:1000 })
    await page.locator('.cir-drawer .ant-drawer-content').screenshot({ path:process.env.FREVO_DRAWER_PREVIEW + 'digest.png' })
  }
  await button('Score comparison').click()
  if (process.env.FREVO_DRAWER_PREVIEW) {
    await page.setViewportSize({ width:1440, height:1330 })
    await page.locator('.cir-drawer .ant-drawer-content').screenshot({ path:process.env.FREVO_DRAWER_PREVIEW + 'comparison.png' })
  }
  await page.setViewportSize({ width:390, height:844 })
  await checkMobileReview()
  await button('Re-evaluate unscored answers').click()
  await metrics.getByText('50 / 100',{exact:true}).waitFor()
  assert.equal(await button('Score comparison').getAttribute('aria-pressed'), 'true')
  assert.equal(await button('Re-evaluate unscored answers').count(), 0)
  assert.equal(await page.locator('.ire-score-summary').getByText('50 / 100',{exact:true}).count(), 1)
  assert.ok(requests.some(path => path.endsWith('/35/events?after=509')))
  assert.equal(requests.filter(path => path.endsWith('/35/ai-retry?recheck=true')).length, 1)
  await button('Round 5').click()
  await page.getByRole('status').filter({hasText:'access scope'}).waitFor()
  assert.ok(!requests.some(path=>path.includes('/34/events') || path.includes('/31/recordings') || path.includes('/playback-ticket')))
  await page.evaluate(()=>window.renderReview(false,true))
  await button('Load protected replay').waitFor()
  assert.ok(await checkWidth())
  await button('Questions').click()
  await button('Play original audio').waitFor()
  assert.ok(await checkWidth())
  await button('Round 6').click()
  await metrics.getByText('50 / 100',{exact:true}).waitFor()
  await checkMobileReview()
})
