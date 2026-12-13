import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Alert, Button, Drawer, Dropdown, Form, Input, InputNumber, Select, Space, Spin, Tabs, Tag } from 'antd'
import { DownloadOutlined, FileTextOutlined, MessageOutlined, ReloadOutlined, RobotOutlined, UploadOutlined } from '@ant-design/icons'
import DataTable, { type Column } from './DataTable'
import FileDropZone from './FileDropZone'
import { PageHeaderPortal } from './layout/AppPageHeader'
import { createRosterJobDescription, createRosterJobDescriptions, editDocumentRoster, getDocumentRoster, getDocumentTemplates, getRosterJobDescription, getRosterJobDescriptions, getRosterSigningAsset, getRosterWorkLocations, linkRosterWorkLocation, prepareDocumentTemplates, releaseRosterLetters, removeRosterSigningAsset, uploadDocumentRoster, uploadRosterSigningAsset, type DocumentRosterRow, type DocumentTemplate, type RosterImportResult, type RosterImportSettings, type RosterJobDescription, type RosterJobDescriptionLink, type RosterPreview, type RosterSheet, type RosterSigningAsset } from '../services/recruitmentDocumentService'
import { filterRosterRows, mergeRosterSelection, rosterLocationName, rosterGeneratedField, rosterPermissions, rosterReleaseReady, selectedRosterRows, signingAssetFileError } from '../utils/recruitmentRosterOperations'
import { canEmailRosterRow, filterRosterMail, rosterMailCounts, rosterMailStatus, wasRosterOfferSent, type RosterMailTab } from '../utils/recruitmentRosterMail'
import { useAuthSession } from './AuthGate'
import { useSessionPreference } from '../hooks/useRecruitmentPreferences'
import type { WorkLocation } from '../types/payroll'
import './RecruitmentDocumentRoster.css'
import RecruitmentOfferMail from './RecruitmentOfferMail'
import RecruitmentMailConversation from './RecruitmentMailConversation'
import { RosterOfferPreview } from './OfferLetterPreview'
import RecruitmentOfferEmailStatus, { offerEmailRowClass, rosterOfferEmailState } from './RecruitmentOfferEmailStatus'
import { RecruitmentOfferResumeActions } from './RecruitmentOfferResumeActions'
import { hasRecruitmentPermission } from '../utils/requisitionAccess'
import { downloadRosterImportTemplate, isRosterImportTemplate, templateRosterMapping } from '../utils/recruitmentRosterTemplate'
import RecruitmentRosterExchangeDrawer from './RecruitmentRosterExchangeDrawer'
import RecruitmentOfferDeleteAction from './RecruitmentOfferDeleteAction'
import { canHardDeleteRecruitmentOffers } from '../utils/recruitmentOfferDeletion'
import { canCreateHiringRequests } from '../utils/requisitionAccess'
import RecruitmentOfferSetupAssistant from './RecruitmentOfferSetupAssistant'
import AgenticAssistant from './agentic/AgenticAssistant'
import { agenticResolvedValue } from './agentic/agenticFlow'
import { useRegisterAgenticAction } from './agentic/AgenticModeProvider'
import { useRecruitmentAgenticTask } from './agentic/RecruitmentAgenticContext'
import type { RosterExchangeMode, RosterExchangeResult } from '../services/recruitmentRosterExchangeService'
import RecruitmentOfferSalaryBreakdown, { offerSalaryAmounts } from './RecruitmentOfferSalaryBreakdown'
import RecruitmentQEditField from './recruitment-q/RecruitmentQEditField'
import RecruitmentQEditorDrawer from './recruitment-q/RecruitmentQEditorDrawer'
type AgenticBulkRosterMode = RosterExchangeMode | 'Release'

export default function RecruitmentDocumentRosterLauncher({ clientId, onChanged, openRequest = 0 }: { clientId: number; onChanged: () => Promise<void>; openRequest?: number }) {
  const session = useAuthSession()
  const permissions = rosterPermissions(session?.user.permissions || [])
  const canOpen = permissions.canImport || permissions.canManageOffers || permissions.canRelease
  const accessScope = JSON.stringify([session?.user.id, session?.user.clientAccessMode, session?.user.assignedClientIds, session?.user.recruitmentScopeMode, session?.user.recruitmentLocationIds])
  const [state, setState] = useState<{ clientId: number; templates: DocumentTemplate[]; loading: boolean; error: string }>({ clientId: 0, templates: [], loading: false, error: '' })
  const [open, setOpen] = useState(false)
  const [assistantRequest, setAssistantRequest] = useState(0)
  const [bulkRequest, setBulkRequest] = useState<{ request: number; mode: AgenticBulkRosterMode } | null>(null)
  const bulkSequence = useRef(0)
  const requestVersion = useRef(0)
  const loadTemplates = useCallback(async (initialize: boolean) => {
    const version = ++requestVersion.current
    setState({ clientId, templates: [], loading: true, error: '' })
    try {
      const result = await (initialize ? prepareDocumentTemplates(clientId, accessScope) : getDocumentTemplates(clientId))
      if (version !== requestVersion.current) return
      const error = !result.ok ? result.error || 'Unable to prepare offer letters.'
        : initialize && !result.data.length ? 'No offer template is available. Retry to prepare this client’s default template.' : ''
      setState({ clientId, templates: result.ok ? result.data : [], loading: false, error })
    } catch (error) {
      if (version === requestVersion.current) setState({ clientId, templates: [], loading: false, error: error instanceof Error ? error.message : 'Unable to prepare offer letters.' })
    }
  }, [clientId, accessScope])
  useEffect(() => {
    setOpen(false)
    setAssistantRequest(0)
    setBulkRequest(null)
    if (clientId > 0 && canOpen) void loadTemplates(false)
    return () => { requestVersion.current++ }
  }, [clientId, canOpen, loadTemplates])
  useEffect(() => {
    if (openRequest > 0 && clientId > 0 && canOpen) { setOpen(true); void loadTemplates(true) }
  }, [openRequest, clientId, canOpen, loadTemplates])
  useRegisterAgenticAction(clientId > 0 && (permissions.canImport || permissions.canManageOffers) ? {
    id: 'recruitment-hiring-setup', title: 'Set up imported hiring', description: 'Work order, JD and hiring journey from imported offers',
    run: () => { setAssistantRequest(value => value + 1); setOpen(true); void loadTemplates(true) },
  } : null)
  const launchBulk = (mode: AgenticBulkRosterMode) => {
    setBulkRequest({ request: ++bulkSequence.current, mode }); setOpen(true)
    if (state.clientId !== clientId || !state.templates.length) void loadTemplates(true)
  }
  const bulkImport = useRecruitmentAgenticTask({ id: 'bulk-offer-import', clientId, enabled: canOpen && permissions.canImport,
    ready: clientId > 0 && !state.loading, run: context => { if (context.clientId === clientId) launchBulk('Insert') } })
  const canCorrectMaster = session?.user.permissions.some(permission => ['employees.manage', 'settings.manage'].includes(permission)) || false
  const bulkUpdate = useRecruitmentAgenticTask({ id: 'bulk-offer-update', clientId, enabled: canOpen && canCorrectMaster,
    ready: clientId > 0 && !state.loading, run: context => { if (context.clientId === clientId) launchBulk('Update') } })
  const bulkRelease = useRecruitmentAgenticTask({ id: 'bulk-offer-release', clientId, enabled: canOpen && permissions.canRelease,
    ready: clientId > 0 && !state.loading, run: context => { if (context.clientId === clientId) launchBulk('Release') } })
  const closeRoster = () => { setOpen(false); setBulkRequest(null); bulkImport.cancel(); bulkUpdate.cancel(); bulkRelease.cancel() }
  const completedBulk = (mode: RosterExchangeMode, result: RosterExchangeResult) => {
    const task = mode === 'Insert' ? bulkImport : bulkUpdate
    if (!task.active) return
    setOpen(false); setBulkRequest(null)
    task.complete(`${result.inserted} inserted · ${result.updated} updated · ${result.unchanged} unchanged · ${result.skipped} skipped.`)
  }
  const completedRelease = (text: string) => {
    if (!bulkRelease.active) return
    setOpen(false); setBulkRequest(null)
    bulkRelease.complete(text, undefined, { suggestNext: false })
  }
  if (!clientId || !canOpen) return null
  const ready = state.clientId === clientId && !state.loading && state.templates.length > 0
  return <><PageHeaderPortal slot="recruitment-page-controls"><Button className="offer-header-action offer-header-action--roster" icon={<FileTextOutlined />} onClick={() => { setOpen(true); void loadTemplates(true) }}>Employee lists &amp; offer letters</Button></PageHeaderPortal>
    {open && (ready ? <RecruitmentDocumentRoster key={clientId} clientId={clientId} templates={state.templates} initialAssistant={assistantRequest} bulkRequest={bulkRequest} onBulkComplete={completedBulk} onBulkReleaseComplete={completedRelease} onBulkCancel={closeRoster} onClose={closeRoster} onChanged={async () => { window.dispatchEvent(new Event('recruitment:roster-changed')); await onChanged() }} /> : <Drawer open title="Employee lists & offer letters" width="min(1380px, 98vw)" onClose={closeRoster} footer={<Button onClick={closeRoster}>Close</Button>}>
      {state.clientId === clientId && state.error ? <Alert type="error" showIcon message={state.error} action={<Button onClick={() => void loadTemplates(true)}>Retry</Button>} /> : <Space><Spin size="small" /><span>Preparing offer letters…</span></Space>}
    </Drawer>)}</>
}

function RecruitmentDocumentRoster({ clientId, templates, onClose, onChanged, initialAssistant = 0, bulkRequest, onBulkComplete, onBulkReleaseComplete, onBulkCancel }: { clientId: number; templates: DocumentTemplate[]; onClose: () => void; onChanged: () => Promise<void>; initialAssistant?: number;
  bulkRequest?: { request: number; mode: AgenticBulkRosterMode } | null; onBulkComplete?: (mode: RosterExchangeMode, result: RosterExchangeResult) => void; onBulkReleaseComplete?: (text: string) => void; onBulkCancel?: () => void }) {
  const session = useAuthSession()
  const canHardDelete = canHardDeleteRecruitmentOffers(session?.user)
  const { canManageOffers, canImport, canRelease } = rosterPermissions(session?.user.permissions || [])
  const canUploadResume = hasRecruitmentPermission(session?.user, 'recruitment.candidate.manage')
    && Boolean(session?.user.permissions.some(permission => ['recruitment.manage', 'settings.manage', 'attachment.recruitment.upload'].includes(permission)))
  const preferenceScope = `recruitment.document-roster:${session?.user.id}:${clientId}`
  const [rows, setRows] = useState<DocumentRosterRow[]>([]), [loading, setLoading] = useState(false), [busy, setBusy] = useState(false), [error, setError] = useState('')
  const [noticeState, setNoticeState] = useState<{ message: string; type: 'success' | 'info' | 'warning' }>({ message: '', type: 'success' })
  const notice = noticeState.message
  const setNotice = (message: string, type: 'success' | 'info' | 'warning' = 'success') => setNoticeState({ message, type })
  const [group, setGroup] = useSessionPreference(`${preferenceScope}:group`, ''), [workLocationFilter, setWorkLocationFilter] = useSessionPreference(`${preferenceScope}:work-location`, 0)
  const [search, setSearch] = useSessionPreference(`${preferenceScope}:search`, '')
  const [mailTab, setMailTab] = useSessionPreference<RosterMailTab>(`${preferenceScope}:mail-tab`, 'Not sent')
  const [selected, setSelected] = useSessionPreference<number[]>(`${preferenceScope}:selection`, []), [importOpen, setImportOpen] = useState(false)
  const [correcting, setCorrecting] = useState(false)
  const [assistantEntry, setAssistantEntry] = useState(false), [assistantIds, setAssistantIds] = useState<number[] | null>(null), [assistantBusy, setAssistantBusy] = useState(false), [loaded, setLoaded] = useState(false)
  const handledAssistant = useRef(0)
  const handledBulk = useRef(0)
  const canCorrectMaster = session?.user.permissions.some(p => ['employees.manage', 'settings.manage'].includes(p)) || false
  const [locations, setLocations] = useState<WorkLocation[]>([]), [locationError, setLocationError] = useState('')
  const [linkOpen, setLinkOpen] = useState(false), [linkLocationId, setLinkLocationId] = useState<number | undefined>()
  const [signatureOpen, setSignatureOpen] = useState(false)
  const [mailRequest, setMailRequest] = useState<{ ids: number[]; retryFailed: boolean; resend?: boolean } | null>(null)
  const [conversationRowId, setConversationRowId] = useState<number | null>(null)
  const [mobileFilters, setMobileFilters] = useState(false)
  const [edit, setEdit] = useState<DocumentRosterRow | null>(null)
  const [jdLinks, setJdLinks] = useState<RosterJobDescriptionLink[]>([]), [jdError, setJdError] = useState('')
  const [positionNames, setPositionNames] = useState<Record<string, string>>({})
  const [jdDetails, setJdDetails] = useState<RosterJobDescription | null>(null), [jdLoadingId, setJdLoadingId] = useState<number | null>(null)
  const canCreateJd = (canImport || canManageOffers) && canCreateHiringRequests(session?.user)
  const alive = useRef(true)
  const loadGeneration = useRef(0)
  useEffect(() => { alive.current = true; return () => { alive.current = false } }, [])
  const load = async () => {
    const generation = ++loadGeneration.current
    setLoading(true)
    try {
      const [r, locationResult, jdResult] = await Promise.all([getDocumentRoster(clientId), getRosterWorkLocations(clientId), getRosterJobDescriptions(clientId)])
      if (!alive.current || generation !== loadGeneration.current) return
      if (!r.ok) setError(r.error || 'Unable to load employee lists.')
      else { setRows(r.data); setSelected(current => current.filter(id => r.data.some(row => row.id === id))); setLoaded(true); setError('') }
      if (locationResult.ok) { setLocations(locationResult.data); setLocationError('') }
      else { setLocations([]); setLocationError(locationResult.error || 'Unable to load permitted work locations.') }
      if (jdResult.ok) { setJdLinks(jdResult.data); setJdError('') }
      else { setJdLinks([]); setJdError(jdResult.error || 'Unable to load job descriptions.') }
    }
    catch (e) { if (alive.current && generation === loadGeneration.current) setError(e instanceof Error ? e.message : 'Unable to load employee lists.') }
    finally { if (alive.current && generation === loadGeneration.current) setLoading(false) }
  }
  useEffect(() => { void load() }, [clientId]) // scope is remounted when the selected client changes
  useEffect(() => {
    const refresh = () => { if (!edit && !busy && !importOpen && !correcting) void load() }
    window.addEventListener('focus', refresh)
    window.addEventListener('employees:changed', refresh)
    return () => { window.removeEventListener('focus', refresh); window.removeEventListener('employees:changed', refresh) }
  }, [clientId, edit, busy, importOpen, correcting])
  useEffect(() => {
    if (!canRelease) return
    const tick = () => { if (!document.hidden && !edit && !busy && !importOpen && !correcting && !mailRequest && !signatureOpen) void load() }
    const timer = window.setInterval(tick, 30000)
    window.addEventListener('hrms:actions-changed', tick)
    return () => { window.clearInterval(timer); window.removeEventListener('hrms:actions-changed', tick) }
  }, [clientId, canRelease, edit, busy, importOpen, correcting, mailRequest, signatureOpen])
  const selectionContext = useRef(`${mailTab}:${group}:${workLocationFilter}`)
  useEffect(() => { const next = `${mailTab}:${group}:${workLocationFilter}`; if (selectionContext.current !== next) { selectionContext.current = next; setSelected([]) } }, [mailTab, group, workLocationFilter])
  useEffect(() => {
    if (!loaded) return
    const allowed = new Set(filterRosterMail(filterRosterRows(rows, group, workLocationFilter), canRelease ? mailTab : 'All').map(row => row.id))
    setSelected(current => { const next = current.filter(id => allowed.has(id)); return next.length === current.length ? current : next })
  }, [rows, loaded, group, workLocationFilter, mailTab, canRelease])
  const filteredRows = useMemo(() => filterRosterRows(rows, group, workLocationFilter).filter(row => !search.trim() || [row.sourceGroup, row.candidateCode, row.candidateName, rosterLocationName(row, locations), ...Object.values(row.values)].join(' ').toLowerCase().includes(search.trim().toLowerCase())), [rows, group, workLocationFilter, search, locations])
  const emailCounts = useMemo(() => rosterMailCounts(filteredRows), [filteredRows])
  const baseVisible = useMemo(() => filterRosterMail(filteredRows, canRelease ? mailTab : 'All'), [filteredRows, mailTab, canRelease])
  const [tableView, setTableView] = useState<{ source: DocumentRosterRow[]; ids: number[] } | null>(null)
  const onVisibleRowsChange = useCallback((filtered: DocumentRosterRow[]) => {
    const ids = filtered.map(row => row.id)
    setTableView(current => current?.source === baseVisible && current.ids.length === ids.length && current.ids.every((id, index) => id === ids[index]) ? current : { source: baseVisible, ids })
  }, [baseVisible])
  const visible = useMemo(() => {
    if (tableView?.source !== baseVisible) return []
    const byId = new Map(baseVisible.map(row => [row.id, row]))
    return tableView.ids.flatMap(id => { const row = byId.get(id); return row ? [row] : [] })
  }, [baseVisible, tableView])
  const ready = visible.filter(row => !row.documentIssues.length)
  const selectedRows = selectedRosterRows(visible, selected)
  const selectedSentCount = selectedRows.filter(wasRosterOfferSent).length
  const allSelectedSent = selectedSentCount > 0 && selectedSentCount === selectedRows.length
  const showEmailSelected = canRelease && mailTab !== 'Sent' && !allSelectedSent
  const selectedEmailReady = selectedRows.filter(row => !wasRosterOfferSent(row) && canEmailRosterRow(row))
  const selectedReady = selectedRows.filter(rosterReleaseReady).map(row => row.id)
  const selectedJdRows = selectedRows.filter(row => row.values.positionTitle?.trim() && !jdLinks.some(link => link.rosterId === row.id))
  useEffect(() => {
    if (!loaded || !initialAssistant || initialAssistant === handledAssistant.current) return
    handledAssistant.current = initialAssistant
    if (!rows.length && canImport) setImportOpen(true)
    else setAssistantEntry(true)
  }, [initialAssistant, loaded, rows.length, canImport])
  useEffect(() => {
    if (!loaded || !bulkRequest || handledBulk.current === bulkRequest.request) return
    handledBulk.current = bulkRequest.request
    if (bulkRequest.mode === 'Insert' && canImport) setImportOpen(true)
    else if (bulkRequest.mode === 'Update' && canCorrectMaster) setCorrecting(true)
    else if (bulkRequest.mode === 'Release' && canRelease) { setSelected([]); setNotice('Select who should receive an offer. Preview the current letter from its row, then use Email selected.') }
  }, [loaded, bulkRequest, canImport, canCorrectMaster, canRelease])
  async function createJd(row: DocumentRosterRow) {
    const positionTitle = (row.values.positionTitle || positionNames[String(row.id)] || '').trim()
    if (!canCreateJd || busy || !positionTitle) return
    setBusy(true); setError('')
    try {
      const result = await createRosterJobDescription(clientId, row, positionTitle)
      if (!result.ok || !result.data) throw new Error(result.error || 'Unable to create the job description.')
      await load()
      setNotice(`${result.data.jobDescription.source === 'Simple' ? 'Draft JD prepared in Hiring Requests and Jobs' : 'Existing JD linked'}: ${result.data.jobDescription.title}.`)
    } catch (e) { if (alive.current) setError(e instanceof Error ? e.message : 'Unable to create the job description.') }
    finally { if (alive.current) setBusy(false) }
  }
  async function createSelectedJds() {
    if (!canCreateJd || busy || !selectedJdRows.length) return
    setBusy(true); setError('')
    try {
      const result = await createRosterJobDescriptions(clientId, selectedJdRows)
      if (!result.ok || !result.data) throw new Error(result.error || 'Unable to create the selected job descriptions.')
      await load()
      setNotice(`${result.data.created} simple JD(s) created, ${result.data.reused} reused; ${result.data.linkedRows} employee rows linked.`)
    } catch (e) { if (alive.current) setError(e instanceof Error ? e.message : 'Unable to create the selected job descriptions.') }
    finally { if (alive.current) setBusy(false) }
  }
  async function viewJd(row: DocumentRosterRow) {
    if (jdLoadingId !== null) return
    setJdLoadingId(row.id); setError('')
    try {
      const result = await getRosterJobDescription(clientId, row.id)
      if (!result.ok || !result.data) throw new Error(result.error || 'The job description is unavailable. Refresh the employee list.')
      if (alive.current) setJdDetails(result.data)
    } catch (e) { if (alive.current) setError(e instanceof Error ? e.message : 'Unable to load the job description.') }
    finally { if (alive.current) setJdLoadingId(null) }
  }
  const rosterColumns = useMemo<Column<DocumentRosterRow>[]>(() => [
    { key: 'sourceGroup', label: 'Import batch', width: 210 }, { key: 'candidateCode', label: 'Profile code', width: 130 }, { key: 'candidateName', label: 'Employee', width: 220 }, { key: 'workLocation', label: 'Work location / institute', value: row => rosterLocationName(row, locations), width: 240 },
    ...(canRelease ? [{ key: 'offerMailStatus', label: 'Offer email', width: 220, wrap: true, value: rosterOfferEmailState,
      exportValue: (row: DocumentRosterRow) => `${rosterOfferEmailState(row)}${row.offerMailSentAtUtc ? ` · ${new Date(row.offerMailSentAtUtc).toLocaleString('en-IN')}` : ''} · ${row.offerMailMessage || ''}`,
      render: (row: DocumentRosterRow) => <RecruitmentOfferEmailStatus state={rosterOfferEmailState(row)} message={row.offerMailMessage} /> }] : []),
    { key: 'designation', label: 'Designation', value: row => row.values.positionTitle || 'Not supplied', width: 220 },
    { key: 'jobDescription', label: 'Job description', width: 260, value: row => jdLinks.find(link => link.rosterId === row.id)?.title || 'Not created', render: row => {
      const linked = jdLinks.find(link => link.rosterId === row.id)
      return linked ? <Space size={4} wrap><Tag color={linked.source === 'Simple' ? 'green' : 'blue'}>{linked.source === 'Simple' ? 'Simple JD' : 'Existing JD'}</Tag><Button size="small" icon={<FileTextOutlined />} disabled={busy || jdLoadingId !== null} loading={jdLoadingId === row.id} onClick={() => void viewJd(row)}>View JD</Button></Space>
        : canCreateJd ? <Space direction="vertical" size={4} className="document-roster-jd-create">{!row.values.positionTitle?.trim() && <Input aria-label={`Position name for ${row.candidateName}`} placeholder="Position name" maxLength={180} disabled={busy} value={positionNames[String(row.id)] || ''} onChange={event => setPositionNames(current => ({ ...current, [String(row.id)]: event.target.value }))} />}<Button size="small" icon={<FileTextOutlined />} disabled={busy || !(row.values.positionTitle || positionNames[String(row.id)] || '').trim()} onClick={() => void createJd(row)}>Create JD</Button></Space> : <span>Not created</span>
    } },
    { key: 'joiningDate', label: 'Date of joining', value: row => row.values.joiningDate || 'Not supplied' }, { key: 'tenure', label: 'Contract end', value: row => row.values.contractEndDate || 'Not supplied' },
    { key: 'basic', label: 'Monthly basic', value: row => row.values.monthlyBasic || '' }, { key: 'gross', label: 'Monthly gross', value: row => row.values.monthlyGross || '' }, { key: 'readiness', label: 'Draft readiness', value: row => row.documentIssues.length ? row.documentIssues.join('; ') : 'Ready for draft', width: 250 },
    { key: 'employeeMaster', label: 'Employee Master', width: 180, value: row => row.employeeId ? row.employeeCode || `Employee ${row.employeeId}` : 'Not linked' },
  ], [locations, jdLinks, canCreateJd, positionNames, busy, jdLoadingId, canRelease])
  const linkLocation = async () => {
    if (!canManageOffers || !linkLocationId || busy || !selectedRows.length) return
    setBusy(true); setError('')
    try {
      const r = await linkRosterWorkLocation(clientId, selectedRows, linkLocationId)
      if (!r.ok) throw new Error(r.error || 'Unable to link work location.')
      setLinkOpen(false); await load(); await onChanged(); setNotice(`${selectedRows.length} profiles linked to ${locations.find(location => location.id === linkLocationId)?.name || 'the selected work location'}.`)
    } catch (e) { setError(e instanceof Error ? e.message : 'Unable to link work location.') }
    finally { if (alive.current) setBusy(false) }
  }
  const generate = async (ids: number[]) => {
    if (busy || !ids.length) return
    setBusy(true); setError('')
    try {
      const signature = await getRosterSigningAsset(clientId)
      if (!signature.ok) throw new Error(signature.error || 'Unable to check the client signature.')
      const revisions = Object.fromEntries(rows.filter(row => ids.includes(row.id)).map(row => [row.id, row.revision]))
      await releaseRosterLetters(clientId, ids, signature.data.available, revisions)
      await Promise.all([load(), onChanged()])
      setNotice(`${ids.length} current offer letter${ids.length > 1 ? 's' : ''} downloaded.`)
    }
    catch (e) { setError(e instanceof Error ? e.message : 'Unable to generate draft letters.') }
    finally { if (alive.current) setBusy(false) }
  }
  const assistantVisible = assistantEntry || assistantIds !== null
  const assistantScopeRows = tableView?.source === baseVisible ? visible : baseVisible
  return <><Drawer open={!importOpen && !correcting && !signatureOpen && !mailRequest} title="Employee lists & offer letters" className="recruitment-document-roster" width="min(1380px, 98vw)" onClose={() => { if (!busy && !signatureOpen && !assistantBusy) assistantVisible ? (setAssistantEntry(false), setAssistantIds(null)) : onClose() }} closable={!busy && !signatureOpen && !assistantBusy} maskClosable={!busy && !signatureOpen && !assistantBusy} footer={assistantVisible ? null : <Button disabled={busy || !!signatureOpen} onClick={onClose}>Close</Button>}>
    {assistantEntry ? <AgenticAssistant title="Hiring setup assistant" questions={[{ id: 'profiles', title: 'Which profiles would you like to set up?', fields: [{ id: 'answer', label: 'Profile selection', kind: 'choice', suggestedValue: selectedRows.length ? 'Selected' : assistantScopeRows.length ? 'Visible' : 'Import', choices: [
      ...(selectedRows.length ? [{ value: 'Selected', label: `Selected profiles (${selectedRows.length})`, recommended: true }] : []),
      ...(assistantScopeRows.length ? [{ value: 'Visible', label: `${tableView?.source === baseVisible ? 'Current filtered list' : 'Client list'} (${Math.min(assistantScopeRows.length, 200)}${assistantScopeRows.length > 200 ? ' — first 200' : ''})` }] : []),
      ...(canImport ? [{ value: 'Import', label: 'Import a new employee list' }] : []),
    ] }] }]} onCancel={() => setAssistantEntry(false)} finalLabel="Continue with these profiles" onComplete={answers => {
      const choice = answers.profiles?.answer ? agenticResolvedValue(answers.profiles.answer) : 'Visible'
      setAssistantEntry(false)
      if (choice === 'Import') setImportOpen(true)
      else setAssistantIds((choice === 'Selected' ? selectedRows : assistantScopeRows.slice(0, 200)).map(row => row.id))
    }} /> : assistantIds !== null ? <RecruitmentOfferSetupAssistant key={`${clientId}:${assistantIds.join(',')}`} clientId={clientId} rosterIds={assistantIds}
      onBusyChange={setAssistantBusy} onCancel={() => { if (!assistantBusy) setAssistantIds(null) }} onDone={async setup => { setAssistantIds(null); await load(); await onChanged(); setNotice(setup?.message || 'Hiring setup saved for the selected profiles.') }} /> : <>
    <div className="document-roster-toolbar"><Space wrap className={`document-roster-filter-controls${mobileFilters ? ' is-open' : ''}`}><Select aria-label="Employee list import batch" title="Import batches identify separate uploaded lists within this client." style={{ minWidth: 220, maxWidth: 360 }} value={group} options={[{ value: '', label: 'All import batches' }, ...[...new Set(rows.map(r => r.sourceGroup))].map(value => ({ value, label: value }))]} onChange={setGroup} />
      <Select aria-label="Roster work location filter" showSearch optionFilterProp="label" className="document-roster-location-select" value={workLocationFilter} options={[{ value: 0, label: 'All permitted work locations' }, { value: -1, label: 'Not linked to a work location' }, ...locations.map(location => ({ value: location.id, label: location.name }))]} onChange={setWorkLocationFilter} />
      <Input.Search aria-label="Search employee list" placeholder="Search employee list" allowClear value={search} onChange={event => setSearch(event.target.value)} className="document-roster-search" />
      <Tag>{visible.length} shown</Tag><Tag color="green">{ready.length} letter ready</Tag><Tag color="orange">{visible.length - ready.length} need details</Tag></Space>
      <Space wrap className="document-roster-desktop-actions"><Button icon={<ReloadOutlined />} disabled={busy} onClick={() => void load()}>Refresh</Button>{canImport && <Button type="primary" icon={<UploadOutlined />} disabled={busy} onClick={() => setImportOpen(true)}>Import employee list</Button>}{canCorrectMaster && <Button disabled={busy || !rows.length} onClick={() => setCorrecting(true)}>Update offers from Excel</Button>}<Button disabled={busy || !visible.length} onClick={() => setSelected(current => [...new Set([...current, ...visible.slice(0, 200).map(row => row.id)])].slice(0, 200))}>{visible.length > 200 ? 'Select first 200' : `Select all (${visible.length})`}</Button><Button disabled={busy || !ready.length} onClick={() => setSelected(current => [...new Set([...current, ...ready.slice(0, 200).map(row => row.id)])].slice(0, 200))}>Select letter-ready ({ready.length > 200 ? 'first 200' : ready.length})</Button><Button disabled={busy || !selected.length} onClick={() => setSelected([])}>Clear selection</Button>{!!selected.length && <Tag>{selected.length} selected{selected.length !== selectedRows.length ? ` · ${selectedRows.length} in this view` : ''}</Tag>}
        {canCreateJd && <Button icon={<FileTextOutlined />} disabled={busy || !selectedJdRows.length} title="Create a simple JD for each selected position name and reuse matching roles." onClick={() => void createSelectedJds()}>Create selected JDs ({selectedJdRows.length})</Button>}
        {(canImport || canManageOffers) && <Button icon={<RobotOutlined />} disabled={busy || loading} onClick={() => selectedRows.length ? setAssistantIds(selectedRows.map(row => row.id)) : setAssistantEntry(true)}>Agentic mode</Button>}
        {canManageOffers && <Button disabled={busy || !selectedRows.length || !locations.length} onClick={() => { setLinkLocationId(undefined); setLinkOpen(true) }}>Set work location ({selectedRows.length})</Button>}
        {canManageOffers && <Button disabled={busy} onClick={() => setSignatureOpen(true)}>Signature &amp; stamp</Button>}
        {canRelease && <Button icon={<DownloadOutlined />} disabled={busy || !selectedReady.length} loading={busy && !edit && !linkOpen} onClick={() => void generate(selectedReady)}>Download offers ({selectedReady.length})</Button>}
        {showEmailSelected && <Button type="primary" disabled={busy || loading || !selectedEmailReady.length || selectedEmailReady.length > 200} title="Email the current offer letter and document upload link." onClick={() => setMailRequest({ ids: selectedEmailReady.map(row => row.id), retryFailed: true })}>Email selected ({selectedEmailReady.length})</Button>}
      </Space><Space wrap className="document-roster-mobile-actions">
        <Button onClick={() => setMobileFilters(value => !value)}>Filters ({Number(!!group) + Number(!!workLocationFilter) + Number(!!search.trim())})</Button>
        <Button disabled={busy || !visible.length} onClick={() => setSelected(current => [...new Set([...current, ...visible.slice(0, 200).map(row => row.id)])].slice(0, 200))}>{visible.length > 200 ? 'Select first 200' : `Select all (${visible.length})`}</Button>
        {showEmailSelected && <Button type="primary" disabled={busy || loading || !selectedEmailReady.length || selectedEmailReady.length > 200} onClick={() => setMailRequest({ ids: selectedEmailReady.map(row => row.id), retryFailed: true })}>Email selected ({selectedEmailReady.length})</Button>}
        <Dropdown trigger={['click']} menu={{ items: [
          { key: 'refresh', label: 'Refresh', onClick: () => void load() },
          ...(canImport ? [{ key: 'import', label: 'Import employee list', onClick: () => setImportOpen(true) }] : []),
          ...(canCorrectMaster ? [{ key: 'correct', label: 'Update offers from Excel', onClick: () => setCorrecting(true) }] : []),
          { key: 'clear', label: 'Clear selection', disabled: !selectedRows.length, onClick: () => setSelected([]) },
          { key: 'ready', label: `Select ready (${Math.min(ready.length, 200)})`, disabled: !ready.length, onClick: () => setSelected(current => [...new Set([...current, ...ready.slice(0, 200).map(row => row.id)])].slice(0, 200)) },
          ...(canRelease ? [{ key: 'offers', label: `Download offers (${selectedReady.length})`, disabled: !selectedReady.length, onClick: () => void generate(selectedReady) }] : []),
          ...(canCreateJd ? [{ key: 'jds', label: `Create selected JDs (${selectedJdRows.length})`, disabled: !selectedJdRows.length, onClick: () => void createSelectedJds() }] : []),
          ...((canImport || canManageOffers) ? [{ key: 'agentic', label: 'Agentic mode', onClick: () => selectedRows.length ? setAssistantIds(selectedRows.map(row => row.id)) : setAssistantEntry(true) }] : []),
          ...(canManageOffers ? [{ key: 'location', label: 'Set work location', disabled: !selectedRows.length, onClick: () => { setLinkLocationId(undefined); setLinkOpen(true) } }, { key: 'sign', label: 'Signature & stamp', onClick: () => setSignatureOpen(true) }] : []),
        ] }}><Button disabled={busy}>More</Button></Dropdown>
      </Space></div>
    {canRelease && <Tabs className="document-roster-mail-tabs" activeKey={mailTab} onChange={key => setMailTab(key as RosterMailTab)} items={(['Not sent', 'Queued', 'Sent', 'Failed', 'All', ...(emailCounts.Unknown > 0 ? ['Unknown'] : [])] as RosterMailTab[]).map(tab => ({ key: tab, label: `${tab === 'Unknown' ? 'Check delivery' : tab} (${emailCounts[tab]})` }))} />}
    <Alert type="info" showIcon message={!canRelease ? 'Review employee details and prepare offer letters' : allSelectedSent
      ? `${selectedRows.length} selected · All previously emailed`
      : `${selectedRows.length} selected in this view · ${selectedEmailReady.length} eligible for email review${selectedSentCount ? ` · ${selectedSentCount} previously emailed` : ''}`}
      description={!canRelease ? 'Preview the current letter from its row.' : allSelectedSent || mailTab === 'Sent'
        ? 'Use Resend on an eligible employee’s row in the Sent tab.' : 'Email selected checks each PDF and recipient before showing the send count.'}
      action={canRelease && allSelectedSent && mailTab !== 'Sent' && <Button type="primary" size="small" disabled={busy || loading} onClick={() => setMailTab('Sent')}>Open Sent</Button>} />
    {locationError && <Alert type="warning" showIcon message={locationError} />}
    {jdError && <Alert type="warning" showIcon message={jdError} />}
    {canRelease && selectedRows.some(row => !row.workLocationId) && <Alert type="warning" showIcon message="Link a work location before emailing the selected unlinked profiles." />}
    {error && <Alert closable type="error" showIcon message={error} onClose={() => setError('')} />}{notice && <Alert closable type={noticeState.type} showIcon message={notice} onClose={() => setNotice('')} />}
    <div className="document-roster-table"><DataTable key={`${mailTab}:${group}:${workLocationFilter}`} fillHeight hideSearch rowLabel="employees in this tab" rows={baseVisible} columns={rosterColumns} onVisibleRowsChange={onVisibleRowsChange} loading={loading} getRowId={row => row.id} rowClassName={row => offerEmailRowClass(rosterOfferEmailState(row))} title={`Employee list · ${canRelease ? mailTab : 'All'}`} exportFileName="employee-list-offer-letters" emptyText="No employee lists match these filters." rowSelection={{ selectedRowKeys: selected.filter(id => rows.some(row => row.id === id)), onChange: keys => setSelected(current => mergeRosterSelection(current, keys.map(Number), visible.map(row => row.id), rows.map(row => row.id))), getCheckboxProps: () => ({ disabled: busy }) }} actionsWidth={canHardDelete ? 410 : canRelease ? 290 : 190} actions={row => <Space wrap>
      <Button size="small" disabled={busy} onClick={() => setEdit(row)}>{canImport || canManageOffers ? 'Edit' : 'Details'}</Button>
      <RosterOfferPreview row={row} canIssue={canRelease} sentOnly={mailTab === 'Sent'} disabled={busy} />
      <RecruitmentOfferResumeActions candidateId={row.candidateId} clientId={row.clientId} resumeAttachmentPublicId={row.resumeAttachmentPublicId} canUpload={canUploadResume}
        onUploaded={() => { void load(); void onChanged() }} />
      {canRelease && mailTab === 'Sent' && <Button size="small" type="primary" icon={<MessageOutlined />} disabled={busy || !row.canResendOffer}
        title={row.canResendOffer ? 'Email the offer with current offer details' : row.offerMailMessage}
        onClick={() => setMailRequest({ ids: [row.id], retryFailed: true, resend: true })}>Resend</Button>}
      {canRelease && (row.offerMailSentAtUtc || ['Sent', 'Queued', 'Failed', 'Unknown'].includes(rosterMailStatus(row))) && <Button size="small" icon={<MessageOutlined />} disabled={busy} aria-label={`Email conversation for ${row.candidateCode}`} title="Email conversation" onClick={() => setConversationRowId(row.id)} />}
      <RecruitmentOfferDeleteAction target={{ sourceType: 'Roster', sourceId: row.id, clientId }} name={row.candidateName} reference={row.candidateCode} disabled={busy} onBusyChange={setBusy} onDeleted={async () => { await load(); await onChanged() }} />
    </Space>} /></div>
    </>}
  </Drawer>
  <Drawer open={!!jdDetails} title={jdDetails ? jdDetails.title : 'Job description'} className="document-roster-jd-details" width="min(760px, 96vw)" onClose={() => setJdDetails(null)} footer={<Button onClick={() => setJdDetails(null)}>Close</Button>}>
    {jdDetails && <><Tag color={jdDetails.source === 'Simple' ? 'green' : 'blue'}>{jdDetails.source === 'Simple' ? 'Simple JD' : 'Existing JD'}</Tag><p>{jdDetails.summary}</p>{jdDetails.rolePurpose && <><h3>Role purpose</h3><p>{jdDetails.rolePurpose}</p></>}{[{ title: 'Responsibilities', items: jdDetails.responsibilities }, { title: 'Skills', items: jdDetails.skills }, { title: 'Qualifications', items: jdDetails.qualifications }, { title: 'Certifications', items: jdDetails.certifications }, { title: 'Languages', items: jdDetails.languages }, { title: 'Benefits', items: jdDetails.benefits }].filter(section => section.items?.length).map(section => <section key={section.title}><h3>{section.title}</h3><ul>{section.items!.map((text, index) => <li key={index}>{text}</li>)}</ul></section>)}</>}
  </Drawer>
  {(importOpen || correcting) && <RecruitmentRosterExchangeDrawer key={`${clientId}:${correcting ? 'Update' : 'Insert'}`} clientId={clientId} templates={templates} existingRows={rows} initialGroup={group} mode={correcting ? 'Update' : 'Insert'} onClose={() => { setImportOpen(false); setCorrecting(false); if (bulkRequest) onBulkCancel?.() }} onDone={async result => { const mode = correcting ? 'Update' : 'Insert'; setImportOpen(false); setCorrecting(false); if (bulkRequest) onBulkComplete?.(mode, result); await load(); await onChanged(); setNotice(`${result.updated} updated, ${result.inserted} inserted, ${result.unchanged} unchanged, ${result.skipped} skipped. Open Preview offer to see the updated details.`) }} />}
  {mailRequest && <RecruitmentOfferMail key={`${clientId}:${mailRequest.ids.join(',')}:${mailRequest.retryFailed}:${mailRequest.resend}`} clientId={clientId} ids={mailRequest.ids} retryFailed={mailRequest.retryFailed} resend={mailRequest.resend} onClose={() => setMailRequest(null)} onQueued={job => {
    setMailRequest(null)
    void load()
    setSelected(current => current.filter(id => !job.items.some(item => item.rosterId === id && ['Queued', 'Sent', 'Skipped'].includes(item.status))))
    setNotice(Number(job.totalEmails) > 0 ? `${job.totalEmails} offer email(s) queued. Track them in Notifications.` : 'No new emails were queued. The selected offers are already sent or queued; check their status tabs.', Number(job.totalEmails) > 0 ? 'success' : 'info')
    if (bulkRequest?.mode === 'Release' && Number(job.totalEmails) > 0 && job.items.length > 0 && job.items.every(item => ['Queued', 'Sent', 'Skipped'].includes(item.status))) onBulkReleaseComplete?.(`${job.totalEmails} offer emails queued or tracked. Delivery progress remains available in Notifications.`)
  }} />}
  {conversationRowId !== null && <RecruitmentMailConversation key={`${clientId}:${conversationRowId}`} clientId={clientId} sourceId={conversationRowId} onClose={() => setConversationRowId(null)} />}
  <Drawer open={linkOpen} title="Set work location / institute" width="min(540px, 96vw)" onClose={() => { if (!busy) setLinkOpen(false) }} closable={!busy} maskClosable={!busy} footer={<Space><Button disabled={busy} onClick={() => setLinkOpen(false)}>Cancel</Button><Button type="primary" loading={busy} disabled={!linkLocationId || !selectedRows.length} onClick={() => void linkLocation()}>Link {selectedRows.length} profiles</Button></Space>}>
    {error && <Alert type="error" showIcon message={error} />}
    <p>Choose an existing work location for the selected profiles.</p><Form layout="vertical"><Form.Item label="Work location / institute" required><Select aria-label="Link roster work location" value={linkLocationId} showSearch optionFilterProp="label" placeholder="Choose a work location" disabled={busy} options={locations.map(location => ({ value: location.id, label: location.name }))} onChange={setLinkLocationId} /></Form.Item></Form><p className="document-roster-selected-summary">{selectedRows.map(row => row.candidateName).join(', ')}</p>
  </Drawer>
  {signatureOpen && <RosterSignatureDrawer clientId={clientId} onClose={() => setSignatureOpen(false)} />}
  {edit && <RecruitmentRosterOfferEditor key={edit.id} row={edit} template={templates.find(item => item.id === edit.templateId)}
    readOnly={!canImport && !canManageOffers} onClose={() => setEdit(null)} onSaved={async () => {
      setEdit(null)
      await Promise.all([load(), onChanged()])
      setNotice('Offer saved.')
    }} />}</>
}

const offerContactFields: DocumentTemplate['fields'] = [
  { key: 'candidateName', label: 'Name on offer', type: 'text', required: true, sourceHeaders: [], defaultValue: '', blankText: '' },
  { key: 'candidateEmail', label: 'Offer email', type: 'text', required: false, sourceHeaders: [], defaultValue: '', blankText: '' },
  { key: 'candidatePhone', label: 'Phone on offer', type: 'text', required: false, sourceHeaders: [], defaultValue: '', blankText: '' },
]

export function RecruitmentRosterOfferEditor({ row, template, readOnly = false, presentation, onClose, onSaved }: {
  row: DocumentRosterRow; template?: DocumentTemplate; readOnly?: boolean; presentation?: 'quick'; onClose: () => void; onSaved: () => Promise<void>
}) {
  const [templateFields, setTemplateFields] = useState(template?.fields)
  const fields = templateFields && [...offerContactFields, ...templateFields.filter(field => !offerContactFields.some(contact => contact.key.toLowerCase() === field.key.toLowerCase()))]
  const original: Record<string, string> = { ...row.values, candidateName: row.candidateName, candidateEmail: row.email, candidatePhone: row.phone }
  const [values, setValues] = useState<Record<string, string>>(original)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [openField, setOpenField] = useState<string>()
  const saving = useRef(false)
  const includeSalaryBreakdown = values.includeSalaryBreakdown?.toLowerCase() === 'true'
  const salaryAmounts = offerSalaryAmounts(values.offerSalaryComponentsJson)
  useEffect(() => {
    if (template) return
    let active = true
    const unavailable = 'The offer template is unavailable. Refresh and try again.'
    void getDocumentTemplates(row.clientId).then(result => {
      if (!active) return
      const current = result.ok ? result.data.find(item => item.id === row.templateId) : undefined
      if (current) setTemplateFields(current.fields)
      else setError(result.error || unavailable)
    }).catch(() => { if (active) setError(unavailable) })
    return () => { active = false }
  }, [row.clientId, row.templateId, template])

  const save = async () => {
    if (!fields || readOnly || saving.current) return
    const amounts = Object.values(salaryAmounts)
    if (includeSalaryBreakdown && (!amounts.length || amounts.some(amount => amount === null))) {
      if (presentation === 'quick') setOpenField('compensation')
      setError('Select salary components and enter a monthly amount for each.'); return
    }
    saving.current = true; setBusy(true); setError('')
    try {
      const edited = { ...values }
      if (edited.offerSalaryComponentsJson !== row.values.offerSalaryComponentsJson)
        edited.offerSalaryComponentsJson = JSON.stringify(Object.fromEntries(Object.entries(salaryAmounts).filter(([, amount]) => amount !== null)))
      const result = await editDocumentRoster(row.clientId, { ...row, values: original }, edited, fields)
      if (!result.ok) { setError(result.error || 'Unable to save the offer.'); return }
      await onSaved()
    } catch (failure) { setError(failure instanceof Error ? failure.message : 'Unable to save the offer.') }
    finally { saving.current = false; setBusy(false) }
  }
  const closeButtons = <>
      <Button disabled={busy} onClick={onClose}>{readOnly ? 'Close' : 'Cancel'}</Button>
      {!readOnly && <Button type="primary" loading={busy} disabled={!fields} onClick={() => void save()}>Save offer</Button>}
    </>
  const notices = <>
    {error && <Alert type="error" showIcon message={error} />}
    {!!row.documentIssues.length && <Alert type="warning" showIcon message={row.documentIssues.join('; ')} />}
    {!readOnly && row.syncedEmployeeId && <Alert type="info" showIcon message="Edits here apply to this offer." />}
    {!fields && !error && <Spin />}
  </>
  const pay = fields && <>
      <Form.Item label="Annual CTC (INR/year)" required={fields.some(field => field.key.toLowerCase() === 'annualctc' && field.required)}>
        <Input aria-label="Annual CTC (INR/year)" inputMode="decimal" disabled={readOnly || busy}
          value={values.annualCtc || ''} placeholder={row.releasedOfferPay && !row.releasedOfferPay.monthly ? String(row.releasedOfferPay.amount) : undefined}
          onChange={event => setValues(previous => ({ ...previous, annualCtc: event.target.value }))} />
      </Form.Item>
      <RecruitmentOfferSalaryBreakdown clientId={row.clientId} checked={includeSalaryBreakdown} amounts={salaryAmounts} disabled={readOnly || busy} readOnly={readOnly}
        onChecked={enabled => setValues(previous => ({ ...previous, includeSalaryBreakdown: String(enabled) }))}
        onAmounts={amounts => setValues(previous => ({ ...previous, offerSalaryComponentsJson: JSON.stringify(amounts) }))} />
    </>
  const editableFields = fields?.filter(field => field.key.toLowerCase() !== 'annualctc')
  const renderField = (field: DocumentTemplate['fields'][number]) => <Form.Item key={field.key} label={field.label} required={field.required}
        extra={field.type === 'percent' ? 'Enter 30% or 0.30 for thirty percent.' : undefined}>
        <Input aria-label={`Document ${field.key}`} type={field.type === 'date' ? 'date' : 'text'} maxLength={4000}
          inputMode={['money', 'number', 'percent'].includes(field.type) ? 'decimal' : undefined}
          disabled={readOnly || busy} readOnly={rosterGeneratedField(field.key)} value={values[field.key] || ''}
          onChange={event => setValues(previous => ({ ...previous, [field.key]: event.target.value }))} />
      </Form.Item>
  if (presentation === 'quick') {
    const contacts = new Set(offerContactFields.map(field => field.key.toLowerCase()))
    const contactFields = editableFields?.filter(field => contacts.has(field.key.toLowerCase()))
    const compensationFields = editableFields?.filter(field => !contacts.has(field.key.toLowerCase()) && ['money', 'percent'].includes(field.type))
    const letterFields = editableFields?.filter(field => !contacts.has(field.key.toLowerCase()) && !['money', 'percent'].includes(field.type))
    const fieldState = (key: string) => ({
      open: openField === key,
      onOpenChange: (open: boolean) => setOpenField(open ? key : undefined),
      disabled: readOnly || busy,
    })
    const compactField = (field: DocumentTemplate['fields'][number]) => <RecruitmentQEditField key={field.key}
      label={field.label} value={values[field.key]} changed={values[field.key] !== original[field.key]}
      {...fieldState(field.key)} disabled={readOnly || busy || rosterGeneratedField(field.key)}>
      {renderField(field)}
    </RecruitmentQEditField>
    const annualPay = values.annualCtc || (row.releasedOfferPay && !row.releasedOfferPay.monthly ? row.releasedOfferPay.amount : undefined)
    return <RecruitmentQEditorDrawer open eyebrow={row.offerNumber || 'Employee-list offer'} title={readOnly ? 'Offer details' : 'Edit offer'}
      description={[row.candidateName, row.values.positionTitle].filter(Boolean).join(' · ')}
      onClose={() => { if (!busy) onClose() }} closable={!busy} keyboard={!busy} maskClosable={false}
      footer={<div className="recruitment-q-editor-footer">{closeButtons}</div>}>
      <div className="recruitment-q-editor-stack">{notices}
        {fields && <Form layout="vertical" className="recruitment-q-editor-stack">
          <section className="recruitment-q-editor-section"><h3>Candidate and delivery</h3><div className="recruitment-q-editor-grid">{contactFields?.map(compactField)}</div></section>
          <section className="recruitment-q-editor-section"><h3>Compensation</h3><div className="recruitment-q-editor-grid">
            <RecruitmentQEditField label="Annual CTC & salary components"
              value={[annualPay !== undefined && `INR ${annualPay}/year`, includeSalaryBreakdown && 'Breakdown included'].filter(Boolean).join(' · ')}
              changed={values.annualCtc !== original.annualCtc || values.includeSalaryBreakdown !== original.includeSalaryBreakdown ||
                values.offerSalaryComponentsJson !== original.offerSalaryComponentsJson} wide {...fieldState('compensation')}>
              {pay}
            </RecruitmentQEditField>
            {compensationFields?.map(compactField)}
          </div>
          </section>
          {!!letterFields?.length && <section className="recruitment-q-editor-section"><header><h3>Letter fields</h3>
            {row.templateName && <p className="recruitment-q-editor-meta">{row.templateName}</p>}</header>
            <div className="recruitment-q-editor-grid">{letterFields.map(compactField)}</div>
          </section>}
        </Form>}
      </div>
    </RecruitmentQEditorDrawer>
  }
  return <Drawer open title={`${readOnly ? 'Offer details' : 'Edit offer'} · ${row.candidateName}`} width="min(850px, 96vw)"
    onClose={() => { if (!busy) onClose() }} closable={!busy} maskClosable={!busy} footer={<Space>{closeButtons}</Space>}>
    {notices}
    {pay && <Form layout="vertical" className="document-roster-offer-pay">{pay}</Form>}
    <Form layout="vertical" className="document-roster-fields">{editableFields?.map(renderField)}</Form>
  </Drawer>
}

function RosterSignatureDrawer({ clientId, onClose }: { clientId: number; onClose: () => void }) {
  const [asset, setAsset] = useState<RosterSigningAsset | null>(null)
  const [loading, setLoading] = useState(true), [busy, setBusy] = useState(false), [error, setError] = useState('')
  const alive = useRef(true)
  useEffect(() => {
    alive.current = true
    void getRosterSigningAsset(clientId).then(result => {
      if (!alive.current) return
      if (!result.ok) { setError(result.error || 'Unable to load the saved signature and stamp.'); return }
      setAsset(result.data)
    }).catch(e => { if (alive.current) setError(e instanceof Error ? e.message : 'Unable to load the saved signature and stamp.') }).finally(() => { if (alive.current) setLoading(false) })
    return () => { alive.current = false }
  }, [clientId])
  const upload = async (file: File) => {
    if (busy || loading) return
    const invalid = signingAssetFileError(file)
    if (invalid) { setError(invalid); return }
    setBusy(true); setError('')
    try { const saved = await uploadRosterSigningAsset(clientId, file); if (alive.current) { setAsset(saved) } }
    catch (e) { if (alive.current) setError(e instanceof Error ? e.message : 'Unable to save the signature and stamp.') }
    finally { if (alive.current) setBusy(false) }
  }
  const remove = async () => {
    if (busy || !asset?.available) return
    setBusy(true); setError('')
    try {
      const result = await removeRosterSigningAsset(clientId)
      if (!result.ok) throw new Error(result.error || 'Unable to remove the saved image.')
      if (alive.current) { setAsset({ ...asset, available: false, fileName: '' }) }
    } catch (e) { if (alive.current) setError(e instanceof Error ? e.message : 'Unable to remove the saved image.') }
    finally { if (alive.current) setBusy(false) }
  }
  return <Drawer open title="Signature and stamp" className="document-roster-release" width="min(640px, 96vw)" onClose={() => { if (!busy) onClose() }} closable={!busy} maskClosable={!busy} footer={<Button disabled={busy} onClick={onClose}>Close</Button>}>
    {error && <Alert type="error" showIcon message={error} />}
    <section className="document-roster-signature-section" aria-busy={loading || busy}>
      <p>Upload a combined signature and stamp for this client. You can apply it when emailing an offer.</p>
      <div className={busy || loading ? 'document-roster-upload-disabled' : undefined}><FileDropZone accept="image/png,image/jpeg,.png,.jpg,.jpeg" title="Upload signature and stamp" hint="PNG or JPEG · up to 2 MB" fileName={asset?.available ? asset.fileName : ''} onFile={file => void upload(file)} /></div>
      {asset?.available && <Space wrap className="document-roster-asset-status"><Tag color="green">Saved for this client · {asset.fileName}</Tag><Button size="small" disabled={busy} onClick={() => void remove()}>Remove saved image</Button></Space>}
    </section>
  </Drawer>
}

export function LegacyRosterImportDrawer({ clientId, templates, locations, onClose, onSaved }: { clientId: number; templates: DocumentTemplate[]; locations: WorkLocation[]; onClose: () => void; onSaved: (result: RosterImportResult) => Promise<void> }) {
  const initialPreset = templates[0]?.importPresets.length === 1 ? templates[0].importPresets[0] : undefined
  const [templateId, setTemplateId] = useState(templates[0]?.id || 0), [preset, setPreset] = useState(initialPreset?.name || '')
  const [file, setFile] = useState<File | null>(null), [sheets, setSheets] = useState<RosterSheet[]>([]), [preview, setPreview] = useState<RosterPreview | null>(null), [selected, setSelected] = useState<number[]>([])
  const [settings, setSettings] = useState<RosterImportSettings>({ clientId, templateId, workLocationId: null, sourceGroup: initialPreset?.name || '', sheetName: '', headerRow: initialPreset?.headerRow || 4, mapping: {}, defaults: initialPreset?.defaults || {}, sourceRows: [], previewToken: '' })
  const [busy, setBusy] = useState(false), [error, setError] = useState(''), [phase, setPhase] = useState('')
  const previewResult = useRef<HTMLElement | null>(null)
  useEffect(() => { if (preview) previewResult.current?.scrollIntoView({ block: 'start', behavior: 'smooth' }) }, [preview])
  const template = templates.find(t => t.id === templateId), sheet = sheets.find(s => s.name === settings.sheetName)
  const invalidate = (patch: Partial<RosterImportSettings>) => { setSettings(s => ({ ...s, ...patch })); setPreview(null); setSelected([]) }
  const chooseTemplate = (id: number) => {
    const presets = templates.find(t => t.id === id)?.importPresets || []
    const nextPreset = presets.length === 1 ? presets[0] : undefined
    setTemplateId(id); setPreset(nextPreset?.name || ''); setSheets([]); setFile(null)
    invalidate({ templateId: id, mapping: {}, defaults: nextPreset?.defaults || {}, sourceGroup: nextPreset?.name || '', sheetName: '', headerRow: nextPreset?.headerRow || 4 })
  }
  const inspect = async (upload: File, state = settings) => {
    setBusy(true); setError(''); setPreview(null); setSelected([]); setPhase('Reading worksheet columns...')
    try {
      const [configuredResult, firstRowResult] = await Promise.allSettled([
        uploadDocumentRoster<RosterSheet[]>('inspect', upload, { ...state, templateId }),
        state.headerRow === 1 ? Promise.resolve(null) : uploadDocumentRoster<RosterSheet[]>('inspect', upload, { ...state, templateId, headerRow: 1 }),
      ])
      const configuredSheets = configuredResult.status === 'fulfilled' ? configuredResult.value : []
      const firstRowSheets = firstRowResult.status === 'fulfilled' ? firstRowResult.value : null
      const templateSheet = template && (firstRowSheets || configuredSheets).find(sheet => sheet.name === 'Employees' && isRosterImportTemplate(template, sheet.headers))
      if (!templateSheet && configuredResult.status === 'rejected') throw configuredResult.reason
      const parsed = templateSheet ? firstRowSheets || configuredSheets : configuredSheets
      const chosen = templateSheet || parsed.find(s => s.name === state.sheetName) || parsed[0]
      setFile(upload); setSheets(parsed); setSettings(s => ({ ...s, ...state, templateId, headerRow: templateSheet ? 1 : state.headerRow, sheetName: chosen?.name || '', mapping: templateRosterMapping(template?.fields || [], chosen?.headers || []) }))
    } catch (e) { setError(e instanceof Error ? e.message : 'Unable to read the workbook.'); setSheets([]) }
    finally { setBusy(false); setPhase('') }
  }
  const buildPreview = async () => {
    if (!file || busy || !settings.sourceGroup.trim()) return
    setBusy(true); setError(''); setPreview(null); setPhase('Checking employee identities and document details...')
    try { const result = await uploadDocumentRoster<RosterPreview>('preview', file, { ...settings, templateId }); setPreview(result); setSelected(result.rows.filter(r => !r.importIssues.length).map(r => r.sourceRow)) }
    catch (e) { setError(e instanceof Error ? e.message : 'Unable to preview the list.') }
    finally { setBusy(false); setPhase('') }
  }
  const save = async () => {
    if (!file || !preview || busy || !selected.length) return
    setBusy(true); setError(''); setPhase(`Saving ${selected.length} reviewed profiles and source details...`)
    try { const result = await uploadDocumentRoster<RosterImportResult>('import', file, { ...settings, templateId, sourceRows: selected, previewToken: preview.previewToken }); await onSaved(result) }
    catch (e) { setError(e instanceof Error ? e.message : 'Unable to save the list. Re-previewing and retrying will check existing identities.') }
    finally { setBusy(false); setPhase('') }
  }
  const downloadTemplate = () => {
    if (!template || busy) return
    setError('')
    try { downloadRosterImportTemplate(template, { sourceGroup: settings.sourceGroup, workLocationName: locations.find(location => location.id === settings.workLocationId)?.name, defaults: settings.defaults }) }
    catch (e) { setError(e instanceof Error ? e.message : 'Unable to download the employee-list template.') }
  }
  return <Drawer open className="document-roster-import" title="Import employee list" width="min(1200px, 98vw)" onClose={() => { if (!busy) onClose() }} closable={!busy} maskClosable={!busy} footer={<>
    {error && <Alert className="document-roster-import-feedback" type="error" showIcon message={error} />}
    {phase && <Alert className="document-roster-import-feedback" type="info" showIcon message={phase} />}
    <Space wrap><Button disabled={busy} onClick={onClose}>Cancel</Button><Button disabled={busy || !file || !sheets.length || !settings.sourceGroup.trim()} onClick={() => void buildPreview()}>Preview list</Button><Button type="primary" loading={busy} disabled={busy || !preview || !selected.length} onClick={() => void save()}>Save reviewed profiles ({selected.length})</Button></Space></>}>
    <Alert type="info" showIcon message="Review source mapping once, then save" description="Email/phone identifies existing profiles. Re-upload to the same import batch to update its rows and retain completed details where incoming cells are blank. Monthly wages remain monthly document inputs; they are not treated as annual CTC. Missing tenure/designation/location can be completed later." />
    <Form layout="vertical" disabled={busy} className="document-roster-fields">
      <Form.Item label="Offer document template" required><Select aria-label="Roster document template" value={templateId} options={templates.map(t => ({ value: t.id, label: t.templateName }))} onChange={chooseTemplate} /></Form.Item>
      <Form.Item label="Input preset (optional)"><Select aria-label="Roster input preset" value={preset} options={[{ value: '', label: 'Choose / enter values manually' }, ...(template?.importPresets || []).map(p => ({ value: p.name, label: p.name }))]} onChange={value => { setPreset(value); const p = template?.importPresets.find(p => p.name === value); invalidate({ sourceGroup: p?.name || '', headerRow: p?.headerRow || 4, defaults: p?.defaults || {} }); setSheets([]); setFile(null) }} /></Form.Item>
      <Form.Item label="Import batch name" required extra="A name for this uploaded list within the selected client. Re-upload to the same batch to update its saved rows."><Input aria-label="Roster import batch name" maxLength={180} value={settings.sourceGroup} onChange={e => invalidate({ sourceGroup: e.target.value })} placeholder="e.g. November joiners / existing staff" /></Form.Item>
      <Form.Item label="Work location / institute (optional)" extra="Choose one location for the whole list, or leave this blank to use each employee's Location column. New names are saved to this client's master when you import."><Select aria-label="Import roster work location" allowClear showSearch optionFilterProp="label" placeholder="Use each row's location" value={settings.workLocationId || undefined} options={locations.map(location => ({ value: location.id, label: location.name }))} onChange={value => invalidate({ workLocationId: value || null })} /></Form.Item>
      <Form.Item label="Header row"><InputNumber aria-label="Roster header row" min={1} max={100} value={settings.headerRow} onChange={v => { const next = { ...settings, headerRow: v || 1 }; invalidate({ headerRow: v || 1 }); if (file) void inspect(file, next) }} /></Form.Item>
    </Form>
    <div className="document-roster-template-download"><div><strong>1. Download and fill the Excel template</strong><p>Use the Employees sheet, with one employee per row. Required fields and formats are explained in Instructions.</p></div><Button icon={<DownloadOutlined />} disabled={busy || !template} onClick={downloadTemplate}>Download Excel template</Button></div>
    <FileDropZone accept=".xlsx" title="2. Upload the completed employee list" hint="Upload your filled template or an existing .xlsx list, then preview the mapping and employee identities before saving." fileName={file?.name || ''} onFile={f => { if (!busy) void inspect(f) }} />
    {!!sheets.length && <><Form layout="vertical"><Form.Item label="Worksheet"><Select aria-label="Roster worksheet" disabled={busy} value={settings.sheetName} options={sheets.map(s => ({ value: s.name, label: s.name }))} onChange={value => { const s = sheets.find(s => s.name === value); invalidate({ sheetName: value, mapping: templateRosterMapping(template?.fields || [], s?.headers || []) }) }} /></Form.Item></Form>
      <details className="document-roster-mapping"><summary>Review column mapping and default values</summary><DataTable rows={template?.fields || []} getRowId={f => f.key} hideSearch exportDisabled title="Source mapping" columns={[
        { key: 'label', label: 'Document field', width: 230, render: f => <span>{f.label}{f.required ? ' *' : ''}</span> },
        { key: 'source', label: 'Source column', render: f => <Select aria-label={`Roster column ${f.key}`} disabled={busy} style={{ width: '100%' }} value={settings.mapping[f.key] ?? -1} options={[{ value: -1, label: 'No source column / use default' }, ...(sheet?.headers || []).map((h, i) => ({ value: i, label: `${i + 1} · ${h || '(blank)'}` }))]} onChange={v => invalidate({ mapping: { ...settings.mapping, [f.key]: v } })} /> },
        { key: 'default', label: 'Default when no source column', render: f => <Input aria-label={`Roster default ${f.key}`} disabled={busy || (settings.mapping[f.key] ?? -1) >= 0} value={settings.defaults[f.key] ?? f.defaultValue ?? ''} onChange={e => invalidate({ defaults: { ...settings.defaults, [f.key]: e.target.value } })} /> },
      ]} /></details></>}
    {preview && <section ref={previewResult} aria-label="Employee import preview results"><Space wrap role="status" style={{ marginBlock: 12 }}><Tag color="blue">{preview.rows.length} source employees</Tag><Tag>{preview.rows.filter(r => r.candidateId).length} existing profiles</Tag><Tag color="orange">{preview.rows.filter(r => r.documentIssues.length).length} need document details</Tag></Space><DataTable rows={preview.rows} getRowId={r => r.sourceRow} exportDisabled title="Employee import preview" rowSelection={{ selectedRowKeys: selected, onChange: keys => setSelected(keys.map(Number)), getCheckboxProps: row => ({ disabled: busy || row.importIssues.length > 0 }) }} columns={[
      { key: 'sourceRow', label: 'Source row' }, { key: 'candidateName', label: 'Employee', width: 230 }, { key: 'workLocation', label: 'Work location' }, { key: 'workLocationStatus', label: 'Location master', value: r => r.workLocationStatus === 'New' ? 'New — created on import' : r.workLocationStatus === 'Existing' ? 'Existing location' : 'Not assigned' }, { key: 'positionTitle', label: 'Designation' }, { key: 'matchStatus', label: 'Profile match' }, { key: 'issues', label: 'Review', width: 300, value: r => r.importIssues.length ? r.importIssues.join('; ') : r.documentIssues.length ? 'Draft pending: ' + r.documentIssues.join('; ') : 'Ready for draft' },
    ]} /></section>}
  </Drawer>
}
