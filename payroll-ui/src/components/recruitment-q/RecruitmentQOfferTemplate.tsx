import { DownOutlined, FileTextOutlined, PlusOutlined } from '@ant-design/icons'
import { Alert, Button, Dropdown, Form, Input, type MenuProps } from 'antd'
import { useEffect, useRef, useState } from 'react'
import { getJsonResult } from '../../services/apiClient'
import { ensureRecruitmentHiringDefaults, saveRecruitmentPipelineConfiguration } from '../../services/recruitmentOrchestrationService'
import { getRecruitmentHiringTemplates, saveRecruitmentTemplate } from '../../services/settingsService'
import type { RecruitmentOffer, RecruitmentTemplate } from '../../types/payroll'
import type { RecruitmentPipelineDefinition, RecruitmentPipelineVersion } from '../../types/recruitmentOrchestration'
import { documentLayoutMarker, readDocumentLayout } from '../../utils/recruitmentDocumentLayout'
import RecruitmentTemplateBody from '../RecruitmentTemplateBody'
import RecruitmentQEditorDrawer from './RecruitmentQEditorDrawer'

const pipelineBase = '/api/recruitment-orchestration'
const quickTemplateCode = 'QUICK_ANNUAL_OFFER_V1'
const irctcContractCode = 'IRCTC_FIXED_TERM_MONTHLY_PAY_OPTIONAL'

export type OfferTemplateMapping = { clientId: number; stageConfigurationId: number; templateId: number; templateName: string; layout: boolean }

export function draftNeedsOfferTemplate(offer: RecruitmentOffer | undefined, mapping?: OfferTemplateMapping) {
  return Boolean(mapping && offer?.status === 'Draft' && offer.clientId === mapping.clientId
    && offer.stageOfferConfigurationId === mapping.stageConfigurationId && offer.offerTemplateId !== mapping.templateId)
}

type Setup = {
  definition: RecruitmentPipelineDefinition
  version: RecruitmentPipelineVersion
  templates: RecruitmentTemplate[]
}

function candidateOfferStage(version?: RecruitmentPipelineVersion) {
  const stages = version?.stages.filter(stage => stage.isActive && stage.stageType === 'Offer'
    && stage.cardScope !== 'Position' && stage.offerConfiguration) ?? []
  return stages.find(stage => stage.stageCode === 'OFFER') ?? (stages.length === 1 ? stages[0] : undefined)
}

export default function RecruitmentQOfferTemplate({ clientId, refreshKey, disabled, onMapping }: {
  clientId: number; refreshKey: number; disabled: boolean; onMapping: (mapping?: OfferTemplateMapping) => void
}) {
  const [setup, setSetup] = useState<Setup>()
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const [retry, setRetry] = useState(0)
  const [draft, setDraft] = useState<RecruitmentTemplate>()
  const [createdTemplate, setCreatedTemplate] = useState<RecruitmentTemplate>()
  const writing = useRef(false)

  useEffect(() => {
    const controller = new AbortController()
    const options = { signal: controller.signal, toast: false, loader: false, cache: 'no-store' } as const
    async function load() {
      setLoading(true)
      setError('')
      try {
        const readSetup = () => Promise.all([
          getJsonResult<RecruitmentPipelineDefinition[]>(`${pipelineBase}/pipelines?clientId=${clientId}`, [], options),
          getRecruitmentHiringTemplates(clientId, controller.signal),
        ])
        let [pipelines, library] = await readSetup()
        if (controller.signal.aborted || writing.current) return
        if (clientId > 0 && pipelines.ok && library.ok && pipelines.data.length === 0) {
          const ensured = await ensureRecruitmentHiringDefaults(clientId, controller.signal)
          if (!ensured.ok) throw new Error(ensured.error || 'Could not prepare the default hiring pipeline.')
          if (controller.signal.aborted) return
          // Another administrator may have configured this client in the meantime.
          // Read both the actual mapping and its newly created template.
          ;[pipelines, library] = await readSetup()
        }
        if (!pipelines.ok || !library.ok) throw new Error(pipelines.error || library.error || 'Could not load offer templates.')
        const published = pipelines.data.filter(row => row.clientId === clientId && row.isActive && row.currentPublishedVersionId)
        const definition = published.find(row => row.pipelineCode === 'QUICK_HIRING') ?? (published.length === 1 ? published[0] : undefined)
        if (!definition?.currentPublishedVersionId) throw new Error(published.length
          ? 'Choose the offer template in Manage pipelines for the relevant pipeline.'
          : 'Review the inactive or unpublished pipeline in Manage pipelines.')
        const response = await getJsonResult<RecruitmentPipelineVersion | null>(
          `${pipelineBase}/pipeline-versions/${definition.currentPublishedVersionId}`, null, options)
        if (!response.ok || !response.data || !candidateOfferStage(response.data)?.offerConfiguration)
          throw new Error(response.error || 'No candidate Offer stage is configured for this client.')
        if (controller.signal.aborted || writing.current) return
        setSetup({ definition, version: response.data,
          templates: library.data.filter(template => (template.clientId === clientId || template.clientId === 0)
            && template.isActive && template.templateType === 'Offer Letter') })
      } catch (cause) {
        if (!controller.signal.aborted && !writing.current) {
          setSetup(undefined)
          setError(cause instanceof Error ? cause.message : 'Could not load offer templates.')
        }
      } finally {
        if (!controller.signal.aborted) setLoading(false)
      }
    }
    void load()
    return () => controller.abort()
  }, [clientId, refreshKey, retry])

  const stage = candidateOfferStage(setup?.version)
  const configuration = stage?.offerConfiguration
  const templates = setup?.templates ?? []
  const irctcContract = templates.find(template => template.clientId === clientId && template.templateCode === irctcContractCode)
  const selected = templates.find(template => template.id === configuration?.offerTemplateId)
  // The seeded Q pipeline resolves its generic placeholder to the IRCTC contract on draft save.
  const effective = irctcContract && selected?.templateCode === quickTemplateCode ? irctcContract : selected
  const configurationId = configuration?.id
  const effectiveId = effective?.id
  useEffect(() => {
    onMapping(configurationId && effective ? { clientId, stageConfigurationId: configurationId, templateId: effective.id,
      templateName: effective.templateName, layout: Boolean(effective.bodyTemplate?.trimStart().startsWith(documentLayoutMarker)) } : undefined)
  }, [clientId, configurationId, effective, onMapping])

  async function apply(template: RecruitmentTemplate) {
    if (!setup || !stage || !configuration || setup.definition.clientId !== clientId) throw new Error('Reload the client’s Offer stage and try again.')
    if (configuration.offerTemplateId === template.id) return
    const result = await saveRecruitmentPipelineConfiguration({
      definition: setup.definition,
      configuration: { ...setup.version, stages: setup.version.stages.map(row => row.id === stage.id
        ? { ...row, offerConfiguration: { ...configuration, offerTemplateId: template.id } } : row) },
      expectedConfigurationHash: setup.version.configurationHash,
    })
    if (!result.ok || !result.data) throw new Error(result.error || 'Could not apply this offer template.')
    if (candidateOfferStage(result.data.version)?.offerConfiguration?.offerTemplateId !== template.id)
      throw new Error('The template was not applied. Refresh Offers and select it again.')
    setSetup({ ...result.data, templates: [...templates.filter(row => row.id !== template.id), template] })
  }

  async function select(template: RecruitmentTemplate) {
    if (writing.current) return
    writing.current = true
    setSaving(true)
    setError('')
    try { await apply(template) }
    catch (cause) { setError(cause instanceof Error ? cause.message : 'Could not apply this offer template.') }
    finally { writing.current = false; setSaving(false) }
  }

  async function saveAndUse() {
    if (!draft || writing.current) return
    const name = draft.templateName.trim()
    if (!name || !draft.bodyTemplate.trim()) { setError('Enter a template name and upload a layout or add letter text.'); return }
    writing.current = true
    setSaving(true)
    setError('')
    let saved = createdTemplate
    try {
      if (!saved) {
        if (draft.bodyTemplate.trimStart().startsWith(documentLayoutMarker)) readDocumentLayout(draft.bodyTemplate)
        const result = await saveRecruitmentTemplate({ ...draft, templateName: name, subjectTemplate: name })
        if (!result.ok || !result.data?.id) throw new Error(result.error || 'Could not save the offer template.')
        saved = result.data
        setCreatedTemplate(saved)
      }
      await apply(saved)
      setDraft(undefined)
      setCreatedTemplate(undefined)
    } catch (cause) {
      const detail = cause instanceof Error ? cause.message : 'Try again.'
      setError(saved ? `The template was saved. Its mapping could not be applied. ${detail}` : detail)
    } finally { writing.current = false; setSaving(false) }
  }

  function addTemplate() {
    setError('')
    setDraft({ id: 0, clientId, clientName: setup?.definition.clientName ?? '', templateType: 'Offer Letter',
      templateCode: `OFFER_${crypto.randomUUID().replaceAll('-', '').toUpperCase()}`,
      templateName: '', subjectTemplate: '', bodyTemplate: '', isHtml: false, isActive: true })
  }

  const menu: MenuProps = {
    selectable: true,
    selectedKeys: effectiveId ? [String(effectiveId)] : [],
    items: [
      ...templates.filter(template => !irctcContract || template.templateCode !== quickTemplateCode)
        .map(template => ({ key: String(template.id), label: template.templateName })),
      ...(error && !draft ? [{ key: 'error', disabled: true, label: error }] : []),
      ...(error && !setup ? [{ key: 'retry', label: 'Retry setup' }] : []),
      { type: 'divider' },
      { key: 'add', icon: <PlusOutlined />, label: 'Add offer template', disabled: !configuration },
    ],
    onClick: ({ key }) => {
      if (key === 'retry') setRetry(retry + 1)
      else if (key === 'add' && configuration) addTemplate()
      else {
        const template = templates.find(row => row.id === Number(key))
        if (template) void select(template)
      }
    },
  }

  return <>
    <Dropdown menu={menu} trigger={['click']} placement="bottomRight" disabled={disabled || loading || saving}
      overlayClassName="recruitment-q-popups recruitment-q-offer-template-menu">
      <Button className="recruitment-q-offer-template-trigger" icon={<FileTextOutlined />} loading={loading || saving}
        aria-label={effective ? `Offer template: ${effective.templateName}` : 'Offer template'} title={effective?.templateName}>
        <span className="recruitment-q-offer-template-content">
          <span className="recruitment-q-offer-template-label">{effective?.templateName || 'Offer template'}</span>
          <DownOutlined aria-hidden="true" />
        </span>
      </Button>
    </Dropdown>
    {draft && <RecruitmentQEditorDrawer open width="min(620px, 100vw)" title="Add offer template" description={draft.clientName}
      closable={!saving} maskClosable={false} keyboard={!saving} onClose={() => {
        if (createdTemplate && setup) setSetup({ ...setup, templates: [...setup.templates, createdTemplate] })
        setCreatedTemplate(undefined); setDraft(undefined); setError('')
      }} footer={<Button type="primary" loading={saving} onClick={() => void saveAndUse()}>Save &amp; use</Button>}>
      <Form component="div" layout="vertical" disabled={saving || Boolean(createdTemplate)}>
        {error && <Alert showIcon type="error" message={error} />}
        <Form.Item label="Template name" required><Input autoFocus aria-label="Template name" maxLength={180} value={draft.templateName}
          onChange={event => setDraft({ ...draft, templateName: event.target.value })} /></Form.Item>
        <RecruitmentTemplateBody template={draft} onChange={value => setDraft(current => current && {
          ...current, bodyTemplate: value.bodyTemplate, isHtml: value.isHtml,
        })} onError={setError} compact disabled={saving || Boolean(createdTemplate)} />
      </Form>
    </RecruitmentQEditorDrawer>}
  </>
}
