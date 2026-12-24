import { useEffect, useMemo, useRef, useState } from 'react'
import { Alert, Button, Input, Modal, Select, Space, Tag } from 'antd'
import { getJsonResult, postJson } from '../services/apiClient'
import { notifyEmployeeMasterSaved } from '../services/employeeMasterChanges'
import { managerUrl, type Contact, type WorkflowReportingManager as Manager } from '../services/reportingManagers'
import { applyImportManagers, planImportManagers, type groupImportManagers, type ManagerChoice, type ManagerMatch } from '../utils/importReportingManagers'
import type { ImportPreviewData } from '../utils/importPreview'

type Props = {
  groups: ReturnType<typeof groupImportManagers>
  sheet: ImportPreviewData
  clientId: number
  clientName: string
  canAdd: boolean
  onOtherChoices: () => void
  onContinue: (sheet: ImportPreviewData) => Promise<void>
}

export default function ImportReportingManagers({ groups, sheet, clientId, clientName, canAdd, onOtherChoices, onContinue }: Props) {
  const [choices, setChoices] = useState<ManagerChoice[]>(() => groups.map(group => group.contact))
  const [directory, setDirectory] = useState<Manager[]>()
  const [error, setError] = useState('')
  const [progress, setProgress] = useState('')
  const [attempt, setAttempt] = useState(0)
  const controller = useRef<AbortController | null>(null)
  const pending = useRef(false)
  useEffect(() => {
    const request = new AbortController()
    controller.current = request
    void getJsonResult<Manager[]>(managerUrl(clientId), [], { loader: false, toast: false, signal: request.signal })
      .then(result => {
        if (request.signal.aborted) return
        if (result.ok && Array.isArray(result.data)) setDirectory(result.data)
        else setError(result.error || 'Could not load reporting managers for this client.')
      }).catch(() => { if (!request.signal.aborted) setError('Could not load reporting managers. Try again.') })
    return () => request.abort()
  }, [clientId, attempt])
  const options = useMemo(() => directory?.map(manager => ({ value: manager.id,
    label: [manager.displayName, manager.email, manager.mobile].filter(Boolean).join(' · ') })), [directory])
  const plan = useMemo(() => planImportManagers(groups, choices, directory || [], canAdd), [groups, choices, directory, canAdd])
  const ready = plan.filter(item => !item.issue)
  const creating = new Set(ready.filter(item => !item.selected).map(item => item.contact.email)).size
  const busy = !!progress
  const edit = (index: number, change: Partial<ManagerChoice>) =>
    setChoices(previous => previous.map((value, i) => i === index ? { ...value, ...change } : value))
  const resolve = async () => {
    const signal = controller.current?.signal
    if (!directory || !ready.length || pending.current || !signal || signal.aborted) return
    pending.current = true
    setError('')
    const matches: ManagerMatch[] = []
    const created = new Map<string, Manager>()
    let added = 0
    try {
      for (const [index, item] of plan.entries()) {
        if (signal.aborted) return
        if (item.issue) continue
        let manager = item.selected ?? created.get(item.contact.email)
        if (!manager) {
          setProgress('Adding manager ' + (added + 1) + ' of ' + creating)
          const result = await postJson<Contact, Manager | null>(managerUrl(clientId), item.contact, null, { loader: false, toast: false, signal })
          if (signal.aborted) return
          if (!result.ok || !result.data?.id) throw Error(item.contact.displayName + ' · ' + (result.error || 'Could not add the reporting manager.'))
          const saved = result.data
          manager = saved
          created.set(item.contact.email, saved)
          added++
          setDirectory(previous => [...(previous ?? []), saved])
        }
        if (!item.selected) edit(index, { selectedId: manager.id })
        matches.push({ manager, rows: item.rows })
      }
      setProgress('Checking employee rows…')
      await onContinue(applyImportManagers(sheet, matches))
    } catch (failure) {
      if (!signal.aborted) setError((added ? added + ' already saved. ' : '') +
        (failure instanceof Error ? failure.message : 'Could not check these employees. Please try again.'))
    } finally {
      if (added) notifyEmployeeMasterSaved(clientId, { reportingManagersChanged: true })
      pending.current = false
      if (!signal.aborted) setProgress('')
    }
  }
  return <Modal open centered width={840} title="Resolve reporting managers" maskClosable={false} closable={!busy}
    keyboard={!busy} onCancel={onOtherChoices} footer={<Space wrap>
      <Button disabled={busy} onClick={onOtherChoices}>Other options</Button>
      {!directory && error && <Button onClick={() => { setError(''); setAttempt(value => value + 1) }}>Retry</Button>}
      <Button type="primary" disabled={!directory || !ready.length} loading={busy} onClick={() => void resolve()}>
        {progress || (creating ? 'Add ' + creating + (creating === 1 ? ' manager' : ' managers') + ' & recheck' : 'Recheck rows')}
      </Button>
    </Space>}>
    <p><strong>{clientName}</strong> · {groups.reduce((sum, group) => sum + group.rows.length, 0)} employee rows</p>
    <p>{canAdd ? 'Adding a manager saves their account in this client’s reporting manager directory immediately. Employee rows will be checked again before import.'
      : 'Choose a saved reporting manager. You need user management permission to add new managers.'}</p>
    {error && <Alert type="error" showIcon style={{ marginBottom: 12, padding: 18, border: '2px solid #d92d20', fontSize: 16 }} message={error} />}
    {!directory && !error && <p>Checking the client’s directory…</p>}
    {directory && <div style={{ maxHeight: '52vh', overflowY: 'auto' }}>
      {plan.map((item, i) => <section key={i} style={{ border: '1px solid #d4dfea', borderRadius: 12, padding: 16, marginBottom: 10 }}>
        <Space wrap>
          <strong>{[groups[i].contact.displayName, groups[i].contact.email, groups[i].contact.mobile,
            item.userId && 'ID ' + item.userId].filter(Boolean).join(' · ')}</strong>
          <Tag color={item.issue ? 'orange' : 'green'}>{item.selected ? 'Use existing' : item.issue ? 'Needs review' : 'New manager'}</Tag>
        </Space>
        <details style={{ margin: '6px 0 10px' }}><summary>{item.rows.length} affected {item.rows.length === 1 ? 'row' : 'rows'}</summary>
          {item.names.map(name => <div key={name}>{name}</div>)}</details>
        {canAdd && !item.selected && !item.userId && <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: 10, marginBottom: 10 }}>
          {(['displayName','email','mobile'] as const).map((field, j) => <label key={field}>
            {['Manager name', 'Work email', 'Phone (optional)'][j]}{j < 2 && <span style={{color:'#b42318'}}> *</span>}
            <Input value={choices[i][field]} disabled={busy} maxLength={j === 2 ? 40 : 190} onChange={event => edit(i, { [field]: event.target.value })} />
          </label>)}
        </div>}
        {!!options?.length && <Select showSearch allowClear optionFilterProp="label" aria-label={'Existing manager for row ' + item.rows[0]}
          placeholder="Or choose an existing reporting manager" style={{width:'100%'}} disabled={busy}
          value={item.selected?.id} options={options} onChange={selectedId => edit(i, {selectedId})} />}
        {item.issue && <div style={{color:'#b42318',marginTop:6}}>{item.issue}</div>}
      </section>)}
    </div>}
  </Modal>
}
