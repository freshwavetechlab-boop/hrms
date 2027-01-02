import type { DocumentInput } from '../services/recruitmentDocumentService'
import { normalizeEmployeeImportDate } from './employeeImportDate'

// Match LayoutDocumentPdfService.PrepareValues. Keep an unrecognised value visible for correction.
export function offerDateValue(value: string) {
  const cleaned = value.trim().replace(/^(?:up\s+to|upto|till|until)\s*/i, '').replace(/(\d)(?:st|nd|rd|th)\b/gi, '$1')
  return normalizeEmployeeImportDate(cleaned) || value.trim()
}

export function isMissingOfferField(field: DocumentInput, value: string) {
  const text = value.trim().toLowerCase()
  return !text || Boolean(field.emptyValues?.some(item => item.toLowerCase() === text))
}

export function offerFieldError(field: DocumentInput, value: string) {
  if (isMissingOfferField(field, value)) return field.required ? 'Required for PDF' : ''
  const text = value.trim()
  if (text.length > 4000) return 'Use up to 4,000 characters.'
  if (field.type === 'date') return normalizeEmployeeImportDate(offerDateValue(text)) ? '' : 'Enter a valid date.'
  if (field.type === 'text') return ''
  let number = text.replace(/,|₹|INR/gi, '').trim().replace(/%$/, '').trim()
  if (field.type === 'money') number = number.replace(/\/-$/, '').trim()
  if (!/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(number) || Math.abs(Number(number)) > 999999999999)
    return field.type === 'percent' ? 'Use a rate such as 30% or 0.30.' : 'Enter a valid number.'
  return ''
}
