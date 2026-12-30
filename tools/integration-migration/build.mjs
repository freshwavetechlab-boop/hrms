/**
 * Build a source-only migration kit from the DevSetu checkout.
 * node tools/integration-migration/build.mjs <DevSetu .local> <new directory>
 * Does not connect to the servers. Never recursively copy a service directory.
 */
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs'
import { dirname, resolve } from 'node:path'

const [, , input, output] = process.argv
if (!input || !output) throw Error('Provide the DevSetu source root and a new output folder.')
const root = resolve(output)
mkdirSync(root)
const read = (folder, name) => readFileSync(resolve(input, folder, name), 'utf8')
function put(name, content) {
  const path = resolve(root, name)
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, content, { flag: 'wx' })
}
function json(name, value) {
  put(name, JSON.stringify(value, null, 2) + '\n')
}
function copySource(source, destination, names) {
  for (const name of names) {
    const text = read(source, name)
    if (/-----BEGIN [A-Z ]*PRIVATE KEY-----|https?:\/\/[^/\s]*@|[a-f0-9]{64}/i.test(text))
      throw Error('Review unexpected credential-like content in ' + name)
    put(destination + '/' + name, text)
  }
}

const meet = 'frevmeet-server20'
const desk = 'voice-relay-server20'
const speech = 'frevspeech-server100/bundle'
for (const [source, destination] of [[meet, 'FrevMeet'], [desk, 'FrevDesk']]) {
  const pkg = JSON.parse(read(source, 'package.json'))
  const lock = JSON.parse(read(source, 'package-lock.json'))
  if (Object.keys(pkg.dependencies).join() !== 'ws' || Object.keys(lock.packages).length !== 2 ||
      lock.packages['node_modules/ws'].resolved !== 'https://registry.npmjs.org/ws/-/ws-' + pkg.dependencies.ws + '.tgz')
    throw Error('Relay dependencies changed. Review the lockfile before packaging.')
  json(destination + '/package.json', { name: pkg.name, private: true, type: 'module',
    scripts: { test: 'node --test test/*.test.mjs' }, dependencies: pkg.dependencies })
  json(destination + '/package-lock.json', lock)
  copySource(source, destination, ['test/relay.test.mjs'])
}

copySource(meet, 'FrevMeet', ['server.mjs', 'rooms.mjs', 'capture.mjs', 'capture-encoder.py',
  'capture-video.mjs', 'capture-worker.mjs', 'test/wire.test.mjs'])
copySource(desk, 'FrevDesk', ['relay.mjs'])
copySource(speech, 'FrevSpeech', ['speech_host.py', 'server.py', 'requirements.txt'])

// Rebuild the settings from limits only. Exclude deployment names, origins and all verifier files.
const settings = JSON.parse(read(meet, 'settings.json'))
const limits = Object.fromEntries(Object.entries(settings).filter(([,value]) => Number.isSafeInteger(value)))
json('FrevMeet/settings.json', { ...limits, paths: { control: '/v1/frevmeet/control', ws: '/v1/frevmeet/ws' },
  origins: ['https://admin.example.invalid', 'https://ess.example.invalid'] })
json('FrevMeet/capture.config.example.json', { maxBytes: 536870912, sessions: 1, ttlHours: 24 })
json('FrevDesk/relay.local.example.json', { port: 8971, publicBase: 'https://gateway.example.invalid/devsetu/', issuerHash: '' })
json('FrevSpeech/speech.json', { port: 8094, threads: 2, in_flight: 2, queue_seconds: 12 })

const worker = read(meet, 'capture-speech.mjs')
const portable = worker.replace(/const endpoint\s*=\s*"https:\/\/eeslindia\.org\/FrevSpeech\/";/, '')
  .replace('const res=await transport(endpoint+path,{', 'const res=await transport(speechEndpoint()+path,{')
if (!portable.includes('transport(speechEndpoint()+path,') || /eeslindia\.org|[a-f0-9]{64}/i.test(portable))
  throw Error('Review the changed capture worker before packaging.')
put('FrevMeet/capture-speech.mjs', 'import { speechEndpoint } from "./speech-endpoint.mjs";\n' + portable)
put('FrevMeet/speech-endpoint.mjs', readFileSync(new URL('speech-endpoint.mjs', import.meta.url)))
put('FrevMeet/test/endpoint.test.mjs', readFileSync(new URL('test/endpoint.test.mjs', import.meta.url)))
put('README.md', readFileSync(new URL('../../docs/integration-migration.md', import.meta.url)))
