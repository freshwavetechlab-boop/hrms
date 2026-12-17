import { useCallback, useEffect, useState } from 'react'
import { getApplicationsPage, type RecruitmentApplicationsPage, type RecruitmentApplicationsPageQuery } from '../services/recruitmentTalentService'

export function useRecruitmentApplicationsPage(query: RecruitmentApplicationsPageQuery | null) {
  const key = query ? JSON.stringify(query) : ''
  const [revision, setRevision] = useState(0)
  const [result, setResult] = useState<{ key: string; clientId: number; revision: number; data: RecruitmentApplicationsPage | null; error: string }>()
  const reload = useCallback(() => setRevision(value => value + 1), [])

  useEffect(() => {
    if (!query) return
    const controller = new AbortController()
    const finish = (data: RecruitmentApplicationsPage | null, error = '') => {
      if (!controller.signal.aborted) setResult({ key, clientId: query.clientId, revision, data, error })
    }
    void getApplicationsPage(query, { signal: controller.signal }).then(response => {
      if (response.ok && Array.isArray(response.data?.rows)) finish(response.data)
      else finish(null, response.error || 'Could not load applications.')
    }).catch(error => finish(null, error instanceof Error ? error.message : 'Could not load applications.'))
    return () => controller.abort()
  }, [key, query, revision])

  const current = result?.key === key ? result : undefined
  return {
    data: current?.data,
    facets: result?.clientId === query?.clientId ? result?.data : null,
    loading: Boolean(query && current?.revision !== revision),
    error: current?.revision === revision ? current.error : '',
    revision,
    reload,
  }
}
