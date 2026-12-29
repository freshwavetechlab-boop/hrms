import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import vm from 'node:vm'
import ts from 'typescript'

const code = ts.transpileModule(readFileSync(new URL('../src/services/interviewCall.ts', import.meta.url), 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText
const sandbox = vm.createContext({ exports: {}, TextDecoder, URL })
vm.runInContext(code, sandbox)
const { roomReady, interviewRoomOptions, readPacket, packetTopic, connectionIssue, initials } = sandbox.exports
const encode = data => new TextEncoder().encode(JSON.stringify(data))

test('the LiveKit proxy uses compact signaling for panel and candidate joins without changing other servers', () => {
  for (const base of ['wss://host.test/LiveKit', 'wss://host.test/LiveKit/', 'wss://host.test/tools/livekit']) {
    assert.deepEqual({ ...interviewRoomOptions(base) }, { adaptiveStream: true, dynacast: true, singlePeerConnection: false })
  }
  for (const base of ['wss://host.test', 'wss://host.test/', 'wss://host.test/service?path=/LiveKit', 'invalid']) {
    assert.deepEqual({ ...interviewRoomOptions(base) }, { adaptiveStream: true, dynacast: true })
  }
})

test('admission needs a live, consented session and a ready media room', () => {
  const ready = { status: 'Live', consentAtUtc: '2026-12-01T13:40:00Z', mediaState: 'Ready' }
  assert.equal(roomReady(ready), true)
  for (const change of [{status:'Waiting'}, {status:'Completed'}, {consentAtUtc:null}, {mediaState:'Starting'}, {mediaState:'Closing'}, {mediaState:'Closed'}]) {
    assert.equal(roomReady({...ready, ...change}), false)
  }
  assert.equal(roomReady(null), false)
})

test('rejoin disappears when the deadline or room state changes after hang-up', () => {
  const { canRejoinInterview } = sandbox.exports
  const room = { status: 'Live', consentAtUtc: '2026-12-01T13:40:00Z', mediaState: 'Ready', joinUntilUtc: '2026-12-01T14:10:00Z' }
  const end = Date.parse(room.joinUntilUtc)
  assert.equal(canRejoinInterview(room, end - 1), true)
  assert.equal(canRejoinInterview(room, end), false)
  for (const change of [{status:'Completed'}, {status:'Cancelled'}, {mediaState:'Closing'}, {mediaState:'Closed'},
    {joinUntilUtc:null}, {joinUntilUtc:undefined}, {joinUntilUtc:'invalid'}, {consentAtUtc:null}])
    assert.equal(canRejoinInterview({...room, ...change}, end - 1), false)
})

test('chat ignores sender claims and rejects other topics, malformed and oversized packets', () => {
  const data = encode({kind:'chat', text:'  hi  ', sender:'host', name:'administrator'})
  assert.deepEqual({...readPacket(data, packetTopic)}, {kind:'chat',text:'hi'})
  assert.equal(readPacket(data, 'other-app'), null)
  assert.equal(readPacket(new Uint8Array([123]), packetTopic), null)
  assert.equal(readPacket(encode({kind:'chat',text:'a'.repeat(801)}), packetTopic), null)
  assert.equal(readPacket(encode({kind:'chat',text:'ok',unused:'a'.repeat(4097)}), packetTopic), null)
  assert.equal(readPacket(encode({kind:'chat',text:'  '}), packetTopic), null)
})

test('only known reactions and explicit hand states are accepted', () => {
  const read = v => readPacket(encode(v),packetTopic)
  assert.equal(read({kind:'reaction',text:'👍'}).text, '👍')
  assert.equal(read({kind:'reaction',text:'other'}), null)
  assert.equal(read({kind:'hand',raised:false}).raised, false)
  assert.equal(read({kind:'hand',raised:'true'}), null)
  assert.equal(read({kind:'complete',text:'close'}), null)
})

test('actionable join errors do not expose raw endpoint URLs or tokens', () => {
  for (const [reason,expected] of [[{status:403},/fresh/],[{status:404},/endpoint/],[{reasonName:'WebSocket'},/WebSocket/],[{reasonName:'Timeout'},/timed out/],[{}, /rejoin/]]) {
    const message = connectionIssue({...reason,message:'wss://example.test/?access_token=private'})
    assert.match(message, expected)
    assert.doesNotMatch(message,/private|access_token|example.test/)
  }
})
test('camera-off tiles use first and last initials, including single names', () => {
  assert.equal(initials('  sam k shah '), 'SS')
  assert.equal(initials('yuki'), 'Y')
  assert.equal(initials(''), '?')
})

test('guest badges are separate from the participant name and avatar initials', () => {
  const { participantLabel } = sandbox.exports
  assert.deepEqual({ ...participantLabel(' rm (Guest) ') }, { label: 'rm', guest: true })
  assert.equal(initials('rm (Guest)'), 'R')
  assert.equal(initials('Rina Mehta (Guest)'), 'RM')
  assert.equal(initials('रीना मिश्रा (Guest)'), 'रम')
  assert.deepEqual({ ...participantLabel('Alex Guest') }, { label: 'Alex Guest', guest: false })
  assert.equal(participantLabel('A (Guest) Smith').guest, false)
})
