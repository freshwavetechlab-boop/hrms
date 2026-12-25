import { useEffect, useMemo, useRef, useState } from 'react'
import { Alert, Button, Segmented, Select, Spin } from 'antd'
import { AppstoreOutlined, EnvironmentOutlined, ReloadOutlined, SaveOutlined } from '@ant-design/icons'
import type { Component, Structure, StructureLine, WorkLocation } from '../types/payroll'
import type { HardshipRateUpdate, WageRateUpdate, LocationSalaryRulesDocument } from '../types/locationSalaryRules'
import { getLocationSalaryRules, saveLocationSalaryRules } from '../services/locationSalaryRulesService'
import { locationRuleFormulaText, locationRuleKnownTokens, locationRuleLegacyHint, locationTemplateFormula, replaceLocationFormula, resolveLocationSalaryRule, validateLocationRuleFormula } from '../utils/locationSalaryRules'
import { usePayrollCatalogue } from '../services/payrollCalculationService'
import { useSessionPreference } from '../hooks/useRecruitmentPreferences'
import { scopeSalaryTemplates } from '../utils/salaryTemplateContext'
import { useAuthSession } from './AuthGate'
import SalaryFormulaInput from './SalaryFormulaInput'
import CategoryRatesEditor from './HardshipRatesEditor'
import EmployeeSalaryRules from './EmployeeSalaryRules'
import { nonNegativeSalaryAmount } from '../utils/salaryTemplateFormulaValidation'
import './LocationSalaryRulesEditor.css'

type Props = {
  clientId: number
  locations: WorkLocation[]
  components: Component[]
  templates?: Structure[]
  componentIds?: string[]
  initialComponentIds?: string[]
  templateLines?: StructureLine[]
  onTemplateRuleChange?: (componentId: string, formula: string) => void
  templateId?: string
  workLocationId?: number
  onSaved?: (document: LocationSalaryRulesDocument) => void
  onDirtyChange?: (dirty: boolean) => void
  onBusyChange?: (busy: boolean) => void
}
type Selector = { workLocationId: number }

export default function LocationSalaryRulesEditor({ clientId, locations, components, templates = [], componentIds, initialComponentIds, templateLines, onTemplateRuleChange, templateId, workLocationId, onSaved, onDirtyChange, onBusyChange }: Props) {
  const session = useAuthSession()
  const [document, setDocument] = useState<LocationSalaryRulesDocument | null>(null)
  const [baseline, setBaseline] = useState(''), [loading, setLoading] = useState(false), [saving, setSaving] = useState(false)
  const [error, setError] = useState(''), [message, setMessage] = useState(''), [reload, setReload] = useState(0)
  const [dimension, setDimension] = useState<'Location' | 'Category' | 'Designation' | 'Employee Type'>('Location')
  const [mode, setMode] = useState<'Location formulas' | 'Hardship rates'>('Location formulas')
  const [categoryMode, setCategoryMode] = useState<'Category formulas' | 'Wage Rates'>('Category formulas')
  const [ratesDirty, setRatesDirty] = useState(false)
  const requestScope = useRef(0), saveRequest = useRef<AbortController | null>(null)
  const [selectedColumns, setSelectedColumns] = useSessionPreference<string[]>(`location-salary-rules.columns:${session?.user.id}:${clientId}`, [])
  const [selectedLocations, setSelectedLocations] = useSessionPreference<number[]>(`location-salary-rules.locations:${session?.user.id}:${clientId}`, workLocationId ? [workLocationId] : [])
  const [selectedTemplateId, setSelectedTemplateId] = useSessionPreference<string>(`location-salary-rules.template:${session?.user.id}:${clientId}`, '')
  const [formulaDrafts, setFormulaDrafts] = useState<Record<string, string>>({})
  const initialColumnsKey = initialComponentIds?.join('|') || ''
  useEffect(() => { if (initialColumnsKey) setSelectedColumns(initialColumnsKey.split('|')) }, [clientId, initialColumnsKey]) // eslint-disable-line react-hooks/exhaustive-deps
  const applicableTemplates = useMemo(() => scopeSalaryTemplates(templates.filter(template => template.active && template.id > 0 && template.lines.length > 0), clientId), [templates, clientId])
  const selectedTemplate = applicableTemplates.find(template => String(template.id) === (templateId || selectedTemplateId)) || (!templateId && applicableTemplates.length === 1 ? applicableTemplates[0] : undefined)
  const contextLines = templateLines ?? selectedTemplate?.lines, contextTemplateId = templateLines ? templateId : selectedTemplate ? String(selectedTemplate.id) : undefined
  const chooseTemplate = !templateLines && applicableTemplates.length > 1 && !selectedTemplate
  const active = useMemo(() => components.filter(component => component.active && component.componentRole !== 'Information'), [components])
  const included = [...new Set((componentIds ?? contextLines?.map(line => String(line.componentId)) ?? (chooseTemplate ? [] : active.map(component => String(component.id)))).filter(id => active.some(component => String(component.id) === id)))]
  const catalogue = usePayrollCatalogue(active.filter(component => included.includes(String(component.id))), clientId > 0, included, undefined, { clientId })
  const formulaValues = catalogue.values.filter(value => !/^LOCATION_[A-Z0-9_]+_(RATE|VALUE)$/i.test(value.token))
  const tokens = formulaValues.map(value => value.token), catalogueReady = !catalogue.loading && !catalogue.error && tokens.length > 0
  const roster = locations.filter(location => location.clientId === clientId && location.isActive)
    .sort((a, b) => a.id === workLocationId ? -1 : b.id === workLocationId ? 1 : a.name.localeCompare(b.name))
  const hardshipCategories = new Map(document?.locations.map(site => [site.workLocationId, site.hardshipCategory]))
  const dirty = !!document && JSON.stringify(document) !== baseline
  const canManage = !!session && (!session.user.clientId || session.user.clientId === clientId) && (session.user.permissions.includes('settings.manage') || session.user.permissions.includes('client.settings.manage'))
  const columns = [...new Set(selectedColumns.filter(id => included.includes(id)))]
  const visibleLocations = roster.filter(location => selectedLocations.includes(location.id))
  const editable = !!document && document.clientId === clientId && canManage && !loading && !saving
  const formulaRules = document?.rules.filter(rule => rule.active && rule.calculationType === 'Formula' && included.includes(rule.componentId)) || []
  const problems = formulaRules.flatMap(rule => {
    const component = active.find(item => String(item.id) === rule.componentId)
    const label = rule.workLocationId ? roster.find(location => location.id === rule.workLocationId)?.name || `Location #${rule.workLocationId}` : 'Saved default'
    const errors = rule.formula?.trim() ? validateLocationRuleFormula(rule.formula, catalogueReady ? locationRuleKnownTokens(tokens, component) : undefined, nonNegativeSalaryAmount(component)) : ['Clear the empty override or enter a formula.']
    return errors.map(text => `${label} · ${component?.name || rule.componentId}: ${text}`)
  })
  const formulasPending = formulaRules.length > 0 && catalogue.loading
  const catalogueBlocked = formulaRules.length > 0 && !catalogueReady
  useEffect(() => { onDirtyChange?.(dirty || ratesDirty) }, [dirty, ratesDirty, onDirtyChange])
  useEffect(() => { onBusyChange?.(saving); return () => onBusyChange?.(false) }, [saving, onBusyChange])
  useEffect(() => { if (workLocationId) setSelectedLocations([workLocationId]) }, [clientId, workLocationId]) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    const sequence = ++requestScope.current, controller = new AbortController()
    saveRequest.current?.abort(); saveRequest.current = null; setSaving(false)
    setDocument(null); setBaseline(''); setFormulaDrafts({}); setError(''); setMessage('')
    if (!clientId) { setLoading(false); return }
    setLoading(true)
    void (async () => {
      try {
        const result = await getLocationSalaryRules(clientId, { signal: controller.signal })
        if (controller.signal.aborted || requestScope.current !== sequence) return
        if (!result.ok || result.data.clientId !== clientId) { setError(result.error || 'Unable to load this client’s location salary rules.'); return }
        setDocument(result.data); setBaseline(JSON.stringify(result.data))
        if (onTemplateRuleChange) {
          const configured = result.data.rules.filter(rule => rule.active && included.includes(rule.componentId))
          if (!reload && !configured.length && result.data.hardshipRates?.length) setMode('Hardship rates')
          if (configured.length) {
            setSelectedColumns([...new Set(configured.map(rule => rule.componentId))])
            const sites = roster.filter(site => configured.some(rule => rule.workLocationId === site.id
              || !rule.workLocationId && rule.cityCategory && result.data.locations.some(row =>
                row.workLocationId === site.id && row.cityCategory === rule.cityCategory)))
            setSelectedLocations(sites.map(site => site.id))
          }
        }
      } catch (error) {
        if (!controller.signal.aborted && requestScope.current === sequence) setError(error instanceof Error ? error.message : 'Unable to load this client’s location salary rules.')
      } finally { if (!controller.signal.aborted && requestScope.current === sequence) setLoading(false) }
    })()
    return () => { controller.abort(); requestScope.current++; saveRequest.current?.abort() }
  }, [clientId, reload]) // eslint-disable-line react-hooks/exhaustive-deps

  const update = (next: LocationSalaryRulesDocument) => { setDocument(next); setMessage(''); setError('') }
  const refresh = () => { if (saving || (dirty || ratesDirty) && !window.confirm('Discard unsaved salary rules and reload?')) return; catalogue.reload(); setReload(value => value + 1) }
  const save = async (rate?: HardshipRateUpdate | WageRateUpdate) => {
    if (!editable || !document || (!rate && (!dirty || problems.length || catalogueBlocked)) || saveRequest.current) return
    const requestClient = clientId, sequence = requestScope.current, controller = new AbortController()
    saveRequest.current = controller
    setSaving(true); setError(''); setMessage('')
    try {
      const result = await saveLocationSalaryRules(document, { signal: controller.signal }, rate)
      if (controller.signal.aborted || requestScope.current !== sequence) return
      if (!result.ok) { setError(result.status === 409 ? `${result.error || 'These rules changed in another window.'} Reload and review your changes before saving.` : result.error || 'Unable to save location salary rules.'); return }
      if (result.data.clientId !== requestClient) { setError('The server returned a different client. Refresh before continuing.'); return }
      setDocument(result.data); setBaseline(JSON.stringify(result.data)); setFormulaDrafts({})
      setMessage(!rate ? 'Location formulas saved.' : 'wageRate' in rate ? 'Wage rate saved.' : rate.locationChanges
        ? 'Hardship rate and Work Location master updated.' : 'Hardship rates saved.')
      onSaved?.(result.data)
    } catch (error) {
      if (!controller.signal.aborted && requestScope.current === sequence) setError(error instanceof Error ? error.message : 'Unable to save location salary rules.')
    } finally {
      if (saveRequest.current === controller) saveRequest.current = null
      if (!controller.signal.aborted && requestScope.current === sequence) setSaving(false)
    }
  }
  const directRule = (selector: Selector, componentId: string) => document?.rules.find(rule => rule.active && rule.componentId === componentId && rule.workLocationId === selector.workLocationId)
  const mainFormula = (id: string) => {
    const component = active.find(item => String(item.id) === id)
    return component ? locationTemplateFormula(component, contextLines?.find(item => String(item.componentId) === id)) : '0'
  }
  const ruleCell = (selector: Selector, component: Component, label: string) => {
    if (!document) return null
    const id = String(component.id), direct = directRule(selector, id)
    const effective = resolveLocationSalaryRule(document, id, selector.workLocationId, contextTemplateId)
    const inherited = effective && effective !== direct, legacy = locationRuleLegacyHint(effective)
    const key = `${selector.workLocationId}|${id}`
    const value = formulaDrafts[key] ?? (locationRuleFormulaText(effective) || (contextLines ? mainFormula(id) : ''))
    return <div className="location-salary-rule-cell">
      <SalaryFormulaInput nonNegative={nonNegativeSalaryAmount(component)} label={`${label} · ${component.name} formula`} value={value} values={formulaValues} includedComponentIds={included} excludeComponentId={id} reviewTokens={catalogueReady ? locationRuleKnownTokens(tokens, component) : undefined}
        disabled={!editable} defaultOnClear={false} placeholder={contextLines ? '0' : 'Use assigned template'} title={legacy || (inherited ? `Saved default: ${locationRuleFormulaText(effective) || 'saved calculation'}` : contextLines ? 'Starts with this template’s formula. Edit to override this work location. Enter 0 to pay zero.' : 'Uses each employee’s assigned template until you enter a location formula. Enter 0 to pay zero.')}
        onChange={text => { setFormulaDrafts(current => ({ ...current, [key]: text })); update(replaceLocationFormula(document, selector, id, text, direct?.id || crypto.randomUUID())) }} />
      {legacy && <small className="location-salary-legacy-hint">{legacy}</small>}
      {inherited && <small>Saved default applies</small>}
      {direct && <Button size="small" type="link" disabled={!editable} aria-label={`Clear ${label} ${component.name} formula`} onClick={() => { setFormulaDrafts(current => { const next = { ...current }; delete next[key]; return next }); update(replaceLocationFormula(document, selector, id, '', direct.id)) }}>Use {resolveLocationSalaryRule({ ...document, rules: document.rules.filter(rule => rule !== direct) }, id, selector.workLocationId, contextTemplateId) ? 'saved default' : contextLines ? 'Main' : 'employee template'}</Button>}
    </div>
  }
  const matrix = <div className="location-salary-rule-table-scroll"><table className="location-salary-rule-table">
    <thead><tr><th scope="col">Work location</th>{columns.map(id => { const component = active.find(item => String(item.id) === id)!; return <th key={id} scope="col"><strong>{component.name}</strong><small>{component.code}</small>{contextLines ? <small className="location-salary-main-formula" title={mainFormula(id)}>Main: {mainFormula(id)}</small> : <small>Employee template</small>}</th> })}</tr></thead>
    <tbody>{visibleLocations.map(location => <tr key={location.id} className={location.id === workLocationId ? 'is-current' : ''}><th scope="row"><strong>{location.name}</strong><small>{[location.city, location.state].filter(Boolean).join(' · ') || 'State / City not set'}</small></th>{columns.map(id => <td key={id}>{ruleCell({ workLocationId: location.id }, active.find(item => String(item.id) === id)!, location.name)}</td>)}</tr>)}</tbody>
  </table></div>

  const tabs = onTemplateRuleChange && <Segmented className="salary-rules-tabs" aria-label="Salary rule type" block
    options={['Location', 'Category', 'Designation', 'Employee Type']} value={dimension} disabled={saving || dirty || ratesDirty}
    onChange={value => { setDimension(value as typeof dimension); setMessage('') }} />
  if (dimension !== 'Location' && onTemplateRuleChange && templateLines) return <section className="location-salary-rules-editor">
    {tabs}
    {dimension === 'Category' && <header>
      <Segmented aria-label="Category rules" value={categoryMode} options={['Category formulas', 'Wage Rates']} disabled={saving}
        onChange={value => {
          if (ratesDirty && !window.confirm('Discard unsaved wage rate changes?')) return
          setCategoryMode(value as typeof categoryMode); setMessage('')
        }} />
      {categoryMode === 'Wage Rates' && <Button size="small" icon={<ReloadOutlined />} disabled={loading || saving} onClick={refresh}>Reload</Button>}
    </header>}
    {catalogue.error && <Alert type="error" message={catalogue.error} action={<Button onClick={catalogue.reload}>Retry</Button>} />}
    {dimension === 'Category' && categoryMode === 'Wage Rates' ? <>
      {error && <Alert type="error" showIcon message={error} />}
      {message && <Alert type="success" showIcon message={message} />}
      {(loading || catalogue.loading) && <Spin />}
      {document?.clientId === clientId && <CategoryRatesEditor key={document.clientId + ':' + document.revision}
        wageCategories={formulaValues.filter(item => item.source === 'Employee category').map(item => item.meaning)}
        saved={document.wageRates ?? []} editable={editable && catalogueReady} saving={saving}
        onDirtyChange={setRatesDirty} onSave={update => void save(update)} />}
    </> : <Spin spinning={catalogue.loading}>
      <EmployeeSalaryRules key={dimension} dimension={dimension} lines={templateLines} components={active}
        catalogue={formulaValues} editable={canManage && catalogueReady} onApply={onTemplateRuleChange} />
    </Spin>}
  </section>
  return <section className="location-salary-rules-editor" aria-label="Location formulas">
    {tabs}
    <header><Segmented aria-label="Salary component rules" value={mode} options={['Location formulas', 'Hardship rates']} disabled={loading || saving} onChange={value => {
      if ((dirty || ratesDirty) && !window.confirm('Discard unsaved changes and switch rules?')) return
      if (dirty) { setDocument(JSON.parse(baseline) as LocationSalaryRulesDocument); setFormulaDrafts({}) }
      setMode(value as typeof mode); setError(''); setMessage('')
    }} /><Button size="small" icon={<ReloadOutlined />} disabled={loading || saving} onClick={refresh}>Reload</Button></header>
    {error && <Alert type="error" showIcon message={error} />}
    {message && !ratesDirty && <Alert type="success" showIcon message={message} />}
    {loading && <Spin />}
    {!clientId && <Alert type="info" message="Select a client to configure its location salary rules." />}
    {mode === 'Hardship rates' ? document?.clientId === clientId && <CategoryRatesEditor key={`${document.clientId}:${document.revision}`} saved={document.hardshipRates ?? []}
      sites={roster.map(site => ({ id: site.id, name: site.name, city: site.city, state: site.state, category: hardshipCategories.get(site.id) || '' }))}
      editable={editable} saving={saving} onDirtyChange={setRatesDirty} onSave={update => void save(update)} /> : <>
    {!templateLines && applicableTemplates.length > 1 && <label className="location-salary-column-picker"><span>Template formulas</span><Select aria-label="Location formula salary template" showSearch optionFilterProp="label" disabled={loading || saving} placeholder="Choose a salary template" value={selectedTemplate?.id ? String(selectedTemplate.id) : undefined} options={applicableTemplates.map(template => ({ value: String(template.id), label: template.name }))} onChange={setSelectedTemplateId} /></label>}
    {!templateLines && applicableTemplates.length === 1 && <span>Template formulas: {selectedTemplate?.name}</span>}
    {(catalogue.error || formulaRules.length > 0 && !catalogue.loading && !tokens.length) && <Alert type="warning" showIcon message="Formula inputs are unavailable" description={catalogue.error || 'Retry loading formula inputs before saving.'} action={<Button onClick={catalogue.reload}>Retry</Button>} />}
    {problems.length > 0 && <Alert type="error" showIcon message={`Review ${problems.length} formula cell${problems.length === 1 ? '' : 's'} before saving`} description={problems.slice(0, 3).join(' ')} />}
    <div className="location-salary-selectors">
      <label className="location-salary-column-picker"><span><EnvironmentOutlined /> 1. Work locations</span><Select mode="multiple" showSearch allowClear maxTagCount="responsive" popupClassName="location-salary-picker-popup" optionFilterProp="label" aria-label="Location formula work locations" disabled={!document || loading || saving} placeholder="Choose work locations" value={visibleLocations.map(location => location.id)} options={roster.map(location => ({ value: location.id, label: [location.name, location.city, location.state].filter(Boolean).join(' · ') }))} onChange={setSelectedLocations} /></label>
      <label className="location-salary-column-picker"><span><AppstoreOutlined /> 2. Salary components</span><Select mode="multiple" showSearch allowClear maxTagCount="responsive" popupClassName="location-salary-picker-popup" optionFilterProp="label" aria-label="Location formula component columns" disabled={!document || loading || saving || !visibleLocations.length || chooseTemplate} placeholder={chooseTemplate ? 'Choose a salary template first' : 'Choose salary components'} value={columns} options={active.filter(component => included.includes(String(component.id))).map(component => ({ value: String(component.id), label: `${component.name} · ${component.code}` }))} onChange={setSelectedColumns} /></label>
    </div>
    {!!document && (!roster.length ? <Alert type="info" message="Create a Work Location for this client first." /> : !visibleLocations.length ? <div className="location-salary-rules-empty">Choose work locations first.</div> : !columns.length ? <div className="location-salary-rules-empty">Choose salary components to show their formulas.</div> : matrix)}
    <footer><div><span>Blank keeps the saved default or assigned template · 0 = zero.</span><span>{formulasPending ? 'Loading formula inputs before save…' : catalogueBlocked ? 'Retry formula inputs before saving.' : 'Only edited location formulas are changed.'}</span></div><Button type="primary" icon={<SaveOutlined />} loading={saving} disabled={!editable || !dirty || problems.length > 0 || catalogueBlocked} onClick={() => void save()}>Save location formulas</Button></footer>
    <span className="location-salary-live" aria-live="polite">{dirty ? 'Unsaved location salary rule changes.' : message}</span>
    </>}
  </section>
}
