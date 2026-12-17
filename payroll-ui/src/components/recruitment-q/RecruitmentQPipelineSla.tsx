import { ClockCircleOutlined } from '@ant-design/icons'
import type { PipelineTiming } from '../../hooks/useRecruitmentPipelineTimings'
import type { RecruitmentApplicationListRow } from '../../types/payroll'
import { apiUtcDate } from '../../utils/apiDateTime'
import { recruitmentCandidateSla, recruitmentDuration } from '../../utils/recruitmentSla'
import { usePipelineClock } from '../../utils/usePipelineClock'

export function PipelineSla({ row, timing, terminal }: {
  row: RecruitmentApplicationListRow; timing?: PipelineTiming; terminal: boolean
}) {
  const match = timing && (!row.currentPipelineStageId || timing.stageId === row.currentPipelineStageId)
    && (!row.pipelineVersionId || timing.pipelineVersionId === row.pipelineVersionId) ? timing : undefined
  const entered = !row.pipelineInstanceId && row.lastStageChangedAt ? apiUtcDate(row.lastStageChangedAt).getTime() : NaN
  const now = usePipelineClock(!terminal && (match ? match.card.stageStatus !== 'Paused' : Number.isFinite(entered)))
  if (terminal) return <span className="recruitment-q-pipeline-sla safe"><ClockCircleOutlined /> Completed</span>
  if (!match && !Number.isFinite(entered)) return null
  const sla = match
    ? recruitmentCandidateSla({ isTerminal: false, slaWarningMinutes: match.slaWarningMinutes }, match.card, Math.max(0, Math.floor((now - match.loadedAt) / 1000)))
    : { label: 'In stage', className: 'elapsed', clock: recruitmentDuration((now - entered) / 1000) }
  return <span className={`recruitment-q-pipeline-sla ${sla.className}`} title={`SLA · ${sla.label} ${sla.clock}`}>
    <ClockCircleOutlined /> {sla.label} <strong>{sla.clock}</strong>
  </span>
}
