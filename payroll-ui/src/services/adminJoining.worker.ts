// Same-origin rendezvous only. Transfer a private port, never an HRMS session or any candidate data.
const tabs = new Map<MessagePort, boolean>()
const worker = self as unknown as { onconnect: (event: MessageEvent) => void }
worker.onconnect = event => {
  const tab = event.ports[0]
  tab.onmessage = ({ data, ports }) => {
    if (data === 'leave') { tabs.delete(tab); tab.close(); return }
    if (data === 'admin' || data === 'other') { tabs.set(tab, data === 'admin'); return }
    if (data !== 'connect' || !ports[0]) return
    const [owner] = tabs.keys()
    // Do not guess an identity when different sessions share this browser.
    if (tabs.size === 1 && tabs.get(owner)) owner.postMessage('connect', [ports[0]])
    else { ports[0].postMessage('closed'); ports[0].close() }
  }
}
