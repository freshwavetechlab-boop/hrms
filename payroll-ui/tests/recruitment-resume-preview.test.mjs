import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import ts from 'typescript'
import * as jsx from 'react/jsx-runtime'

function load(file, modules) {
  const source = readFileSync(new URL('../src/' + file, import.meta.url), 'utf8')
  const { outputText } = ts.transpileModule(source, {
    fileName: file,
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
  })
  const result = {}
  new Function('exports', 'require', outputText)(result, name => modules[name] ?? {})
  return result
}

function viewer(api) {
  const service = load('services/attachmentService.ts', { './apiClient': api })
  return load('components/RecruitmentResumeFilePreview.tsx', {
    '../services/apiClient': api, '../services/attachmentService': service,
  })
}

test('both preview entry points request a client-scoped ticket for the exact resume being viewed', async () => {
  const requests = []
  const api = {
    postJson: async (path, body, _, options) => {
      requests.push([path, body.purpose, options.headers['X-Client-Id']])
      return { ok: true, data: { url: '/api/public/attachments/content?token=sample' } }
    },
    apiRequest: async (url, options) => {
      requests.push([url, options.headers['X-Client-Id']])
      return new Response('%PDF-1.7', { headers: { 'Content-Type': 'application/pdf' } })
    },
  }
  const preview = viewer(api)
  const modules = {
    'react/jsx-runtime': jsx, react: { useState: value => [value, () => {}], useEffect: fn => fn(), useEffectEvent: fn => fn },
    '../services/apiClient': api, './RecruitmentResumeFilePreview': preview, '../RecruitmentResumeFilePreview': preview,
    '../../utils/recruitmentExperience': { formatExperienceEquivalent: () => '' },
  }
  const drawer = load('components/RecruitmentResumeDrawer.tsx', modules).default
  const comparison = load('components/recruitment-q/RecruitmentQAtsComparison.tsx', modules).default
  const row = { clientId: 42, resumeId: 2, candidateName: 'Example', resumeAttachmentPublicId: 'current' }
  drawer({ row })
  await new Promise(resolve => setImmediate(resolve))
  const screen = comparison({ row, application: { resumeId: 2 }, canPreviewResume: true,
    resumes: [{ id: 1, attachmentPublicId: 'scored' }], score: { resumeId: 1, components: [{ id: 1 }] } })
  const pane = screen.props.children.find(child => typeof child.type === 'function')
  pane.type(pane.props)
  await new Promise(resolve => setImmediate(resolve))
  assert.deepEqual(requests, ['current', 'scored'].flatMap(id => [
    [`/api/attachments/${id}/access-ticket`, 'Preview', '42'],
    ['/api/public/attachments/content?token=sample', '42'],
  ]))
})

test('recovered text stays labelled as text even when the original filename was a PDF', async () => {
  const { readRecruitmentResumeFile, resumeDownloadLabel } = viewer({})
  const response = new Response('RECOVERED RESUME TEXT - ORIGINAL FILE UNAVAILABLE\nExample')
  const file = await readRecruitmentResumeFile(response, 'example.pdf')
  assert.equal(file.format, 'text')
  assert.equal(file.name, 'example.recovered.txt')
  assert.equal(resumeDownloadLabel(file), 'Download recovered text')
})
