import { useEffect, type Dispatch, type SetStateAction } from 'react'
import { getDraftResumePrefill } from '../services/recruitmentOrchestrationService'
import type { PublicFormValue, PublicUploadedFile } from '../types/recruitmentOrchestration'

export function mergeResumeSuggestions(current: PublicFormValue[], suggestions: PublicFormValue[]) {
  const next = new Map(current.map(value => [value.fieldId, value]))
  for (const suggestion of suggestions) {
    const value = next.get(suggestion.fieldId)
    if (!value?.textValue?.trim() && value?.integerValue == null && value?.decimalValue == null
      && !value?.dateValue && !value?.dateTimeValue && value?.booleanValue == null
      && !value?.selectedOptionIds?.length && !value?.selectedOptionValues?.length)
      next.set(suggestion.fieldId, suggestion)
  }
  return [...next.values()]
}

export function useDraftResumePrefill(token: string | undefined, files: PublicUploadedFile[],
  setFiles: Dispatch<SetStateAction<PublicUploadedFile[]>>, setValues: Dispatch<SetStateAction<PublicFormValue[]>>) {
  const pending = files.find(file => file.parsingStatus === 'Pending')
  const id = pending?.attachmentPublicId, fieldId = pending?.fieldId
  useEffect(() => {
    if (!token || !id || !fieldId) return
    const controller = new AbortController()
    let timer = 0
    const poll = async () => {
      const response = await getDraftResumePrefill(token, fieldId, id, controller.signal)
      if (controller.signal.aborted) return
      if (response.data?.parsingStatus === 'Pending' || (!response.ok && (response.status === 0 || response.status >= 500))) {
        timer = window.setTimeout(() => void poll(), response.ok ? 3000 : 8000)
        return
      }
      const result = response.data ?? { parsingStatus: 'NeedsReview' }
      if (result.suggestedValues?.length)
        setValues(current => mergeResumeSuggestions(current, result.suggestedValues!))
      setFiles(current => current.map(file => file.attachmentPublicId === id ? { ...file, ...result } : file))
    }
    timer = window.setTimeout(() => void poll(), 1500)
    return () => { controller.abort(); window.clearTimeout(timer) }
  }, [token, fieldId, id, setFiles, setValues])
}
