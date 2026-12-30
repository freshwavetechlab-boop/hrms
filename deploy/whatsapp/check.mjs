// Run inside Payroll.API with Node 22. This probe only reads gateway health and session-list access.
const base = (process.env.OpenWA__BaseUrl ?? 'http://hrms-openwa:2785').replace(/\/+$/, '')
const key = process.env.OpenWA__ApiKey
async function probe() {
  if (!key || key.length < 32 || /\s/.test(key)) throw Error('Set OpenWA__ApiKey on Payroll.API.')
  const url = new URL(base)
  if ((base !== 'http://hrms-openwa:2785' && url.protocol !== 'https:') ||
      url.username || url.password || url.pathname !== '/' || url.search || url.hash)
    throw Error('Check OpenWA__BaseUrl on Payroll.API.')
  const get = async (path, headers = {}) => fetch(base + path, {
    headers, redirect: 'error', signal: AbortSignal.timeout(10000),
  })
  const ready = await get('/api/health/ready')
  if (!ready.ok) throw Error('Gateway not ready. Check its health and persistent volume.')
  await ready.body?.cancel()
  const access = await get('/api/sessions?name=hrms-readiness-check', {'X-API-Key': key})
  if (access.status === 401 || access.status === 403) throw Error('The gateway rejected OpenWA__ApiKey.')
  if (!access.ok || !Array.isArray(await access.json())) throw Error('The gateway did not return the expected session list.')
  console.log('HRMS can reach and authenticate to the WhatsApp gateway. Pairing and message delivery were not tested.')
}
probe().catch(error => {
  console.error(error.cause || error.name === 'TimeoutError'
    ? 'Cannot reach the gateway. Check the API network, DNS and gateway health.'
    : error instanceof TypeError || error instanceof SyntaxError ? 'Check the gateway address and response format.' : error.message)
  process.exitCode = 1
})
