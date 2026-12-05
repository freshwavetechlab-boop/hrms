import { useEffect, useState } from 'react'
import { Alert, Button, message } from 'antd'
import { useAuthSession } from './AuthGate'
import { getJsonResult } from '../services/apiClient'
import { getEffectiveAttachmentConfigurationsResult, saveAttachmentAttribute, saveAttachmentConfiguration } from '../services/attachmentService'
import type { AttachmentAttribute, AttachmentFieldConfiguration } from '../types/payroll'
import { defaultAttachmentAttribute, defaultAttachmentConfiguration } from '../utils/attachmentDefaults'

const moduleCode = 'RECRUITMENT'
const formCode = 'HIRING_REQUEST'
const attributeCode = 'RECRUITMENT_REQUEST_SOURCE'
const fieldKey = 'HIRING_REQUEST_SOURCE'
const fieldLabel = 'Original hiring request / JD'

export function findRecruitmentSourceAttachment(rows: AttachmentFieldConfiguration[]) {
  return rows.find(row => row.fieldKey === fieldKey) || rows.find(row => row.attributeCode === attributeCode)
}

export default function RecruitmentSourceAttachmentSetup({ clientId, disabled }: { clientId: number; disabled?: boolean }) {
  const session = useAuthSession()
  const allowed = session?.user.permissions.some(permission => ['settings.manage', 'attachment.config.manage'].includes(permission))
  const [missing, setMissing] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  useEffect(() => {
    let active = true
    setMissing(false)
    setError('')
    if (allowed && clientId > 0) void getEffectiveAttachmentConfigurationsResult(clientId, moduleCode, formCode).then(result => {
      if (active) setMissing(result.ok && !findRecruitmentSourceAttachment(result.data))
    })
    return () => { active = false }
  }, [allowed, clientId])

  async function configure() {
    if (busy || !allowed || !clientId || disabled) return
    setBusy(true)
    setError('')
    const options = { toast: false, loader: false, headers: { 'X-Client-Id': String(clientId) } }
    try {
      const [effective, attributes, configurations] = await Promise.all([
        getEffectiveAttachmentConfigurationsResult(clientId, moduleCode, formCode),
        getJsonResult<AttachmentAttribute[]>(`/api/attachment-attributes?clientId=${clientId}`, [], options),
        getJsonResult<AttachmentFieldConfiguration[]>(`/api/attachment-configurations?clientId=${clientId}`, [], options),
      ])
      if (!effective.ok || !attributes.ok || !configurations.ok) throw new Error(effective.error || attributes.error || configurations.error || 'Unable to read attachment settings.')
      if (!findRecruitmentSourceAttachment(effective.data)) {
        const candidates = attributes.data.filter(row => row.attributeCode === attributeCode && [0, clientId].includes(row.clientId))
        let attribute = candidates.find(row => row.isActive && row.clientId === 0) || candidates.find(row => row.isActive)
        if (!attribute) {
          const inactive = candidates.find(row => row.clientId === clientId)
          const result = await saveAttachmentAttribute(inactive ? { ...inactive, isActive: true } : {
            ...defaultAttachmentAttribute, clientId, attributeCode, attributeName: 'Hiring request source', dataClassification: 'Confidential',
          }, options)
          if (!result.ok || !result.data?.id) throw new Error(result.error || 'Could not save the source document type.')
          attribute = result.data
        }
        const existing = configurations.data.find(row => row.clientId === clientId && row.moduleCode === moduleCode && row.formCode === formCode && row.fieldKey === fieldKey)
        const result = await saveAttachmentConfiguration(existing ? { ...existing, attachmentAttributeId: attribute.id, isActive: true } : {
          ...defaultAttachmentConfiguration, clientId, attachmentAttributeId: attribute.id, moduleCode, formCode,
          sectionCode: 'SOURCE', fieldKey, fieldLabel, allowMultiple: true, maximumFileCount: 10,
          allowedExtensionsJson: '["pdf","docx","txt"]', allowedMimeTypesJson: '["application/pdf","application/vnd.openxmlformats-officedocument.wordprocessingml.document","text/plain"]',
          maximumFileSizeBytes: 10 * 1024 * 1024, maximumTotalSizeBytes: 50 * 1024 * 1024, requirementScope: 'AllEntities',
        }, options)
        if (!result.ok || !result.data?.id) throw new Error(result.error || 'Could not save the source attachment field.')
      }
      const ready = await getEffectiveAttachmentConfigurationsResult(clientId, moduleCode, formCode)
      if (!ready.ok || !findRecruitmentSourceAttachment(ready.data)) throw new Error(ready.error || 'The source field is outside its effective dates. Review those dates in Attachment Settings.')
      setMissing(false)
      message.success('JD source attachments are configured for this client.')
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Unable to configure JD source attachments.')
    } finally {
      setBusy(false)
    }
  }

  if (!missing) return null
  return <Alert showIcon type={error ? 'error' : 'info'} message={error || 'Set up JD source attachments for this client.'}
    action={<Button size="small" disabled={disabled} loading={busy} onClick={() => void configure()}>Set up attachment</Button>} />
}
