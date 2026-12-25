import { readFileSync, writeFileSync } from 'node:fs'

// The HRMS and ESS deployments each build from their own directory.
for (const app of ['payroll-ui', 'ess-mss']) {
  for (const file of ['SupportCall.tsx', 'SupportCall.css', 'RelayVoice.tsx', 'RelayVideo.ts', 'RelayVoice.worklet.js', 'ChatTools.tsx', 'ChatTools.css']) {
    const source = readFileSync(new URL(file, import.meta.url), 'utf8').replaceAll('\r\n', '\n')
    const output = new URL(`../${app}/src/shared/${file}`, import.meta.url)
    const generated = '/* Generated from shared/' + file + ' by sync-support-call.mjs */\n' + source
    if (!process.argv.includes('--check')) writeFileSync(output, generated)
    else if (readFileSync(output, 'utf8').replaceAll('\r\n', '\n') !== generated) throw Error(`${app}: outdated ${file}`)
  }
}
const sound = readFileSync(new URL('../payroll-ui/src/assets/support-ticket.wav', import.meta.url))
const target = new URL('../ess-mss/src/assets/support-ticket.wav', import.meta.url)
if (!process.argv.includes('--check')) writeFileSync(target, sound)
else if (!readFileSync(target).equals(sound)) throw Error('ESS ticket sound is outdated')
