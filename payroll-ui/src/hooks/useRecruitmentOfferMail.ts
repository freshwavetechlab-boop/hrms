import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { getOfferMailJobs, validOfferMailJobs, type OfferMailJob } from '../services/recruitmentOfferMailService'

export function useRecruitmentOfferMail(clientId: number, enabled: boolean, scope = '') {
  const key = `${scope}:${clientId}`
  const [snapshot, setSnapshot] = useState<{ key: string; jobs: OfferMailJob[]; trackedJobId: string; error: string }>({ key: '', jobs: [], trackedJobId: '', error: '' })
  const [revision, setRevision] = useState(0), [loading, setLoading] = useState(false)
  const activeScope = useRef(''), loadVersion = useRef(0)
  useLayoutEffect(() => {
    activeScope.current = enabled ? key : ''
    return () => { activeScope.current = '' }
  }, [enabled, key])
  const refresh = useCallback(() => {
    loadVersion.current++
    setRevision(value => value + 1)
  }, [])
  const track = (job: OfferMailJob) => {
    if (activeScope.current !== key || job.clientId !== clientId || !validOfferMailJobs([job])) return
    setSnapshot(previous => activeScope.current !== key ? previous : {
      key, jobs: [job, ...(previous.key === key ? previous.jobs.filter(item => item.id !== job.id) : [])], trackedJobId: job.id, error: '',
    })
    refresh()
  }
  useEffect(() => {
    if (!clientId || !enabled) return
    let active = true, timer: ReturnType<typeof setTimeout> | undefined
    const load = async () => {
      const version = loadVersion.current
      setLoading(true)
      const result = await getOfferMailJobs(clientId)
      if (!active || activeScope.current !== key || version !== loadVersion.current) return
      const valid = result.ok && validOfferMailJobs(result.data.items) && result.data.items.every(job => job.clientId === clientId)
      setSnapshot(previous => ({
        key,
        jobs: valid ? result.data.items : result.status !== 403 && previous.key === key ? previous.jobs : [],
        trackedJobId: previous.key === key ? previous.trackedJobId : '',
        error: valid ? '' : result.error || 'Unable to refresh email progress. The background queue is unaffected.',
      }))
      setLoading(false)
      if (!valid || result.data.items.some(job => !job.isComplete)) timer = setTimeout(() => void load(), 10000)
    }
    void load()
    const tick = () => { if (!document.hidden) refresh() }
    window.addEventListener('focus', tick); window.addEventListener('hrms:actions-changed', tick)
    return () => { active = false; if (timer) clearTimeout(timer); window.removeEventListener('focus', tick); window.removeEventListener('hrms:actions-changed', tick) }
  }, [clientId, enabled, key, revision, refresh])
  const scoped = enabled && snapshot.key === key
  return { jobs: scoped ? snapshot.jobs : [], error: scoped ? snapshot.error : '', trackedJobId: scoped ? snapshot.trackedJobId : '', loading: enabled && loading, refresh, track }
}

export type RecruitmentOfferMailFeed = ReturnType<typeof useRecruitmentOfferMail>
