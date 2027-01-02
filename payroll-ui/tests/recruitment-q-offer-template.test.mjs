import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { setImmediate } from 'node:timers/promises'
import * as jsx from 'react/jsx-runtime'
import ts from 'typescript'

function load(file, modules = {}, expose = '') {
  const source = readFileSync(new URL('../src/' + file, import.meta.url), 'utf8')
  const { outputText } = ts.transpileModule(source, { fileName: file, compilerOptions: {
    module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX,
  } })
  const exports = {}
  new Function('exports', 'require', outputText + '\n' + expose)(exports, name => name === 'react/jsx-runtime' ? jsx : modules[name] ?? {})
  return exports
}

const layout = load('utils/recruitmentDocumentLayout.ts')

test('one Q milestone advances from pending to documents to acceptance, using the recorded time in IST', () => {
  const { offerMilestone, offerDateTime } = load('utils/offerAcceptance.ts')
  const docs = { documentsSubmittedAtUtc: '2026-12-07T05:00:00Z', acceptanceRecorded: false }
  const accepted = { ...docs, acceptanceRecorded: true, acceptedAtUtc: '2026-12-09T20:31:00' }
  for (const status of ['Released', 'Pending Candidate']) {
    assert.deepEqual(offerMilestone(status), { label: 'Awaiting acceptance', time: null, tone: 'aqua', percent: 65 })
    assert.deepEqual(offerMilestone(status, docs), { label: 'Documents submitted', time: docs.documentsSubmittedAtUtc, tone: 'violet', percent: 85 })
    assert.deepEqual(offerMilestone(status, accepted), { label: 'Offer accepted', time: accepted.acceptedAtUtc, tone: 'green', percent: 100 })
  }
  assert.equal(offerMilestone('Accepted', accepted).percent, 100)
  assert.equal(offerMilestone('Declined', docs), undefined)
  assert.match(offerDateTime(accepted.acceptedAtUtc), /10 Dec 2026.*2:01.*IST/)
  assert.equal(offerDateTime(null), '')
})

const published = { clientId: 55, pipelineCode: 'ICMR', isActive: true, currentPublishedVersionId: 10 }
const quick = { ...published, pipelineCode: 'QUICK_HIRING', currentPublishedVersionId: 20 }
const mapping = { clientId: 55, stageConfigurationId: 17, templateId: 82, templateName: 'ICMR contract', layout: true }

async function picker(pipelines, options = {}) {
  const reads = [], saves = [], slots = [], defaults = []
  const stage = { id: 5, isActive: true, stageType: 'Offer', cardScope: 'Application', stageCode: 'DECISION_AND_OFFER', offerConfiguration: { id: 17, offerTemplateId: 81 } }
  const version = { configurationHash: 'original', stages: [{ ...stage, id: 4, cardScope: 'Position', stageCode: 'OFFER' }, stage] }
  const template = { id: 82, clientId: 55, templateType: 'Offer Letter', isActive: true, templateName: 'ICMR contract', bodyTemplate: layout.documentLayoutMarker }
  const library = [template, { ...template, id: 81, templateName: 'Default', bodyTemplate: 'Text' }, { ...template, clientId: 70, id: 99 }]
  let cursor, selected
  const { default: Picker } = load('components/recruitment-q/RecruitmentQOfferTemplate.tsx', {
    react: {
      useState(initial) { const i = cursor++; if (!(i in slots)) slots[i] = initial; return [slots[i], value => { slots[i] = value }] },
      useRef(initial) { return slots[cursor++] ??= { current: initial } },
      useEffect(fn, deps) { const i = cursor++; if (!slots[i] || deps.some((v, k) => v !== slots[i][k])) fn(); slots[i] = deps },
    },
    '../../utils/recruitmentDocumentLayout': layout,
    '../../services/settingsService': { getRecruitmentHiringTemplates: async () => ({ ok: true, data: pipelines.length ? library : [] }) },
    '../../services/apiClient': { getJsonResult: async url => {
      reads.push(url)
      return { ok: !options.failRead, data: url.endsWith('/pipelines?clientId=55') ? pipelines : version }
    } },
    '../../services/recruitmentOrchestrationService': { ensureRecruitmentHiringDefaults: async (clientId, signal) => {
      defaults.push(clientId)
      assert.equal(signal.aborted, false)
      if (options.failSetup) return { ok: false, error: 'Setup busy' }
      pipelines = [options.concurrent ?? quick]
      return { ok: true, data: { created: !options.concurrent } }
    }, saveRecruitmentPipelineConfiguration: async request => {
      saves.push(request)
      return { ok: true, data: { definition: request.definition, version: request.configuration } }
    } },
  })
  const render = () => {
    cursor = 0
    return Picker({ clientId: 55, refreshKey: 0, onMapping: value => { selected = value } }).props.children[0].props.menu
  }
  render()
  await setImmediate()
  return { menu: render(), render, reads, saves, defaults, selected: () => selected }
}

test('a client without recruitment setup gets its Offer stage and template on the first visit', async () => {
  const ui = await picker([])
  assert.deepEqual(ui.defaults, [55])
  assert.deepEqual(ui.menu.selectedKeys, ['81'])
  assert.equal(ui.menu.items.find(item => item.key === 'add').disabled, false)
  assert.equal(ui.reads.at(-1), '/api/recruitment-orchestration/pipeline-versions/20')
  assert.equal(ui.saves.length, 0)
  ui.menu.onClick({ key: '82' })
  await setImmediate()
  assert.deepEqual(ui.render().selectedKeys, ['82'])
  assert.deepEqual(ui.selected(), mapping)
})

test('a concurrent custom setup wins and an inactive, draft or ambiguous setup is preserved', async () => {
  const ui = await picker([], { concurrent: published })
  assert.equal(ui.reads.at(-1), '/api/recruitment-orchestration/pipeline-versions/10')
  for (const rows of [[{ ...quick, isActive: false }], [{ ...quick, currentPublishedVersionId: null }],
    [published, { ...published, pipelineCode: 'OTHER' }], [{ ...quick, clientId: 70 }]]) {
    const retained = await picker(rows)
    assert.deepEqual(retained.defaults, [])
    assert.equal(retained.menu.items.find(item => item.key === 'add').disabled, true)
  }
  assert.deepEqual((await picker([], { failRead: true })).defaults, [])
})

test('a failed first setup is retryable from the same menu', async () => {
  const options = { failSetup: true }
  const ui = await picker([], options)
  assert.equal(ui.menu.items.find(item => item.key === 'error').label, 'Setup busy')
  options.failSetup = false
  ui.menu.onClick({ key: 'retry' })
  ui.render()
  await setImmediate()
  assert.equal(ui.render().items.find(item => item.key === 'add').disabled, false)
})

test('ICMR maps its single custom candidate Offer stage, excluding other clients and position stages', async () => {
  const ui = await picker([{ ...quick, clientId: 70 }, { ...quick, isActive: false }, published])
  assert.equal(ui.reads.at(-1), '/api/recruitment-orchestration/pipeline-versions/10')
  assert.equal(ui.menu.items.some(item => item.key === '99'), false)
  ui.menu.onClick({ key: '82' })
  await setImmediate()
  assert.deepEqual(ui.render().selectedKeys, ['82'])
  assert.deepEqual(ui.selected(), mapping)
  assert.equal(ui.saves.length, 1)
  assert.equal(ui.saves[0].expectedConfigurationHash, 'original')
  assert.deepEqual(ui.saves[0].configuration.stages.map(s => s.offerConfiguration.offerTemplateId), [81, 82])
})

test('a published Quick Hiring pipeline still takes priority over another active pipeline', async () => {
  const ui = await picker([published, quick])
  assert.equal(ui.reads.at(-1), '/api/recruitment-orchestration/pipeline-versions/20')
  assert.deepEqual(ui.menu.selectedKeys, ['81'])
  assert.equal(ui.saves.length, 0)
})

test('selected template preview reads a fresh draft for each source and preserves both sent copies', async () => {
  const { selectedTemplatePreview } = load('components/recruitment-q/RecruitmentQOffer.tsx', {
    react: { lazy: () => null }, '../RecruitmentOfferCtc': { approvedCtcColumn: () => null },
  }, 'exports.selectedTemplatePreview = selectedTemplatePreview')
  const reads = []
  const { readOfferPdf } = load('components/OfferLetterPreview.tsx', {
    '../services/apiClient': { apiRequest: async (url, options) => {
      reads.push([url, options.method ?? 'GET', options.cache])
      return new Response('%PDF-1.7')
    } },
  }, 'exports.readOfferPdf = readOfferPdf')
  const native = { clientId: 55, sourceId: 9, lastSentOfferDocumentPublicId: 'sent', offerLetterAttachmentPublicId: 'saved' }
  const roster = { clientId: 55, sourceId: 9, rosterOffer: { lastSentOfferReleaseId: 24, offerWasSent: true } }
  const before = structuredClone([native, roster])
  for (const row of [native, roster]) {
    assert.equal(selectedTemplatePreview(row, { ...mapping, clientId: 70 }), undefined)
    const templatePreviewPath = selectedTemplatePreview(row, mapping)
    await readOfferPdf({ templatePreviewPath, publicId: row.lastSentOfferDocumentPublicId }, new AbortController().signal, 1000)
  }
  assert.deepEqual(reads, [
    ['/api/recruitment/quick/offers/9/preview-pdf?clientId=55&templateId=82', 'GET', 'no-store'],
    ['/api/recruitment/document-roster/rows/9/preview-pdf?clientId=55&templateId=82', 'GET', 'no-store'],
  ])
  assert.deepEqual([native, roster], before)
})

const lists = load('utils/recruitmentOfferLists.ts')
const current = { clientId: 70, id: 9, status: 'Pending Candidate', offerNumber: 'OFF-9',
  candidateName: 'Synthetic candidate', offerLetterAttachmentPublicId: 'corrected', lastSentOfferDocumentPublicId: 'original' }
const nativePath = '/api/recruitment/offers/current/Offer/9/pdf?clientId=70'
const rosterPath = '/api/recruitment/offers/current/Roster/9/pdf?clientId=70'
const previewModule = apiRequest => load('components/OfferLetterPreview.tsx', {
  '../utils/recruitmentOfferLists': lists,
  '../utils/httpErrorMessage': load('utils/httpErrorMessage.ts'),
  '../services/recruitmentDocumentService': load('services/recruitmentDocumentService.ts'),
  '../services/apiClient': { apiRequest },
}, 'exports.readOfferPdf = readOfferPdf')

test('issued offer preview and download read the same current PDF, keeping sent history separate', async () => {
  const calls = []
  const { NativeOfferPreview, readOfferPdf } = previewModule(async (url, options) => {
    calls.push([url, options.method ?? 'GET', options.cache])
    return new Response('%PDF-1.7 template')
  })
  for (const status of ['Pending Candidate', 'Released', 'Accepted', 'Negotiation', 'Expired', 'Rejected']) {
    const [view, sent] = NativeOfferPreview({ row: { ...current, status } }).props.children
    assert.equal(view.props.issuedPath, nativePath)
    assert.equal(view.props.publicId, undefined)
    assert.equal(view.props.downloadInPreview, true)
    assert.equal(Boolean(sent), false)
  }
  const [view, sent] = NativeOfferPreview({ row: current, showSent: true }).props.children
  assert.equal(sent.props.label, 'View sent offer')
  assert.equal(sent.props.publicId, 'original')
  const pdf = await readOfferPdf(view.props, new AbortController().signal, 1000)
  assert.equal(await pdf.text(), '%PDF-1.7 template')
  assert.equal(pdf.type, 'application/pdf')
  assert.deepEqual(calls, [[nativePath, 'GET', 'no-store']])
})

test('a failed current read never falls back to a sent attachment or a template draft', async () => {
  const calls = []
  const { readOfferPdf } = previewModule(async url => { calls.push(url); return new Response('', { status: 404 }) })
  await assert.rejects(readOfferPdf({ issuedPath: nativePath, publicId: 'original', templatePreviewPath: 'draft' },
    new AbortController().signal, 1000), /could not open the current offer/i)
  assert.deepEqual(calls, [nativePath])
})

test('drafts and withdrawn offers stay out of the current endpoint', () => {
  const { NativeOfferPreview } = previewModule()
  for (const status of ['Draft', 'Pending Approval', 'Approved']) {
    const view = NativeOfferPreview({ row: { ...current, status } })
    assert.equal(view.props.issuedPath, undefined)
    assert.equal(view.props.publicId, 'corrected')
  }
  const history = NativeOfferPreview({ row: { ...current, status: 'Withdrawn' } })
  assert.equal(history.props.publicId, 'original')
  assert.equal(history.props.label, 'View sent offer')
  assert.equal(lists.issuedOfferPdfPath({ ...current, offerLetterAttachmentPublicId: null }), undefined)
})

test('roster release with the same numeric ID uses the roster endpoint and retains draft permissions', () => {
  const { RosterOfferPreview } = previewModule()
  const row = { id: 9, clientId: 70, releasedAt: '2026-01-01', lastSentOfferReleaseId: 24, documentIssues: [] }
  const [view, sent] = RosterOfferPreview({ row, canIssue: true, sentOnly: true }).props.children
  assert.equal(view.props.issuedPath, rosterPath)
  assert.equal(view.props.downloadInPreview, true)
  assert.equal(sent.props.rosterPreviewPath, '/api/recruitment/document-roster/rows/9/released-pdf?clientId=70&releaseId=24')
  const draft = RosterOfferPreview({ row, canIssue: false })
  assert.equal(draft.props.issuedPath, undefined)
  assert.match(draft.props.rosterPreviewPath, /\/draft\?clientId=70/)
})

test('Quick Hiring never overrides a different active pipeline on a draft', () => {
  const { offerMapping, selectedTemplatePreview } = load('components/recruitment-q/RecruitmentQOffer.tsx', {
    react: { lazy: () => null }, '../RecruitmentOfferCtc': { approvedCtcColumn: () => null },
  }, 'exports.offerMapping = offerMapping; exports.selectedTemplatePreview = selectedTemplatePreview')
  const other = { id: 19, clientId: 55, status: 'Draft', stageOfferConfigurationId: 27 }
  assert.equal(offerMapping(other, mapping), undefined)
  assert.equal(selectedTemplatePreview({ clientId: 55, sourceId: 19, nativeOffer: other }, mapping), undefined)
  assert.equal(offerMapping({ ...other, stageOfferConfigurationId: 17 }, mapping), mapping)
})

test('the Q Mode letter badge prioritizes the issued document even with a different template selected', () => {
  const { OfferBadgeDetails } = load('components/recruitment-q/RecruitmentQOffer.tsx', {
    '../../utils/offerAcceptance': load('utils/offerAcceptance.ts'),
    react: { lazy: () => null }, '../RecruitmentOfferCtc': { approvedCtcColumn: () => null },
    '../RecruitmentOfferEmailStatus': { offerEmailState: () => 'Sent' },
    '../../utils/recruitmentOfferLists': lists,
  }, 'exports.OfferBadgeDetails = OfferBadgeDetails')
  const roster = { id: 9, clientId: 70, values: {}, lastSentOfferReleaseId: 24, releasedAt: '2026-01-01' }
  const rows = lists.allRecruitmentOffers([current, { ...current, id: 10, status: 'Draft' }], [], 70, [roster])
  const view = row => {
    const drawer = OfferBadgeDetails({ row, kind: 'Letter', templateMapping: { ...mapping, clientId: 70 }, canIssue: true })
    return drawer.props.children.find(child => child?.props?.className === 'recruitment-q-offer-badge-letter').props.children
  }
  assert.equal(view(rows[0]).props.issuedPath, nativePath)
  assert.equal(view(rows[2]).props.issuedPath, rosterPath)
  assert.equal(view(rows[1]).props.children[1].props.templatePreviewPath, '/api/recruitment/quick/offers/10/preview-pdf?clientId=70&templateId=82')
})

test('candidate document and action links keep the scoped URL and enable direct download', () => {
  const offer = { ...current, documentUrl: '/synthetic/offer.pdf', proposedJoiningDate: '2026-01-01' }
  const joiningHeaders = { 'X-Joining': 'synthetic' }
  const { CandidateOfferReview } = load('pages/PublicCandidateDocumentsPage.tsx', {}, 'exports.CandidateOfferReview = CandidateOfferReview')
  const { OfferSummary } = load('pages/PublicCandidateActionPage.tsx', {}, 'exports.OfferSummary = OfferSummary')
  const docs = CandidateOfferReview({ offer, joiningHeaders }).props.children.at(-1)
  const action = OfferSummary({ context: { offer } }).props.children.at(-1)
  for (const preview of [docs, action]) {
    assert.equal(preview.props.documentUrl, offer.documentUrl)
    assert.equal(preview.props.downloadInPreview, true)
    assert.equal(preview.props.issuedPath, undefined)
  }
  assert.equal(docs.props.requestHeaders, joiningHeaders)
})
