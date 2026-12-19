import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import ts from 'typescript'

function load(file, imports = {}) {
  const exports = {}, source = readFileSync(new URL('../src/' + file + '.ts', import.meta.url), 'utf8')
  new Function('exports', 'require', ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText)(exports, path => imports[path])
  return exports
}
const { validateCandidateDocuments: validate, validateDocumentFiles, candidateDocumentMetadata, documentAccept } = load('utils/candidateDocumentUpload')
const document = { id: 'syn-proof', label: 'Identity proof', required: true, minimumFileCount: 1, maximumFileCount: 2, maximumFileSizeBytes: 10000, allowedExtensions: ['pdf', '.jpg'], requiresDocumentNumber: true, requiresIssueDate: false, requiresExpiryDate: false }
const selected = () => ({ files: [{ name: 'synthetic.PDF', size: 9000 }], documentNumber: 'SYN-001', issueDate: '', expiryDate: '' })

function loadComponent(path, imports = {}) {
  const source = readFileSync(new URL('../src/' + path + '.tsx', import.meta.url), 'utf8')
  const code = ts.transpileModule(source, { compilerOptions: {
    module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX,
  } }).outputText
  const components = {}, require = createRequire(import.meta.url)
  new Function('exports', 'require', code)(components, name => imports[name] ??
    (name === '../utils/candidateDocumentUpload' ? load('utils/candidateDocumentUpload') : name.startsWith('.') ? {} : require(name)))
  return components
}

test('superadmin can correct a saved text value as a date while acceptance stays with the candidate', () => {
  const fields = loadComponent('components/CandidateDocumentFields')
  const saved = loadComponent('components/SubmittedJoiningDocuments', { './CandidateDocumentFields': fields })
  const Page = loadComponent('pages/PublicCandidateDocumentsPage', {
    '../components/CandidateDocumentFields': fields, '../components/SubmittedJoiningDocuments': saved,
    '../utils/offerAcceptance': { offerDateTime: () => '' },
  }).default
  const proof = { ...document, documentInputType: 'Date', documentNumberLabel: 'Date of birth', collectsDocumentNumber: true,
    documentNumber: 'PREVIOUS-REF', submittedFiles: [{ publicId: 'test', fileName: 'proof.pdf', size: 1000 }] }
  const render = (status, offerStatus) => renderToStaticMarkup(createElement(Page, { admin: { request: {
    status: 'Completed', candidateEmail: 'test@example.invalid', documents: [proof],
    offerReview: { status, offer: { id: 1, status: offerStatus } },
  } } }))
  for (const status of ['Issued', 'Pending Candidate']) {
    const html = render('Documents', status)
    const date = html.match(/<input[^>]*type="date"[^>]*>/)?.[0]
    assert.ok(date)
    assert.doesNotMatch(date, /readonly|disabled/i)
    assert.match(html, /previous value was saved as text/i)
    assert.match(html, /Submit documents/)
    assert.doesNotMatch(html, /Accept offer|type="file"/i)
  }
  assert.doesNotMatch(render('Completed', 'Accepted'), /Submit documents|type="date"/)
  assert.equal(validate([proof], 'test@example.invalid', {}, true, true), 'Please enter the date of birth.')
  const correction = { [proof.id]: { ...selected(), files: [], documentNumber: '2024-02-29', previousDocumentNumber: 'PREVIOUS-REF' } }
  assert.equal(validate([proof], 'test@example.invalid', correction, true, true), '')
  assert.deepEqual(JSON.parse(JSON.stringify(candidateDocumentMetadata([proof], correction, true))),
    [{ id: proof.id, documentNumber: '2024-02-29', previousDocumentNumber: 'PREVIOUS-REF' }])
})

test('a saved file counts toward the minimum and only the missing files are submitted', () => {
  const proof = { ...document, minimumFileCount: 2, maximumFileCount: 2, collectsDocumentNumber: true, documentNumber: 'PREVIOUS-REF',
    submittedFiles: [{ publicId: 'test', fileName: 'proof.pdf', size: 1000 }] }
  assert.equal(validate([proof], 'test@example.invalid', {}, true), 'Upload 1 more file for Identity proof.')
  const supplement = { [proof.id]: { ...selected(), documentNumber: '' } }
  assert.equal(validate([proof], 'test@example.invalid', supplement, true), '')
  assert.equal(candidateDocumentMetadata([proof], supplement)[0].documentNumber, 'PREVIOUS-REF')
  supplement[proof.id].files.push(...selected().files)
  assert.match(validate([proof], 'test@example.invalid', supplement, true), /choose up to 1 file/)
  assert.match(validate([{ ...proof, minimumFileCount: 1 }], 'test@example.invalid', supplement, true), /choose up to 0 files/)
})

test('file and number requirements are independent on new and previously uploaded documents', () => {
  const components = loadComponent('components/CandidateDocumentFields')
  for (const submittedFiles of [undefined, [{ publicId: 'test', fileName: 'proof.pdf' }]]) {
    const doc = { ...document, submittedFiles, requiresDocumentNumber: false, collectsDocumentNumber: true }
    const heading = () => renderToStaticMarkup(components.CandidateDocumentTitle({ doc }))
    const fields = () => renderToStaticMarkup(components.CandidateDocumentFields({ doc, readOnly: true }))
    assert.match(heading(), /candidate-document-star/)
    assert.match(fields(), /aria-required="false"/)
    doc.required = false
    doc.minimumFileCount = 0
    doc.requiresDocumentNumber = true
    assert.doesNotMatch(heading(), /candidate-document-star/)
    assert.match(fields(), /aria-required="true"/)
    assert.match(fields(), /type="text"/)
    doc.documentInputType = 'Number'
    assert.match(fields(), /inputMode="numeric"/i)
    doc.documentInputType = 'Date'
    assert.match(fields(), /type="date"/)
    doc.requiresDocumentNumber = doc.collectsDocumentNumber = false
    assert.equal(fields(), '')
  }
})

test('candidate must enter email, required documents and only configured metadata', () => {
  assert.match(validate([document], '', {}), /email address/)
  assert.match(validate([document], 'synthetic@example.invalid', {}), /Identity proof/)
  assert.match(validate([document], 'synthetic@example.invalid', { [document.id]: { ...selected(), documentNumber: '' } }), /document number/)
  assert.equal(validate([document], 'synthetic@example.invalid', { [document.id]: selected() }), '')
  assert.match(validate([{ ...document, required: false, minimumFileCount: 0 }], 'synthetic@example.invalid', {}), /at least one document/)
})

test('optional documents can be omitted, with no number or dates required until a file is selected', () => {
  const optional = { ...document, id: 'optional', label: 'Optional proof', required: false, minimumFileCount: 0, requiresIssueDate: true, requiresExpiryDate: true }
  assert.equal(validate([document, optional], 'synthetic@example.invalid', { [document.id]: selected() }), '')
  assert.match(validate([optional], 'synthetic@example.invalid', { [optional.id]: { ...selected(), files: [], documentNumber: '', issueDate: '', expiryDate: '' } }), /at least one document/)
  assert.match(validate([optional], 'synthetic@example.invalid', { [optional.id]: { ...selected(), documentNumber: '' } }), /document number/)
})

test('accepting an offer can skip optional uploads but still checks required files and typed fields', () => {
  const email = 'synthetic@example.invalid'
  const rule = { ...document, documentInputType: 'Number' }
  const values = { [rule.id]: selected() }
  assert.equal(validate([{ ...rule, required: false, minimumFileCount: 0 }], email, {}, true), '')
  assert.match(validate([rule], email, {}, true), /Identity proof/)
  assert.match(validate([rule], email, values, true), /digits only/)
  values[rule.id].documentNumber = '001234'
  assert.equal(validate([rule], email, values, true), '')
  assert.equal(candidateDocumentMetadata([rule], values)[0].documentNumber, '001234')
})

test('aggregate file count and bytes allow exact boundaries and reject excess before upload', () => {
  const limit = 100 * 1024 * 1024
  const rule = { ...document, requiresDocumentNumber: false, maximumFileCount: 65, maximumFileSizeBytes: limit + 1 }
  const files = count => Array.from({ length: count }, (_, index) => ({ name: `proof-${index}.pdf`, size: 1 }))
  assert.equal(validate([rule], 'synthetic@example.invalid', { [rule.id]: { ...selected(), files: files(64) } }), '')
  assert.match(validate([rule], 'synthetic@example.invalid', { [rule.id]: { ...selected(), files: files(65) } }), /up to 64 files in total/)
  assert.equal(validate([rule], 'synthetic@example.invalid', { [rule.id]: { ...selected(), files: [{ name: 'proof.pdf', size: limit }] } }), '')
  const other = { ...rule, id: 'other' }
  const selections = { [rule.id]: { ...selected(), files: [{ name: 'proof.pdf', size: limit }] }, [other.id]: { ...selected(), files: [{ name: 'other.pdf', size: 1 }] } }
  assert.match(validate([rule, other], 'synthetic@example.invalid', selections), /combined size.*100 MB/)
  assert.equal(selections[rule.id].files[0].size, limit, 'validation keeps selected files available for correction')
})

test('document numbers match the 180-character server boundary', () => {
  assert.equal(validate([document], 'synthetic@example.invalid', { [document.id]: { ...selected(), documentNumber: 'A'.repeat(180) } }), '')
  assert.match(validate([document], 'synthetic@example.invalid', { [document.id]: { ...selected(), documentNumber: 'A'.repeat(181) } }), /180 characters or fewer/)
})

test('file limits and allowed types are checked without losing any selected file', () => {
  const files = selected().files
  assert.equal(validateDocumentFiles(document, files), '')
  assert.equal(documentAccept(document), '.pdf,.jpg')
  assert.match(validateDocumentFiles(document, [{ name: 'synthetic.pdf', size: 0 }]), /empty/)
  assert.match(validateDocumentFiles(document, [{ name: 'synthetic.exe', size: 100 }]), /use .pdf, .jpg/)
  assert.match(validateDocumentFiles(document, [{ name: 'synthetic.pdf', size: 10001 }]), /no larger/)
  assert.match(validateDocumentFiles(document, [...files, ...files, ...files]), /up to 2/)
  assert.deepEqual(files, [{ name: 'synthetic.PDF', size: 9000 }])
})

test('required dates and ordered issue/expiry dates remain explicit candidate inputs', () => {
  const rule = { ...document, requiresIssueDate: true, requiresExpiryDate: true }
  assert.match(validate([rule], 'synthetic@example.invalid', { [rule.id]: selected() }), /issue date/)
  assert.match(validate([rule], 'synthetic@example.invalid', { [rule.id]: { ...selected(), issueDate: '2026-01-02', expiryDate: '2026-01-01' } }), /cannot be before/)
  assert.equal(validate([rule], 'synthetic@example.invalid', { [rule.id]: { ...selected(), issueDate: '2026-01-01', expiryDate: '2027-01-01' } }), '')
})

test('metadata includes only selected known requirements and never adds a login or client', () => {
  const metadata = candidateDocumentMetadata([document], { [document.id]: selected(), unknown: selected() })
  assert.deepEqual(metadata, [{ id: document.id, documentNumber: 'SYN-001', issueDate: undefined, expiryDate: undefined, bankIfsc: undefined }])
  assert.deepEqual(JSON.parse(JSON.stringify(metadata)), [{ id: document.id, documentNumber: 'SYN-001' }])
  assert.deepEqual(candidateDocumentMetadata([document], {}), [])
})

test('public GET and one final multipart POST do not send credentials or authentication headers', async () => {
  const service = load('services/publicCandidateDocumentService', { './apiClient': { apiUrl: path => 'https://example.invalid' + path } })
  const originalFetch = globalThis.fetch, originalWindow = globalThis.window
  const requests = []
  globalThis.window = { setTimeout, clearTimeout }
  globalThis.fetch = async (url, options) => { requests.push({ url, options }); return new Response(JSON.stringify({ status: 'Completed', alreadySubmitted: true, message: 'Already submitted', documents: [] }), { status: 200 }) }
  try {
    const loaded = await service.getCandidateDocumentRequest('synthetic/link')
    assert.equal(loaded.data.status, 'Completed')
    const file = new File(['synthetic document'], 'synthetic.pdf', { type: 'application/pdf' })
    const saved = await service.submitCandidateDocuments('synthetic/link', ' synthetic@example.invalid ', [{ id: document.id, documentNumber: 'SYN-001' }], { [document.id]: [file] })
    assert.equal(saved.data.alreadySubmitted, true)
    for (const request of requests) {
      assert.match(request.url, /\/api\/public\/recruitment\/document-requests\/synthetic%2Flink$/)
      assert.equal(request.options.credentials, 'omit'); assert.equal(request.options.referrerPolicy, 'no-referrer'); assert.equal(request.options.cache, 'no-store')
      assert.deepEqual(request.options.headers, { Accept: 'application/json' })
    }
    const body = requests[1].options.body
    assert.equal(body.get('email'), 'synthetic@example.invalid')
    assert.equal(body.get(`files-${document.id}`).name, 'synthetic.pdf')
    assert.deepEqual(JSON.parse(body.get('metadata')), { documents: [{ id: document.id, documentNumber: 'SYN-001' }] })
    assert.deepEqual([...body.keys()].sort(), ['email', `files-${document.id}`, 'metadata'].sort())
  } finally { globalThis.fetch = originalFetch; globalThis.window = originalWindow }
})
