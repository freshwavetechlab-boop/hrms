import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import ts from 'typescript'

test('support alerts count unanswered threads, notify once per new arrival, and refresh after reply', async () => {
  const source = readFileSync(new URL('../src/services/frevoOneSupportService.ts', import.meta.url), 'utf8')
  const code = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText
  const window = new EventTarget()
  let tick, next = { awaitingReply: 110, latestMessageId: 501 }
  window.setInterval = callback => { tick = callback; return 1 }
  window.clearInterval = () => { tick = null }
  const client = {
    getJsonResult: async path => {
      assert.equal(path, '/api/communications/frevoone-support/alerts')
      return next ? { ok: true, data: next } : { ok: false, status: 403 }
    },
    postJson: async () => ({ ok: true, data: { id: 505 } }),
  }
  const service = {}
  new Function('exports', 'require', 'window', code)(service, () => client, window)
  const counts = [], sounds = []
  const stop = service.watchSupportAlerts(n => counts.push(n), id => sounds.push(id))
  await Promise.resolve()
  assert.deepEqual(counts, [110])
  assert.deepEqual(sounds, [])
  next = { awaitingReply: 110, latestMessageId: 502 }
  await tick()
  await tick()
  assert.deepEqual(sounds, [502])
  next = { awaitingReply: 109, latestMessageId: 490 }
  await service.replyToSupportTicket(42, 'Test reply', 'nonce')
  assert.equal(counts.at(-1), 109)
  next = { awaitingReply: 110, latestMessageId: 507 }
  await tick()
  assert.deepEqual(sounds, [502, 507])
  next = null
  await tick()
  assert.equal(counts.at(-1), 0)
  stop()
  assert.equal(tick, null)
})
