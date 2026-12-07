export type RecruitmentPipelineDisplayMode = 'pipeline' | 'table' | 'both' | 'flow'

export const recruitmentPipelineDisplayOptions: Array<{ value: RecruitmentPipelineDisplayMode; label: string }> = [
  { value: 'pipeline', label: 'Pipeline view' },
  { value: 'table', label: 'Table view' },
  { value: 'flow', label: 'Flow view' },
  { value: 'both', label: 'Both views' },
]

export const recruitmentPipelineDisplayStorageKey = 'recruitment.pipeline.view'

export function readRecruitmentPipelineDisplay(): RecruitmentPipelineDisplayMode {
  try {
    const saved = window.localStorage.getItem(recruitmentPipelineDisplayStorageKey)
    return saved === 'table' || saved === 'both' || saved === 'flow' ? saved : 'pipeline'
  } catch { return 'pipeline' }
}

export function saveRecruitmentPipelineDisplay(mode: RecruitmentPipelineDisplayMode) {
  try { window.localStorage.setItem(recruitmentPipelineDisplayStorageKey, mode) } catch { /* The current view stays usable with full or blocked storage. */ }
}
