import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import ts from 'typescript'
import { hooksRuntime } from './hooks-runtime.mjs'

const source = ts.transpileModule(readFileSync(new URL('../src/shared/SupportCall.tsx', import.meta.url), 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
}).outputText
const require = createRequire(import.meta.url)
const walk = node => Array.isArray(node) ? node.flatMap(walk) : node?.props ? [node, ...walk(node.props.children)] : []
const base = '/api/communications/admin-calls'
const invite = { id: 'call-1', direct: true, ticketNumber: 'Colleague', state: 'ringing' }
const relayName = 'devsetu-websocket'

function portal(incoming) {
  const runtime = hooksRuntime()
  const paths = []
  const mocks = {
    react: { ...runtime.hooks, createContext: () => ({ Provider: 'AdminProvider' }) },
    'react-dom': { createPortal: child => child }, 'react/jsx-runtime': require('react/jsx-runtime'),
    '@ant-design/icons': {}, './RelayVoice': { RelayVoice: 'RelayVoice', relayName },
    antd: { Modal: 'Modal', Button: 'Button', message: { info() {}, error: assert.fail } },
  }
  const exports = {}
  const browser = { ...runtime.clock, addEventListener() {}, removeEventListener() {}, isSecureContext: true, setInterval() {}, clearInterval() {} }
  new Function('exports', 'require', 'window', 'navigator', 'document', 'Audio', source)(exports, name => mocks[name] || {},
    browser, { mediaDevices: { getUserMedia() {} } }, { body: {} }, class { async play() {} pause() {} })
  const request = async path => {
    paths.push(path)
    const call = { ...invite, incoming }
    const grant = { transport: relayName, url: 'wss://example.invalid', ticket: 'fresh' }
    const result = path === base + '/calls' ? (incoming ? call : { state: 'idle' })
      : path.endsWith('/calls') ? call : { ...call, state: 'connected', grant }
    return { ok: true, status: 200, json: async () => result }
  }
  const render = () => walk(runtime.render(() => exports.SupportCall({ request, children: 'portal' })))
  const settle = async () => {
    for (let i = 0; i < 4; i++) { await new Promise(resolve => setImmediate(resolve)); render() }
    return render()
  }
  return { render, settle, paths, close: runtime.close }
}

test('decline uses the direct call endpoint even after the popup clears', async () => {
  const app = portal(true)
  try {
    app.render()
    const incoming = await app.settle()
    incoming.find(node => node.props.children === 'Decline').props.onClick()
    assert.equal(app.paths.at(-1), base + '/calls/call-1/decline')
  } finally { app.close() }
})

test('admin directory polling preserves the ESS employee and ticket call routes', async () => {
  for (const [target, suffix] of [[{ employeeId: 12, clientId: 5 }, '/employees/12/calls?clientId=5'], [{ ticketId: 34 }, '/34/calls']]) {
    const app = portal(false)
    try {
      app.render()
      const initial = await app.settle()
      await initial.find(node => node.type === 'AdminProvider').props.value.start(target)
      assert.equal(app.paths.at(-1), '/api/communications/frevoone-support' + suffix)
    } finally { app.close() }
  }
})

for (const incoming of [true, false]) test(`direct admin ${incoming ? 'receiver' : 'caller'} can connect, minimize, renew media and end`, async () => {
  const app = portal(incoming)
  try {
    app.render()
    const initial = await app.settle()
    if (incoming) initial.find(node => node.props.children === 'Accept').props.onClick()
    else await initial.find(node => node.type === 'AdminProvider').props.value.start({ adminId: 9, employee: 'Colleague' })
    const connected = await app.settle()
    assert.ok(app.paths.includes(incoming ? base + '/calls/call-1/accept' : base + '/users/9/calls'))
    assert.equal(app.paths.includes(base + '/calls/call-1/status'), !incoming)
    const modal = connected.find(node => node.type === 'Modal')
    walk(modal.props.title).find(node => node.props['aria-label'] === 'Minimize call').props.onClick()
    const minimized = app.render()
    assert.equal(minimized.find(node => node.type === 'Modal').props.open, false)
    const media = minimized.find(node => node.type === 'RelayVoice')
    assert.equal(await media.props.requestTicket(new AbortController().signal), 'fresh')
    assert.equal(app.paths.at(-1), base + '/calls/call-1/ticket')
    minimized.find(node => node.props.restore).props.restore()
    assert.ok(app.render().find(node => node.type === 'Modal').props.open)
    media.props.onEnd()
    assert.equal(app.paths.at(-1), base + '/calls/call-1/end')
    assert.ok(app.paths.every(path => path.startsWith(base + '/')))
  } finally { app.close() }
})
