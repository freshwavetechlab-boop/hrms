import { useEffect, useState } from 'react'
import { getRecruitmentPipelineWorkspace } from '../services/recruitmentOrchestrationService'
import type { RecruitmentPipelineBoardCard } from '../types/recruitmentOrchestration'
import { apiUtcDate } from '../utils/apiDateTime'

export type PipelineTiming = {
  card: RecruitmentPipelineBoardCard
  stageId: number
  pipelineVersionId: number
  slaWarningMinutes: number
  loadedAt: number
}

// The Classic workspace already returns all stage clocks for the selected job.
// Keep it separate from candidate paging and never block the board on this read.
export function useRecruitmentPipelineTimings(clientId: number, positionId: number, revision: number) {
  const [snapshot, setSnapshot] = useState<{ scope: string; timings: Map<number, PipelineTiming> }>()
  const scope = `${clientId}:${positionId}:${revision}`
  useEffect(() => {
    if (!clientId) return
    const controller = new AbortController()
    void getRecruitmentPipelineWorkspace(clientId, positionId, 0, 0, {
      signal: controller.signal, loader: false, toast: false,
    }).then(workspace => {
      if (controller.signal.aborted) return
      const loadedAt = Date.now()
      const timings = new Map<number, PipelineTiming>()
      for (const lane of workspace.lanes) {
        for (const card of lane.applications) {
          if (card.clientId !== clientId || (positionId && card.positionId !== positionId)) continue
          // The workspace clamps negative remaining seconds to zero on an already overdue stage.
          const due = card.isSlaBreached && card.dueAtUtc ? apiUtcDate(card.dueAtUtc).getTime() : NaN
          const remainingSeconds = Number.isFinite(due) ? Math.min(0, Math.round((due - loadedAt) / 1000)) : card.remainingSeconds
          timings.set(card.applicationId, {
            card: { ...card, remainingSeconds }, loadedAt, stageId: lane.stageId,
            pipelineVersionId: lane.pipelineVersionId, slaWarningMinutes: lane.slaWarningMinutes,
          })
        }
      }
      setSnapshot({ scope, timings })
    })
    return () => controller.abort()
  }, [clientId, positionId, scope])
  return snapshot?.scope === scope ? snapshot.timings : undefined
}
