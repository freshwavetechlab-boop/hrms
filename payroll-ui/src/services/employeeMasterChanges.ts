const eventName = 'frevo:employee-master-saved'

// Each listener owns a channel. A short-lived sender reaches other listeners
// in the same window as well as other same-origin tabs, without retaining data.
function openChannel() {
  try { return new BroadcastChannel(eventName) } catch { return null }
}

type MasterChange = { reportingManagersChanged?: boolean; testPayrollRemoved?: boolean; payrollEligibilityChanged?: boolean; pfApplicabilityChanged?: boolean; earningProrationChanged?: boolean; birthdayAllowanceChanged?: boolean; salaryTemplateRevisionChanged?: boolean; attendancePolicyChanged?: boolean }

export function notifyEmployeeMasterSaved(clientId: number, detail: boolean | MasterChange = false) {
  const change = typeof detail === 'object' ? { ...detail, clientId } : detail ? { clientId, testPayrollRemoved: true } : clientId
  const channel = openChannel()
  if (!channel) {
    window.dispatchEvent(new CustomEvent(eventName, { detail: change }))
    return
  }
  try { channel.postMessage(change) }
  catch { window.dispatchEvent(new CustomEvent(eventName, { detail: change })) }
  finally { channel.close() }
}

export function onEmployeeMasterSaved(clientId: number, refresh: (change?: MasterChange) => void, filter?: 'testPayrollRemoved' | 'payrollEligibilityChanged' | 'pfApplicabilityChanged') {
  const channel = openChannel()
  const receive = (changed: unknown) => {
    const detail = changed !== null && typeof changed === 'object' && 'clientId' in changed
      ? changed as MasterChange & { clientId: unknown } : undefined
    const id = detail ? detail.clientId : changed
    if (typeof id !== 'number' || id <= 0 || (clientId && id !== clientId)) return
    if (filter && detail?.[filter] !== true) return
    refresh(detail)
  }
  if (channel) channel.onmessage = event => receive(event.data)
  const onLocal = (event: Event) => receive((event as CustomEvent).detail)
  window.addEventListener(eventName, onLocal)
  return () => {
    channel?.close()
    window.removeEventListener(eventName, onLocal)
  }
}
