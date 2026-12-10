import { useEffect, useRef, useState } from 'react'
import type { LoadState, TaxDeclarationSection, TaxPortal, User } from '../types'
import { essApi } from '../services/essApi'
import { usePeopleHubRewards } from '../peoplehub/PeopleHubRewards'
import { usePeopleHub } from '../peoplehub/PeopleHubLanguage'
import { ClassicPageActions } from '../components/ClassicPageActions'

const money = (value: number | undefined) => Number(value || 0).toLocaleString('en-IN')
const date = (value?: string) => value ? new Date(value).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' }) : 'Not set'

export function TaxPage({ user }: { user: User }) {
  const reward = usePeopleHubRewards()
  const { enabled } = usePeopleHub()
  const submissionInFlight = useRef(false)
  const [portal, setPortal] = useState<TaxPortal | null>(null)
  const [state, setState] = useState<LoadState>('loading')
  const [regime, setRegime] = useState<'Old' | 'New'>('New')
  const [sections, setSections] = useState<TaxDeclarationSection[]>([])
  const [message, setMessage] = useState('')
  const [proofFiles, setProofFiles] = useState<Record<number, File>>({})
  const [submitting, setSubmitting] = useState(false)
  const [tab, setTab] = useState<'Regime' | 'Planned' | 'Actual'>('Regime')

  const load = () => essApi.taxPortal().then(data => { setPortal(data); setRegime(data.selectedRegime || data.defaultRegime); setSections(data.sections); setState('ready') }).catch(() => setState('error'))
  useEffect(() => { load() }, [user.email])
  useEffect(() => {
    window.dispatchEvent(new CustomEvent('ess:page-title', { detail: { section: 'Pay & tax', title: 'Tax declarations' } }))
  }, [])

  const saveRegime = async () => {
    setMessage('')
    await essApi.saveTaxRegime(regime).then(() => { setMessage('Regime selection saved.'); load() }).catch(error => setMessage(error.message))
  }
  const saveDeclarations = async (phase: 'Planned' | 'Actual', source: HTMLElement) => {
    if (submissionInFlight.current) return
    submissionInFlight.current = true
    setSubmitting(true)
    setMessage('')
    const lines = sections.map(item => ({ sectionId: item.sectionId, amount: Number((phase === 'Actual' ? item.actualAmount : item.plannedAmount) || 0), remarks: item.remarks || '' }))
    try {
      if (phase === 'Actual' && Object.keys(proofFiles).length) {
        await essApi.saveTaxDeclarations(phase, lines, true)
        const draft = await essApi.taxPortal()
        for (const section of draft.sections) {
          const file = proofFiles[section.sectionId]
          if (!file) continue
          if (!section.proofLineId) throw new Error(`Unable to prepare proof for ${section.code}. Retry the submission.`)
          await essApi.uploadTaxProof(section.proofLineId, file)
        }
      }
      await essApi.saveTaxDeclarations(phase, lines)
      if (phase === 'Actual') setProofFiles({})
      reward('submission', source)
      setMessage(phase === 'Actual' || portal?.requiresApproval ? `${phase} declaration submitted for approval.` : `${phase} declaration saved.`)
      void load()
    } catch (error) {
      setMessage(error instanceof Error ? error.message : String(error))
    } finally {
      submissionInFlight.current = false
      setSubmitting(false)
    }
  }
  const updateSection = (sectionId: number, patch: Partial<TaxDeclarationSection>) => setSections(current => current.map(item => item.sectionId === sectionId ? { ...item, ...patch } : item))

  if (state === 'loading') return <section className="tax-workspace"><div className="empty-work"><span>Loading tax workspace...</span></div></section>
  if (state === 'error' || !portal) return <section className="tax-workspace"><div className="empty-work"><b>Tax information is unavailable.</b><span>Please contact payroll if this continues.</span></div></section>

  const taxNavigation = <div className="tax-top-tabs" role="group" aria-label="Tax workspace view">
    {(['Regime', 'Planned', 'Actual'] as const).map(item => <button type="button" key={item} aria-pressed={tab === item} className={tab === item ? 'active' : ''} onClick={() => setTab(item)}>
      {item === 'Regime' ? 'Regime selection' : item === 'Planned' ? 'IT Declaration' : 'POI'}
    </button>)}
  </div>

  return <section className="tax-workspace">
    {!enabled && <ClassicPageActions>{taxNavigation}</ClassicPageActions>}
    <div className={`tax-guidance ${portal.enabled ? 'open' : 'closed'}`}><b>{portal.enabled ? 'Guidance' : 'Not available'}</b><span>{portal.message || 'Tax self-service is available.'}</span>{message && <em>{message}</em>}</div>
    <div className="tax-status-grid">
      <article><span>Regime cutoff</span><b>{date(portal.regimeSelectionCutoff)}</b></article>
      <article><span>IT Declaration</span><b>{date(portal.plannedDeclarationStart || portal.declarationWindowStart)} - {date(portal.plannedDeclarationEnd || portal.declarationWindowEnd)}</b></article>
      <article><span>POI window</span><b>{date(portal.actualDeclarationStart)} - {date(portal.actualDeclarationEnd)}</b></article>
      <article><span>Approval</span><b>{portal.requiresApproval ? 'Required' : 'Not required'}</b></article>
    </div>
    {enabled && taxNavigation}
    {tab === 'Regime' && <div className="tax-panels">
      <section className="tax-primary-panel">
        <h4>Regime selection</h4>
        <p>{portal.canSelectRegime ? 'Select the tax regime payroll should use for projection and TDS.' : portal.regimeSelectionWindowOpen ? 'Regime selection is closed for the configured date.' : 'Payroll has not opened regime selection yet.'}</p>
        <div className="tax-regime-options">
          {(['New', 'Old'] as const).map(item => <button type="button" className={regime === item ? 'active' : ''} disabled={!portal.canSelectRegime} onClick={() => setRegime(item)} key={item}>{item} Regime</button>)}
        </div>
        <div className="tax-panel-footer"><span>Current: {portal.selectedRegime || portal.defaultRegime} {portal.regimeStatus && `(${portal.regimeStatus})`}</span><button type="button" disabled={!portal.canSelectRegime} onClick={saveRegime}>Save regime</button></div>
      </section>
      <section>
        <h4>Final tax adjustments</h4>
        <p>These additions are applied on final tax as configured by payroll.</p>
        <div className="tax-adjustment-list">{portal.finalAdjustments.map(item => <span key={`${item.label}-${item.value}`}><b>{item.label}</b><em>{item.valueType === 'Percent' ? `${item.value}%` : `Rs ${money(item.value)}`}</em></span>)}{!portal.finalAdjustments.length && <small>No final adjustments configured.</small>}</div>
      </section>
    </div>}
    {tab === 'Planned' && <DeclarationPanel portal={portal} sections={sections} phase="Planned" canEdit={portal.canSubmitPlanned && !submitting} message={!portal.declarationRequired ? 'No declaration sections apply to your selected regime.' : portal.canSubmitPlanned ? 'Declare proposed investments for tax projection.' : portal.plannedDeclarationWindowOpen ? 'IT Declaration window is closed for the configured dates.' : 'Payroll has not opened IT Declaration yet.'} updateSection={updateSection} saveDeclarations={saveDeclarations} />}
    {tab === 'Actual' && <DeclarationPanel portal={portal} sections={sections} phase="Actual" canEdit={portal.canSubmitActual && !submitting} message={!portal.declarationRequired ? 'No declaration sections apply to your selected regime.' : portal.canSubmitActual ? 'Attach supporting files and submit the amounts for payroll review.' : portal.actualDeclarationWindowOpen ? 'POI window is closed for the configured dates.' : 'Payroll has not opened POI yet.'} updateSection={updateSection} saveDeclarations={saveDeclarations} proofFiles={proofFiles} selectProof={(id, file) => setProofFiles(previous => {
      const next = { ...previous }
      if (file) next[id] = file
      else delete next[id]
      return next
    })} />}
  </section>
}

function DeclarationPanel({ portal, sections, phase, canEdit, message, updateSection, saveDeclarations, proofFiles, selectProof }: { portal: TaxPortal; sections: TaxDeclarationSection[]; phase: 'Planned' | 'Actual'; canEdit: boolean; message: string; updateSection: (sectionId: number, patch: Partial<TaxDeclarationSection>) => void; saveDeclarations: (phase: 'Planned' | 'Actual', source: HTMLElement) => void; proofFiles?: Record<number, File>; selectProof?: (id: number, file?: File) => void }) {
  return <section className="tax-declaration-card">
      <h4>{phase === 'Planned' ? 'IT Declaration' : 'Proof of Investment'}</h4>
      <p>{message}{phase === 'Actual' && portal.poiProcessingMonth ? ` POI processing month: ${portal.poiProcessingMonth}.` : ''}</p>
      <div className="tax-phase-strip"><span className={phase === 'Planned' ? 'active' : ''}>Planned</span><span className={phase === 'Actual' ? 'active' : ''}>Actual</span></div>
      <div className="tax-declaration-list">
        {sections.map(item => <article key={item.sectionId}>
          <div><b>{item.code} - {item.name}</b><span>{item.regime} regime / Limit {item.limitAmount ? `Rs ${money(item.limitAmount)}` : 'No limit'} / {(item.proofRequired || portal.requireProofUpload) ? 'Proof required' : 'Proof optional'}</span></div>
          <input disabled={phase !== 'Planned' || !canEdit} value={String(item.plannedAmount || '')} onChange={event => updateSection(item.sectionId, { plannedAmount: Number(event.target.value.replace(/\D/g, '') || 0) })} placeholder="Planned amount" />
          <input disabled={phase !== 'Actual' || !canEdit} value={String(item.actualAmount || '')} onChange={event => updateSection(item.sectionId, { actualAmount: Number(event.target.value.replace(/\D/g, '') || 0) })} placeholder="Actual amount" />
          <div><input disabled={!canEdit} value={item.remarks || ''} onChange={event => updateSection(item.sectionId, { remarks: event.target.value })} placeholder="Remarks" />
            {phase === 'Actual' && <label><span>{proofFiles?.[item.sectionId]?.name || item.proofFileName || 'Attach proof (PDF, JPG or PNG)'}</span><input type="file" aria-label={`${item.code} proof`} disabled={!canEdit} accept=".pdf,.jpg,.jpeg,.png" onChange={event => selectProof?.(item.sectionId, event.target.files?.[0])} /></label>}
          </div>
          <em>{item.status}</em>
        </article>)}
        {!sections.length && <div className="empty-work"><b>No declaration sections available.</b><span>{portal.declarationRequired ? `Payroll has not opened any sections for FY ${portal.financialYear}.` : 'Selected regime does not require investment declarations.'}</span></div>}
      </div>
      <div className="tax-panel-footer"><span>{phase === 'Actual' || portal.requiresApproval || sections.some(item => item.requiresApproval) ? 'Payroll reviews submitted claims.' : 'Submission will be accepted directly.'}</span><button type="button" disabled={!canEdit || !sections.length} onClick={event => saveDeclarations(phase, event.currentTarget)}>Submit {phase === 'Planned' ? 'IT Declaration' : 'POI'}</button></div>
    </section>
}
