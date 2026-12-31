import { useEffect, useRef, useState } from 'react'
import { Alert, AutoComplete, Button, Form, Input, InputNumber, Modal, Select, Slider, Space, Tag, Typography } from 'antd'
import { ArrowRightOutlined, CloseOutlined, FileAddOutlined, LinkOutlined, RobotOutlined } from '@ant-design/icons'
import { getEffectiveAttachmentConfigurationsResult, getEntityAttachmentsResult, uploadEntityAttachment } from '../../services/attachmentService'
import { getJsonResult } from '../../services/apiClient'
import { getRecruitmentRequesters, parseRecruitmentRequestDocument } from '../../services/recruitmentService'
import type { RecruitmentWorkOrder } from '../../types/recruitmentCases'
import type { Drop, SaveRecruitmentRequisition, WorkLocation } from '../../types/payroll'
import { recruitmentRequesterOptions, recruitmentRequesterSelection } from '../../utils/recruitmentRequesters'
import { useAuthSession } from '../AuthGate'
import RecruitmentExperienceInput from '../RecruitmentExperienceInput'
import { findRecruitmentSourceAttachment } from '../RecruitmentSourceAttachmentSetup'
import RecruitmentQFilterLabel from './RecruitmentQFilterLabel'
import { createRecruitmentQRole, getRoleSkillOptions, publishRecruitmentQRole, suggestRecruitmentQRole, type RecruitmentQRoleResult } from './recruitmentQRoleService'
import FrevoPilotMic from '../FrevoPilotMic'

import { WorkspaceIcon } from '../../theme/WorkspaceTheme'
import RoleGuideCard, { PublicationChoice, RoleQuestions } from './RoleGuideCard'
import {
  annualBudget, experienceYears, guideSteps, minimumDescriptionWords, missingRoleSteps, publicationReady,
  replacementFields, roleDescriptionFromSource, roleSeedValues, salaryFormat, suggestedDuties, suggestedFields, suggestedThresholds, upperText, wordCount, type RoleSuggestion,
  type GuideStep, type RoleFields, type RolePublication, type RoleSeed,
} from './roleGuide'

type EditorProps = {
  clientId: number
  clientName: string
  view: 'needs' | 'jobs'
  guided?: boolean
  seeds?: RoleSeed[]
  canPublish?: boolean
  onClose: () => void
  onSaved: (result: RecruitmentQRoleResult) => void
  onPendingChange?: (status: { dirty: boolean; busy: boolean }) => void
}

type SourceFieldTrace = { sourceType?: string }

function sourceFieldMetadata(draft: SaveRecruitmentRequisition): Record<string, SourceFieldTrace> {
  try {
    return JSON.parse(draft.sourceParsedJson || '{}').fieldMetadata || {}
  } catch {
    return {}
  }
}

// Ant Design passes these per-handle labels through to the range input.
const thresholdHandleLabels = { ariaLabelForHandle: ['Suggest rejection at or below', 'Suggest shortlist at or above'] }
function suggestMasterOption(input: string, option?: { value: string }) {
  const normalized = upperText(input)
  const value = option?.value || ''
  const compact = normalized.replace(/\s+/g, '')
  const initials = value.split(/\s+/).map(part => part[0]).join('')
  return value.includes(normalized) || value.replace(/\s+/g, '').includes(compact) || Boolean(compact && initials === compact)
}

function optionsFor(values: string[]) {
  return [...new Set(values.map(upperText).filter(Boolean))].sort((a, b) => a.localeCompare(b)).map(value => ({ value }))
}

function locationLabel(location: WorkLocation) {
  return upperText(location.name || location.city)
}

const terms = (text?: string) => text?.split(/[,;\n]+/).map(term => term.trim()).filter(Boolean)

export default function RecruitmentQRoleEditor({ clientId, clientName, view, guided = false, seeds = [], canPublish, onClose, onSaved, onPendingChange }: EditorProps) {
  const [form] = Form.useForm<RoleFields>()
  const session = useAuthSession()
  const userId = session?.user.id
  const [requestKey] = useState(() => crypto.randomUUID())
  const [requestOptions, setRequestOptions] = useState<Array<{ value: number; label: string }>>([])
  const [departments, setDepartments] = useState<Drop[]>([])
  const [locations, setLocations] = useState<WorkLocation[]>([])
  const [lookupAttempt, setLookupAttempt] = useState(0)
  const [lookupResult, setLookupResult] = useState<{ key: string; error: string }>()
  const lookupKey = `${clientId}:${userId}:${lookupAttempt}`
  const lookupsLoading = lookupResult?.key !== lookupKey
  const lookupError = !lookupsLoading && lookupResult?.error
  const [workOrders, setWorkOrders] = useState<RecruitmentWorkOrder[]>([])
  const [linkOrder, setLinkOrder] = useState(false)
  const [orderLoading, setOrderLoading] = useState(false)
  const [orderError, setOrderError] = useState('')
  const [thresholds, setThresholds] = useState<[number, number]>([30, 60])
  const [sourceFile, setSourceFile] = useState<File | null>(null)
  const [sourceDetails, setSourceDetails] = useState<SaveRecruitmentRequisition | null>(null)
  const [sourceMessage, setSourceMessage] = useState('')
  const [sourceReading, setSourceReading] = useState(false)
  const [sourceStored, setSourceStored] = useState(false)
  const [receipt, setReceipt] = useState<RecruitmentQRoleResult | null>(null)
  const [dirty, setDirty] = useState(false)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const savingGuard = useRef(false)
  const mounted = useRef(false)
  const sourceRequest = useRef(0)
  const uploadInput = useRef<HTMLInputElement>(null)
  const [brief, setBrief] = useState('')
  const [generatedRole, setGeneratedRole] = useState<RoleSuggestion>()
  const [criteria, setCriteria] = useState('')
  const [dictating, setDictating] = useState(false)
  const [inBackground, setInBackground] = useState(false)
  const [skillOptions, setSkillOptions] = useState<string[]>([])
  const [skillError, setSkillError] = useState(false)
  const [elapsed, setElapsed] = useState<number>()
  const [skillTarget, setSkillTarget] = useState<'skills' | 'preferredSkills'>('skills')
  const reviewedSkills = useRef(false)
  const scoreRevision = useRef(0)
  const [step, setStep] = useState<GuideStep>(guided ? 'brief' : 'all')
  const [publication, setPublication] = useState<RolePublication>({ mode: guided ? 'draft' : 'now' })
  const [thinking, setThinking] = useState(false)
  const [tip, setTip] = useState('')
  const [modal, modalHolder] = Modal.useModal()
  const edited = useRef(new Set<keyof RoleFields>())
  const generated = useRef<(keyof RoleFields)[]>([])
  const inference = useRef<AbortController | null>(null)
  const card = useRef<HTMLElement>(null)
  const values: Partial<RoleFields> = Form.useWatch([], form) || {}
  const missing = missingRoleSteps(values, requestOptions)
  const description = values.description || ''
  const duties = suggestedDuties(generatedRole, values)
  const words = wordCount(description)
  const busy = saving || sourceReading || (thinking && !inBackground)
  const showAts = step === 'ats'

  useEffect(() => {
    if (!showAts) return
    reviewedSkills.current = true
    setSkillOptions([])
    setSkillError(false)
    if (!description && !values.title) return
    const controller = new AbortController()
    void getRoleSkillOptions(clientId, values.title || '', description, controller.signal).then(result => {
      if (controller.signal.aborted) return
      if (result.ok) setSkillOptions(result.data)
      else setSkillError(true)
    })
    return () => controller.abort()
  }, [showAts, clientId, description, values.title])

  useEffect(() => {
    mounted.current = true
    return () => { mounted.current = false; inference.current?.abort() }
  }, [])

  useEffect(() => {
    onPendingChange?.({ dirty, busy: busy || dictating })
  }, [busy, dictating, dirty, onPendingChange])

  useEffect(() => () => { onPendingChange?.({ dirty: false, busy: false }) }, [onPendingChange])

  useEffect(() => {
    const controller = new AbortController()
    void Promise.all([
      getRecruitmentRequesters(clientId, controller.signal),
      getJsonResult<Drop[]>(`/api/dropdowns?clientId=${clientId}`, [], { signal: controller.signal, toast: false, loader: false }),
      getJsonResult<WorkLocation[]>(`/api/recruitment/work-locations?clientId=${clientId}`, [], { signal: controller.signal, toast: false, loader: false }),
    ]).then(([requesters, masters, workLocations]) => {
      if (controller.signal.aborted) return
      const snapshot = { clientId, rows: requesters.data, status: requesters.ok ? 'ready' as const : 'error' as const, error: requesters.error }
      const activeLocations = workLocations.data.filter(row => row.isActive && row.clientId === clientId)
      setRequestOptions(recruitmentRequesterOptions(snapshot, clientId))
      setDepartments(masters.ok ? masters.data.filter(row => row.isActive && (!row.clientId || row.clientId === clientId) && row.type.toLowerCase() === 'department') : [])
      setLocations(activeLocations)
      const defaultRequester = recruitmentRequesterSelection(snapshot, clientId, form.getFieldValue('requesterUserId'), userId)
      if (defaultRequester) form.setFieldValue('requesterUserId', defaultRequester)
      const primaryLocation = activeLocations.length === 1 ? activeLocations[0] : activeLocations.find(row => row.isPrimary)
      if (primaryLocation && !form.getFieldValue('location')) form.setFieldValue('location', locationLabel(primaryLocation))
      setLookupResult({ key: lookupKey, error: requesters.ok ? '' : requesters.error || 'Could not load hiring managers.' })
    }).catch(() => {
      if (!controller.signal.aborted) setLookupResult({ key: lookupKey, error: 'Could not load role details.' })
    })
    return () => controller.abort()
  }, [clientId, form, lookupKey, userId])

  async function openWorkOrder() {
    setLinkOrder(true)
    if (workOrders.length || orderLoading) return
    setOrderError('')
    setOrderLoading(true)
    const result = await getJsonResult<RecruitmentWorkOrder[]>(`/api/recruitment/work-orders?clientId=${clientId}`, [], { toast: false, loader: false })
    if (!mounted.current) return
    setWorkOrders(result.data.filter(row => row.clientId === clientId && ['Draft', 'Active'].includes(row.status)))
    if (!result.ok) setOrderError(result.error || 'Could not load work orders.')
    setOrderLoading(false)
  }

  async function readSource(file: File) {
    if (!/\.(pdf|docx|txt)$/i.test(file.name) || file.size > 10 * 1024 * 1024) {
      setSourceMessage('Choose a PDF, DOCX or TXT up to 10 MB.')
      return
    }
    const attempt = ++sourceRequest.current
    setSourceFile(file)
    setTip('')
    setSourceDetails(null)
    setSourceMessage('')
    setSourceReading(true)
    setDirty(true)
    const response = await parseRecruitmentRequestDocument(file, clientId)
    if (!mounted.current || attempt !== sourceRequest.current) return
    setSourceReading(false)
    if (!response.ok || !response.data?.draft) {
      setSourceMessage(response.error || 'Could not read the JD. Enter the role details manually and keep the file attached.')
      return
    }

    const { draft, detectedFields, warnings } = response.data
    const detected = new Set(detectedFields)
    const metadata = sourceFieldMetadata(draft)
    const readFromSource = (field: keyof SaveRecruitmentRequisition) => detected.has(field) && metadata[field]?.sourceType === 'exact'
    setSourceDetails({
      ...draft,
      requiredSkills: readFromSource('requiredSkills') ? draft.requiredSkills : '',
      preferredSkills: readFromSource('preferredSkills') ? draft.preferredSkills : '',
      qualification: readFromSource('qualification') ? draft.qualification : '',
      certifications: readFromSource('certifications') ? draft.certifications : '',
    })
    const patch: Partial<RoleFields> = {}
    if (readFromSource('qualification')) patch.qualification = draft.qualification
    if (detected.has('positionTitle') && draft.positionTitle) patch.title = draft.positionTitle
    if (detected.has('department') && draft.department) patch.department = upperText(draft.department)
    if (detected.has('jobLocation') && draft.jobLocation) patch.location = upperText(draft.jobLocation)
    if (detected.has('numberOfOpenings') && draft.numberOfOpenings > 0) patch.openings = draft.numberOfOpenings
    const experience = detected.has('experienceRange') ? draft.experienceRange?.trim() || '' : ''
    const [minimumYears, maximumYears = minimumYears] = experienceYears(experience)
    if (minimumYears != null) { patch.experienceMin = minimumYears; patch.experienceMax = maximumYears }
    if (draft.salaryMax > 0 && (detected.has('salaryMax') || detected.has('salaryMin')) && (!draft.currency || upperText(draft.currency) === 'INR')) {
      patch.salaryBudget = draft.salaryMin > 0 && draft.salaryMin !== draft.salaryMax
        ? `${salaryFormat.format(draft.salaryMin)} – ${salaryFormat.format(draft.salaryMax)}` : salaryFormat.format(draft.salaryMax)
    }
    if (guided) {
      if (readFromSource('requiredSkills')) patch.skills = draft.requiredSkills
      if (readFromSource('preferredSkills')) patch.preferredSkills = draft.preferredSkills
      const jobText = roleDescriptionFromSource(draft.sourceParsedJson)
      if (jobText) patch.description = jobText
      for (const name of Object.keys(patch) as Array<keyof RoleFields>) if (edited.current.has(name)) delete patch[name]
      fill(patch, true)
    } else {
      for (const name of Object.keys(patch) as Array<keyof RoleFields>) if (form.isFieldTouched(name)) delete patch[name]
      form.setFieldsValue(patch)
    }
    const sourceSummary = Object.keys(patch).length ? 'JD details filled. Check the salary and location before publishing.' : warnings[0] || 'JD ready to attach. Complete the role fields to publish.'
    setSourceMessage(experience && minimumYears == null ? `${sourceSummary} Enter the JD experience range in years.` : sourceSummary)
  }

  async function attachSource(result: RecruitmentQRoleResult, file: File) {
    const configuration = await getEffectiveAttachmentConfigurationsResult(clientId, 'RECRUITMENT', 'HIRING_REQUEST')
    const field = configuration.ok ? findRecruitmentSourceAttachment(configuration.data) : undefined
    if (!field) return configuration.error || 'The source attachment field is unavailable.'
    const target = 'RECRUITMENT_REQUISITION'
    const id = result.requisition.id
    const existing = await getEntityAttachmentsResult(target, id)
    if (existing.ok && existing.data.some(row => row.fieldConfigurationId === field.id && row.isCurrent !== false && !row.isDeleted
      && row.originalFileName === file.name && row.fileSizeBytes === file.size)) return ''
    const upload = await uploadEntityAttachment(field.id, target, id, file, {}, () => undefined)
    return upload.ok ? '' : upload.error || 'Could not attach the source JD.'
  }

  async function save(values?: RoleFields) {
    if (savingGuard.current || busy || thinking || dictating) return
    if (guided && (step !== 'review' || !publicationReady(publication) || (!receipt && missing.length))) return
    const plan = guided ? publication : undefined
    if (!receipt && (!values || !annualBudget(values.salaryBudget))) return
    savingGuard.current = true
    setSaving(true)
    setError('')
    try {
      let result = receipt
      if (!receipt || (publication.mode !== 'draft' && receipt.job?.status !== 'Published')) {
        let response
        if (receipt) {
          response = await publishRecruitmentQRole(clientId, receipt.requisition.id, plan)
        } else if (values) {
          const budget = annualBudget(values.salaryBudget)!
          const location = upperText(values.location)
          // Only bind a specific office by name. The server resolves city-only
          // input against the full, current set of permitted work locations.
          const matchedLocations = locations.filter(row => upperText(row.name) === location)
          response = await createRecruitmentQRole({
            clientId, requestKey, ...budget,
            title: values.title.trim(), department: upperText(values.department), location,
            workLocationId: matchedLocations.length === 1 ? matchedLocations[0].id : undefined,
            workOrderId: values.workOrderId, openings: values.openings, experienceMin: values.experienceMin, experienceMax: values.experienceMax,
            priority: values.priority, requesterUserId: values.requesterUserId, notes: values.notes?.trim(), description: values.description.trim(),
            responsibilities: suggestedDuties(generatedRole, values),
            passScore: thresholds[1], rejectScore: thresholds[0], skills: terms(guided ? values.skills : sourceDetails?.requiredSkills),
            preferredSkills: terms(guided ? values.preferredSkills : sourceDetails?.preferredSkills),
            skillsReviewed: guided && (reviewedSkills.current || edited.current.has('preferredSkills')),
            qualification: values.qualification?.trim(), certifications: sourceDetails?.certifications, employmentType: sourceDetails?.employmentType,
            sourceDocumentName: sourceFile?.name,
          }, plan)
        }
        if (!mounted.current) return
        if (!response?.ok || !response.data?.requisition) throw new Error(response?.error || 'Could not confirm the save. Retry this card to reuse the same request.')
        result = response.data
        setReceipt(result)
      }
      if (!result) return
      if (sourceFile && !sourceStored) {
        const attachmentError = await attachSource(result, sourceFile)
        if (!mounted.current) return
        if (attachmentError) throw new Error(`${result.job?.status === 'Published' ? 'The job is published.' : 'The hiring need is saved.'} ${attachmentError}`)
        setSourceStored(true)
      }
      if (result.error) throw new Error(result.error)
      if (publication.mode !== 'draft' && result.job?.status !== 'Published') throw new Error('The hiring need is saved. Finish publishing to make it live.')
      onSaved(result)
    } catch (cause) {
      if (mounted.current) setError(cause instanceof Error ? cause.message : 'Could not save this role.')
    } finally {
      savingGuard.current = false
      if (mounted.current) setSaving(false)
    }
  }

  const addingJob = view === 'jobs'
  const saveButtonText = receipt && (receipt.job?.status === 'Published' || publication.mode === 'draft') ? 'Retry attachment'
    : publication.mode === 'draft' ? 'Save draft' : publication.mode === 'schedule' ? 'Schedule job' : 'Publish job'
  const requiredText = (label: string) => [{ required: true, whitespace: true, message: `Enter ${label}.` }]

  useEffect(() => { card.current?.scrollIntoView({ block: 'nearest' }) }, [])

  function fill(patch: Partial<RoleFields>, manual = false) {
    if (manual) for (const key of Object.keys(patch)) edited.current.add(key as keyof RoleFields)
    form.setFieldsValue(patch)
    setDirty(true)
    setStep(missingRoleSteps(form.getFieldsValue(), requestOptions)[0] ?? 'review')
  }

  function applySuggestions(patch: Partial<RoleFields>, source?: RoleSuggestion) {
    setGeneratedRole(patch.description ? source : undefined)
    const city = locations.length === 1 ? locations[0] : locations.find(row => row.isPrimary)
    if (!scoreRevision.current) setThresholds([30, 60])
    setCriteria('')
    reviewedSkills.current = false
    fill(replacementFields(patch, generated.current, edited.current, city && locationLabel(city)))
    generated.current = Object.keys(patch) as (keyof RoleFields)[]
    setPublication({ mode: 'draft' })
  }

  async function draftBrief(atsOnly = false) {
    const input = (atsOnly ? criteria : brief).trim()
    if (!input || busy || dictating || inference.current) return
    const withAts = atsOnly || /\b(ats|scoring|shortlist|reject|cutoff)\b|स्कोर|एटीएस|शॉर्टलिस्ट|रिजेक्ट/i.test(input)
    const controller = new AbortController()
    inference.current = controller
    const revision = scoreRevision.current
    const initial = form.getFieldsValue()
    const started = performance.now()
    setElapsed(undefined)
    const timer = window.setTimeout(() => {
      if (inference.current !== controller) return
      setInBackground(true)
      if (!atsOnly) setStep('all')
    }, 12000)
    setThinking(true); setTip(''); setError('')
    try {
      const response = await suggestRecruitmentQRole(clientId, input, controller.signal, atsOnly, atsOnly ? values.title : undefined)
      if (controller.signal.aborted) return
      if (!response.ok || !response.data) {
        setError(response.error || 'FrevoPilot is unavailable. Keep this brief and fill the missing details.')
        return
      }
      const result = response.data
      setElapsed((performance.now() - started) / 1000)
      const current = form.getFieldsValue()
      const patch = suggestedFields(result, atsOnly ? new Set() : edited.current)
      for (const k of Object.keys(patch) as (keyof RoleFields)[]) {
        if (initial[k] !== current[k] || (atsOnly && !['skills', 'preferredSkills', 'qualification', 'experienceMin', 'experienceMax'].includes(k))) delete patch[k]
      }
      const hasScores = withAts && (result.passScore != null || result.rejectScore != null)
      const scores = hasScores && revision === scoreRevision.current ? suggestedThresholds(result, !atsOnly && !revision ? [30, 60] : thresholds) : undefined
      if (!Object.keys(patch).length && !hasScores && !withAts) {
        setTip('No new details found. Try a more specific brief or fill the card manually.')
        return
      }
      if (atsOnly) {
        form.setFieldsValue(patch)
        for (const k of Object.keys(patch) as (keyof RoleFields)[]) edited.current.add(k)
        setDirty(true)
      } else if (Object.keys(patch).length) applySuggestions(patch, result)
      if (scores) setThresholds(scores)
      if (withAts) setStep('ats')
      setTip(scores === null ? 'Check both cutoffs. The shortlist score must be higher than the rejection score.'
        : withAts && !hasScores ? 'Cutoffs unchanged. Review the criteria below or set the scores manually.'
        : 'Review the FrevoPilot suggestions before saving.')
    } catch {
      if (!controller.signal.aborted) setError('FrevoPilot is unavailable. Fill the card manually or retry.')
    } finally {
      window.clearTimeout(timer)
      if (inference.current === controller) { inference.current = null; setThinking(false); setInBackground(false) }
    }
  }

  function close() {
    if (busy) return
    if (!dirty || receipt) { onClose(); return }
    modal.confirm({ centered: true, title: 'Discard this unsaved card?', content: values.title || clientName,
      okText: 'Discard', cancelText: 'Keep editing', onOk: onClose })
  }

  const next = missing[0] ?? 'review'
  const all = !guided || step === 'all'
  const review = step === 'review'
  const locked = busy || !!receipt
  function chooseScores(low: number, high: number) {
    if (low >= high) return
    scoreRevision.current++
    setThresholds([low, high])
    setDirty(true)
  }
  const selectedSkills = new Set([...(terms(values.skills) || []), ...(terms(values.preferredSkills) || [])].map(upperText))
  const availableSkills = skillOptions.filter(skill => !selectedSkills.has(upperText(skill)))
  const quickChoices: { label: string; patch: Partial<RoleFields> }[] =
    step === 'experience' ? [[0, 1], [1, 3], [3, 5], [5, 8]].map(([min, max]) => ({ label: min + '–' + max + ' years', patch: { experienceMin: min, experienceMax: max } }))
    : step === 'openings' ? [1, 2, 5, 10].map(openings => ({ label: String(openings), patch: { openings } }))
    : step === 'department' ? optionsFor(departments.map(d => d.value)).slice(0, 4).map(({ value }) => ({ label: value, patch: { department: value } }))
    : step === 'location' ? optionsFor(locations.map(locationLabel)).slice(0, 4).map(({ value }) => ({ label: value, patch: { location: value } }))
    : step === 'salaryBudget' ? ['3–5 LPA', '5–8 LPA', '8–12 LPA', '12–18 LPA'].map(salaryBudget => ({ label: salaryBudget, patch: { salaryBudget } }))
    : []
  const ask = (key: GuideStep) => {
    setError('')
    setStep(key)
    if (key === 'workOrderId' && !linkOrder) void openWorkOrder()
  }
  const title = addingJob ? 'New job' : 'Add hiring need'
  const frozen = receipt && (receipt.job?.status === 'Published' || publication.mode === 'draft')
  const roleForm = (
    <Form className="recruitment-q-role-form" form={form} layout="vertical" requiredMark={false} scrollToFirstError={!guided} disabled={locked}
      onValuesChange={changed => { for (const key of Object.keys(changed)) edited.current.add(key as keyof RoleFields); setDirty(true) }}
      onFinish={fields => void save(fields)} onFinishFailed={guided ? () => ask('all') : undefined}
      initialValues={{ openings: 1, priority: 'Normal', ...(!guided && { experienceMin: 0, experienceMax: 0 }) }}>
      {lookupError && <Alert type="warning" showIcon message={lookupError} action={<Button size="small" onClick={() => setLookupAttempt(value => value + 1)}>Retry</Button>} />}
      {error && <Alert type="error" showIcon message={error} />}
      <div className="recruitment-q-fields" data-focus={!all || undefined}>
        <Form.Item hidden={!all && step !== 'title'} name="title" label={addingJob ? 'Job title' : 'Role needed'} className="recruitment-q-field-wide" rules={requiredText('the role')}><Input maxLength={180} placeholder="e.g. Sales Manager" /></Form.Item>
        <Form.Item hidden={!all} label={<RecruitmentQFilterLabel kind="client">Client</RecruitmentQFilterLabel>} htmlFor="recruitment-q-role-client"><Input id="recruitment-q-role-client" readOnly value={clientName} /></Form.Item>
        <Form.Item hidden={!all && step !== 'department'} name="department" label={<RecruitmentQFilterLabel kind="department">Team / department</RecruitmentQFilterLabel>} rules={requiredText('the department')} getValueFromEvent={value => String(value || '').toUpperCase()}>
          <AutoComplete options={optionsFor(departments.map(row => row.value))} filterOption={suggestMasterOption} maxLength={120} popupClassName="recruitment-q-role-options" />
        </Form.Item>
        <Form.Item hidden={!all && step !== 'openings'} name="openings" label="How many people?" rules={[{ required: true, type: 'number', min: 1, max: 999, message: 'Enter 1 to 999 openings.' }]}><InputNumber min={1} max={999} precision={0} /></Form.Item>
        <Form.Item hidden={!all && step !== 'location'} name="location" label={<RecruitmentQFilterLabel kind="location">City</RecruitmentQFilterLabel>} rules={requiredText('the city')} getValueFromEvent={value => String(value || '').toUpperCase()}>
          <AutoComplete options={optionsFor(locations.flatMap(row => [row.name, row.city]))} filterOption={suggestMasterOption} maxLength={160} popupClassName="recruitment-q-role-options" />
        </Form.Item>
        <Form.Item hidden={!all && !showAts && step !== 'qualification'} name="qualification" label="Qualification required" className="recruitment-q-field-wide">
          <AutoComplete allowClear options={optionsFor(['MBA', 'BBA', 'B.Com', 'B.Tech', 'MCA', 'B.Sc', ...seeds.map(s => s.qualification || '')])}
            filterOption={suggestMasterOption} placeholder="Type a qualification or leave blank if none is required">
            <Input maxLength={180} />
          </AutoComplete>
        </Form.Item>
        <Form.Item hidden={!all && !showAts && step !== 'experience'} name="experienceMin" label="Least years of work" rules={[{ required: true, type: 'number', min: 0, message: 'Enter the minimum years.' }]}><RecruitmentExperienceInput unit="years" min={0} max={60} step={0.5} /></Form.Item>
        <Form.Item hidden={!all && !showAts && step !== 'experience'} name="experienceMax" label="Most years of work" dependencies={['experienceMin']} rules={[{ required: true, type: 'number', min: 0, message: 'Enter the maximum years.' }, ({ getFieldValue }) => ({
          validator: (_rule, value) => value == null || value >= Number(getFieldValue('experienceMin') || 0) ? Promise.resolve() : Promise.reject(new Error('Use at least the minimum years.')),
        })]}><RecruitmentExperienceInput unit="years" min={0} max={60} step={0.5} /></Form.Item>
        <Form.Item hidden={!all && step !== 'salaryBudget'} name="salaryBudget" label="Salary budget (INR per year)" rules={[{ required: true, message: 'Enter the salary budget.' }, {
          validator: (_rule, value) => !value || annualBudget(value) ? Promise.resolve() : Promise.reject(new Error('Enter an annual amount or a range such as ₹8–12 LPA.')),
        }]}><Input maxLength={80} placeholder="e.g. ₹8–12 LPA" /></Form.Item>
        <Form.Item hidden={!all && step !== 'priority'} name="priority" label={<RecruitmentQFilterLabel kind="priority">How urgent?</RecruitmentQFilterLabel>} rules={[{ required: true }]}><Select popupClassName="recruitment-q-role-options" options={[{ value: 'High', label: 'Urgent' }, { value: 'Normal', label: 'Normal' }, { value: 'Low', label: 'Can wait' }]} /></Form.Item>
        <Form.Item hidden={!all && step !== 'requesterUserId'} name="requesterUserId" label={<RecruitmentQFilterLabel kind="manager">Who is asking? (manager)</RecruitmentQFilterLabel>} className="recruitment-q-field-wide" rules={[{ required: true, message: 'Select an authorized manager.' }]}>
          <Select showSearch loading={lookupsLoading} optionFilterProp="label" options={requestOptions} placeholder="Search managers" popupClassName="recruitment-q-role-options" notFoundContent={lookupsLoading ? 'Loading managers…' : 'No matching manager'} />
        </Form.Item>
        <Form.Item hidden={!all && step !== 'notes'} name="notes" label="Notes" className="recruitment-q-field-wide"><Input.TextArea rows={2} maxLength={2000} /></Form.Item>
        <Form.Item hidden={!all && step !== 'description'} name="description" label="About the job" className="recruitment-q-field-wide" extra={`${words} / ${minimumDescriptionWords} words minimum`} rules={[
          { required: true, whitespace: true, message: 'Describe the job in at least 30 words.' },
          { validator: (_rule, value) => !value || wordCount(value) >= minimumDescriptionWords ? Promise.resolve() : Promise.reject(new Error('Write at least 30 words about the job.')) },
        ]}><Input.TextArea autoSize={{ minRows: 4, maxRows: 10 }} maxLength={8000} /></Form.Item>
        {guided && <Form.Item hidden={!all && !showAts && step !== 'skills'} name="skills" label="Required skills" className="recruitment-q-field-wide">
          <Input.TextArea autoSize={{ minRows: 2, maxRows: 4 }} placeholder="Separate skills with commas" maxLength={2000} />
        </Form.Item>}
        {guided && <Form.Item hidden={!all && !showAts && step !== 'skills'} name="preferredSkills" label="Preferred skills" className="recruitment-q-field-wide">
          <Input.TextArea autoSize={{ minRows: 1, maxRows: 4 }} placeholder="Optional skills, separated by commas" maxLength={2000} />
        </Form.Item>}
        {linkOrder && <Form.Item hidden={!all && step !== 'workOrderId'} name="workOrderId" label={<RecruitmentQFilterLabel kind="workOrder">Work order</RecruitmentQFilterLabel>} className="recruitment-q-field-wide" extra={orderError}>
          <Select allowClear showSearch optionFilterProp="label" loading={orderLoading} placeholder="Use internal work order" popupClassName="recruitment-q-role-options" options={workOrders.map(row => ({ value: row.id, label: [row.workOrderNumber, row.subject].filter(Boolean).join(' · ') }))} />
        </Form.Item>}
      </div>
      {(step === 'brief' || all || sourceFile) && <Space wrap className="recruitment-q-source-actions">
        <Button size="small" icon={<FileAddOutlined />} disabled={thinking || dictating || locked} loading={sourceReading} onClick={() => uploadInput.current?.click()}>Prefill from JD</Button>
        <input hidden ref={uploadInput} type="file" accept=".pdf,.docx,.txt" aria-label="Job description file" onChange={event => {
          const file = event.currentTarget.files?.[0]
          event.currentTarget.value = ''
          if (file) void readSource(file)
        }} />
        {sourceFile && <Tag closable={!busy && !receipt} onClose={() => { setSourceFile(null); setSourceDetails(null); setSourceMessage('') }}>{sourceFile.name}{sourceStored ? ' · Attached' : ''}</Tag>}
        {!linkOrder && <Button size="small" type="text" icon={<LinkOutlined />} onClick={() => guided ? ask('workOrderId') : void openWorkOrder()}>Link work order</Button>}
      </Space>}
      {sourceMessage && <Typography.Paragraph type="secondary" className="recruitment-q-source-message">{sourceMessage}</Typography.Paragraph>}
      {(step === 'ats' || all) && <details className="recruitment-q-ats-thresholds" open={step === 'ats'}>
        <summary>ATS score thresholds</summary>
        <Slider {...thresholdHandleLabels} range min={0} max={100} value={thresholds} disabled={busy || Boolean(receipt)}
          onChange={value => chooseScores(value[0], value[1])} />
        {showAts && <div className="role-extras">
          {[[20, 50], [30, 60], [40, 75]].map(([low, high]) => <Button size="small" key={low}
            onClick={() => chooseScores(low, high)}>{low}% / {high}%</Button>)}
        </div>}
        <Typography.Text type="secondary">Suggest reject ≤ {thresholds[0]}% · Suggest shortlist ≥ {thresholds[1]}% · Recruiter decides</Typography.Text>
      </details>}
    </Form>
  )
  if (!guided) {
    const actionLabel = receipt?.job?.status === 'Published' ? 'Retry attachment' : receipt ? 'Finish publishing'
      : addingJob ? 'Save and make it live' : 'Save and publish hiring need'
    return <Modal open centered width={672} rootClassName="recruitment-q-role-overlay" className="recruitment-q-modal recruitment-q-role-editor"
      title={title} onCancel={onClose} closable={!busy} keyboard={!busy} maskClosable={false}
      footer={<Button block type="primary" className="recruitment-q-role-publish" loading={saving} disabled={sourceReading || (!receipt && lookupsLoading)}
        onClick={() => receipt ? void save() : form.submit()}>{actionLabel}</Button>}>
      {roleForm}
    </Modal>
  }

  return <article className="role-guide recruitment-q-glass" aria-label={title} ref={card}>
    {modalHolder}
    <RoleGuideCard client={clientName} values={values} job={addingJob} step={step} missing={missing} disabled={locked || dictating}
      requester={requestOptions.find(o => o.value === values.requesterUserId)?.label} thresholds={thresholds} choose={ask} />
    <div className="role-guide-side">
      <header>
        <span className="role-bot"><WorkspaceIcon icon="pilot"><RobotOutlined /></WorkspaceIcon></span>
        <div><small>FrevoPilot · {clientName}</small><h3>{guideSteps[step][1]}</h3></div>
        <Button type="text" aria-label="Close card" icon={<CloseOutlined />} onClick={close} disabled={busy} />
      </header>
      {thinking && <div className="role-brief-actions" role="status">
        <small>{inBackground ? 'FrevoPilot is still working. You can edit the fields now. Your changes take priority.' : 'FrevoPilot is reading your instructions…'}</small>
        <Button onClick={() => { inference.current?.abort(); inference.current = null; setThinking(false); setInBackground(false) }}>Stop</Button>
      </div>}
      {showAts && <div className="role-brief">
        <Input.TextArea aria-label="ATS instructions" rows={2} maxLength={2000} value={criteria} disabled={locked || thinking}
          placeholder="Shortlist at 75%, reject at 35%. Require SQL and Excel. Prefer Power BI."
          onChange={e => { setCriteria(e.target.value); setDirty(true) }} />
        <div className="role-brief-actions">
          <FrevoPilotMic key="ats" purpose="hiring" clientId={clientId} value={criteria} onChange={text => { setCriteria(text); setDirty(true) }} onBusy={setDictating} disabled={locked || thinking} />
          <Button type="primary" disabled={!criteria.trim() || dictating || thinking || locked} onClick={() => void draftBrief(true)}>Apply ATS with FrevoPilot</Button>
        </div>
        <small>Or edit below. Skills, qualification and experience also update this role.</small>
        {skillError && <small role="status">JD suggestions unavailable. You can still enter skills below.</small>}
        {!!availableSkills.length && <div className="role-extras">
          <small>From this JD · add as</small>
          <Select aria-label="Add suggested skills as" size="small" value={skillTarget} disabled={locked} onChange={setSkillTarget}
            options={[{ label: 'Required', value: 'skills' }, { label: 'Preferred', value: 'preferredSkills' }]} />
          {availableSkills.map(skill => <Button key={skill} size="small" disabled={locked} onClick={() => {
            edited.current.add(skillTarget)
            form.setFieldValue(skillTarget, [...(terms(values[skillTarget]) || []), skill].join(', '))
            setDirty(true)
          }}>+ {skill}</Button>)}
        </div>}
      </div>}
      {step === 'brief' && <div className="role-brief">
        <Input.TextArea aria-label="Hiring brief" rows={3} maxLength={2000} value={brief} disabled={locked || thinking}
          placeholder="e.g. Hire 2 QA engineers in Noida for the Engineering team. 3–5 years, SQL and API testing, ₹8–12 LPA."
          onChange={e => { setBrief(e.target.value); setDirty(true) }} />
        <div className="role-brief-actions">
          <FrevoPilotMic key="brief" purpose="hiring" clientId={clientId} value={brief} onChange={text => { setBrief(text); setDirty(true) }} onBusy={setDictating} disabled={locked || thinking} />
          <Button type="primary" loading={thinking} disabled={dictating || !brief.trim() || lookupsLoading || sourceReading} onClick={() => void draftBrief()}>
            {thinking ? 'Filling card…' : 'Fill with FrevoPilot'}
          </Button>
          {!thinking && <Button disabled={locked || dictating} onClick={() => ask(next)}>{missing.length ? 'Fill manually' : 'Review'}</Button>}
          {!brief && <Button type="link" disabled={locked} onClick={() => {
            setBrief('Hire 2 QA Engineers for the Engineering team in Noida. 3–5 years of experience in SQL and API testing. Budget ₹8–12 LPA. They will test releases, investigate defects and automate regression tests.')
            setDirty(true)
          }}>Try example</Button>}
        </div>
        {!!seeds.length && <Select showSearch value={undefined} aria-label="Reuse a role" disabled={locked || dictating || thinking || lookupsLoading} placeholder="Or start with an existing role" optionFilterProp="label"
          options={seeds.map((seed, index) => ({ value: index, label: [seed.title, seed.department, seed.location].filter(Boolean).join(' · ') }))}
          onChange={(index: number) => {
            const patch = roleSeedValues(seeds[index])
            for (const k of Object.keys(patch) as (keyof RoleFields)[]) if (patch[k] == null || patch[k] === '' || edited.current.has(k)) delete patch[k]
            setElapsed(undefined)
            applySuggestions(patch); setTip('Reused role details. Review them for this opening.')
          }} />}
      </div>}
      {tip && <small className="role-guide-tip" role="status">{tip}{elapsed !== undefined && <span> · {elapsed.toFixed(1)} s</span>}</small>}
      {roleForm}
      {!!quickChoices.length && <div className="role-extras">{quickChoices.map(c => <Button size="small" key={c.label} disabled={locked}
        onClick={() => fill(c.patch, true)}>{c.label}</Button>)}</div>}
      {review && <>
        <div className="role-review">
          <b>{values.title} · {values.openings} opening{values.openings === 1 ? '' : 's'}</b>
          <strong>About the job</strong>
          <p>{description}</p>
          {!!duties.length && <div><strong>Responsibilities</strong>
            <ul>{duties.map(duty => <li key={duty}>{duty}</li>)}</ul></div>}
          {values.skills && <p>Required skills · {values.skills}</p>}
          {values.preferredSkills && <p>Preferred skills · {values.preferredSkills}</p>}
          <div className="role-extras"><b>Set up ATS for this role?</b>
            <Button size="small" disabled={locked} onClick={() => ask('ats')}>Review criteria · {thresholds[0]}% / {thresholds[1]}%</Button>
          </div>
          {values.qualification && <p>Qualification · {values.qualification}</p>}
          {values.notes && <p>Notes · {values.notes}</p>}
          <RoleQuestions values={values} />
        </div>
        {canPublish ? <PublicationChoice value={publication} disabled={busy || !!frozen} allowDraft={!receipt}
          onChange={p => { setPublication(p); setDirty(true) }} /> : <p>Save as a draft for a publisher to review.</p>}
      </>}
      {step !== 'brief' && <footer className="role-guide-actions">
        {!receipt && <Button type="text" disabled={locked || dictating || thinking} onClick={() => ask('brief')}>FrevoPilot</Button>}
        {review && (!missing.length || receipt) ? <Button type="primary" loading={saving}
          disabled={busy || thinking || dictating || !publicationReady(publication) || (!receipt && lookupsLoading)}
          onClick={() => receipt ? void save() : form.submit()}>{saveButtonText}</Button>
          : <Button type="primary" disabled={locked || dictating || lookupsLoading} icon={<ArrowRightOutlined />}
            onClick={() => {
              if (step === next) void form.validateFields(step === 'experience' ? ['experienceMin', 'experienceMax'] : [next as keyof RoleFields]).catch(() => {})
              else ask(next)
            }}>{missing.length ? step === next ? 'Continue' : 'Next missing detail' : 'Review & finish'}</Button>}
      </footer>}
    </div>
  </article>
}
