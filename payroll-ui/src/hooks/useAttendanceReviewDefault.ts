import { useEffect, useRef, useState } from 'react'
import { useAuthSession } from '../components/AuthGate'
import { getAttendanceReviewDefault, saveAttendanceReviewDefault, type AttendanceReviewDefault } from '../services/leaveAttendanceService'

type State = { scope: string; data: AttendanceReviewDefault | null; loading: boolean; saving: boolean; error: string }
const empty = (scope: string, loading = false): State => ({ scope, data: null, loading, saving: false, error: '' })

export function useAttendanceReviewDefault(clientId: number) {
  const user = useAuthSession()?.user
  const enabled = clientId > 0 && !!user?.id
  const scope = JSON.stringify([clientId, user?.id, user?.clientId, user?.clientAccessMode, user?.assignedClientIds, user?.permissions])
  const [state, setState] = useState<State>(() => empty(scope, enabled))
  const [revision, setRevision] = useState(0)
  const activeScope = useRef(scope)
  activeScope.current = scope
  const pending = useRef(new Set<string>())
  const view = state.scope === scope ? state : empty(scope, enabled)

  useEffect(() => {
    if (!enabled) return
    const controller = new AbortController()
    setState(empty(scope, true))
    void getAttendanceReviewDefault(clientId, controller.signal).then(result => {
      if (controller.signal.aborted || activeScope.current !== scope) return
      const data = result.ok && result.data?.clientId === clientId ? result.data : null
      setState({ ...empty(scope), data, error: data || result.status === 404 ? '' : result.error || 'Could not load the saved review default.' })
    }).catch(() => {
      if (!controller.signal.aborted && activeScope.current === scope) setState({ ...empty(scope), error: 'Could not load the saved review default.' })
    })
    return () => controller.abort()
  }, [clientId, enabled, scope, revision])

  const save = async (policyKey: string | null) => {
    if (!view.data?.canSave || activeScope.current !== scope || pending.current.has(scope)) return false
    pending.current.add(scope)
    setState({ ...view, saving: true, error: '' })
    try {
      const result = await saveAttendanceReviewDefault(clientId, policyKey)
      if (activeScope.current !== scope) return false
      if (!result.ok || result.data?.clientId !== clientId) {
        setState({ ...view, saving: false, error: result.error || 'Could not save the review default.' })
        return false
      }
      setState({ ...empty(scope), data: result.data })
      return true
    } catch {
      if (activeScope.current === scope) setState({ ...view, saving: false, error: 'Could not save the review default.' })
      return false
    } finally {
      pending.current.delete(scope)
    }
  }

  return { policyKey: view.data?.policyKey ?? null, canSave: !!view.data?.canSave, loading: view.loading, saving: view.saving,
    error: view.error, save, reload: () => { if (!pending.current.has(scope)) setRevision(value => value + 1) } }
}
