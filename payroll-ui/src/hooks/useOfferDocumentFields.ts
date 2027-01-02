import { useEffect, useState } from 'react'
import { getOfferDocumentFields, type OfferDocumentFields, type OfferDocumentScope } from '../services/offerDocumentFields'
import type { RecruitmentOffer } from '../types/payroll'
import { isMissingOfferField, offerDateValue, offerFieldError } from '../utils/offerDocumentFieldValues'

type Draft = { scope: string; error?: string; data?: OfferDocumentFields; values: Record<string, string> }

function sameDraftTerms(offer: RecruitmentOffer, data: OfferDocumentFields) {
  return offer.id === data.offerId && offer.applicationId === data.applicationId && offer.clientId === data.clientId
    && offer.offeredCtc === data.offeredCtc && offer.currency === data.currency
    && offer.proposedJoiningDate?.slice(0, 10) === data.proposedJoiningDate?.slice(0, 10)
    && offer.expiryDate?.slice(0, 10) === data.expiryDate?.slice(0, 10)
    && (offer.remarks ?? '') === (data.remarks ?? '')
    && (offer.offerLetterAttachmentPublicId ?? null) === (data.offerLetterAttachmentPublicId ?? null)
}

export function useOfferDocumentFields({ clientId, applicationId, offerId, templateId }: OfferDocumentScope, offer?: RecruitmentOffer) {
  const [initialOffer] = useState(offer)
  const [attempt, setAttempt] = useState(0)
  const [draft, setDraft] = useState<Draft>()
  const scope = [clientId, applicationId, offerId, templateId, attempt].join('/')
  const current = draft?.scope === scope ? draft : undefined

  useEffect(() => {
    const controller = new AbortController()
    void getOfferDocumentFields({ clientId, applicationId, offerId, templateId }, controller.signal).then(({ ok, data, error }) => {
      if (controller.signal.aborted) return
      if (!ok || !data || data.clientId !== clientId || data.applicationId !== applicationId || data.offerId !== offerId
        || (templateId && data.templateId !== templateId) || !Array.isArray(data.fields) || (data.fields.length && (!data.revision || !data.values))) {
        setDraft({ scope, error: error || 'Could not load the selected offer template. Refresh and try again.', values: {} })
        return
      }
      if (initialOffer && !sameDraftTerms(initialOffer, data)) {
        setDraft({ scope, error: 'This draft has changed. Close this window, refresh Offers and reopen Edit.', values: {} })
        return
      }
      // Only send the writable inputs. The PDF renderer owns candidate and computed values.
      const values = Object.fromEntries(data.fields.map(field => {
        const value = Object.hasOwn(data.values, field.key) ? data.values[field.key] : field.defaultValue || ''
        return [field.key, field.type === 'date' && !isMissingOfferField(field, value) ? offerDateValue(value) : value]
      }))
      setDraft({ scope, data, values })
    })
    return () => controller.abort()
  }, [scope, clientId, applicationId, offerId, templateId, initialOffer])

  function update(key: string, value: string) {
    setDraft(prev => prev?.scope === scope ? { ...prev, values: { ...prev.values, [key]: value } } : prev)
  }

  const data = current?.data
  const inputs = (data?.fields ?? []).map(field => {
    const value = current?.values[field.key] ?? ''
    const error = offerFieldError(field, value)
    return { field, value, error, missing: Boolean(error) && isMissingOfferField(field, value) }
  })
  return {
    loading: !current, error: current?.error, retry: () => setAttempt(value => value + 1),
    templateName: data?.templateName, inputs, update,
    invalid: inputs.some(input => input.error && !input.missing),
    incomplete: inputs.some(input => input.missing),
    payload: data && inputs.length ? { expectedOfferTemplateId: data.templateId, documentRevision: data.revision, documentValues: current?.values }
      : { expectedOfferTemplateId: data?.templateId || templateId || undefined },
  }
}
