import { useMemo, useState } from 'react'
import { Alert, Button, Modal, Pagination, Select, Tag } from 'antd'
import { masterProgress, type MasterDecision, type MasterDecisions, type MasterGroup, type MasterReview } from '../utils/bulkMasterResolution'
import './BulkMasterResolution.css'

type Props = {
  review: MasterReview
  clientName: string
  rowLabels?: Map<number, string>
  busy: boolean
  error?: string
  onCancel: () => void
  onContinue: (choices: MasterDecisions) => void
}

const status = {
  inactive: ['Inactive', 'orange'], new: ['New', 'blue'], ambiguous: ['Multiple matches', 'gold'],
  invalid: ['Check value', 'red'], invalidId: ['Check ID', 'red']
}
const perPage = 6

export default function BulkMasterResolution({ review, clientName, rowLabels, busy, error, onCancel, onContinue }: Props) {
  const { groups, options } = review
  const [decisions, setDecisions] = useState<MasterDecisions>({})
  const [page, setPage] = useState(1)
  const { pending, skipped } = masterProgress(groups, decisions)
  const affected = useMemo(() => new Set(groups.flatMap(g => g.rows)).size, [groups])
  const targets = useMemo(() => {
    const result = new Map<string, { label: string; value: number }[]>()
    const linkedFields = new Set(groups.filter(g => g.idColumn != null).map(g => g.field))
    for (const [index, option] of options.entries()) {
      if (!result.has(option.field)) result.set(option.field, [])
      const linked = linkedFields.has(option.field)
      const label = [option.value, option.detail, linked ? '#' + option.id : ''].filter(Boolean).join(' · ')
      result.get(option.field)!.push({ label, value: index })
    }
    return result
  }, [groups, options])
  const setChoice = (g: MasterGroup, choice: MasterDecision) => setDecisions(prev => ({ ...prev, [g.key]: choice }))
  const batch = (action: MasterDecision['action'], matches: MasterGroup[]) =>
    setDecisions(prev => ({ ...prev, ...Object.fromEntries(matches.map(g => [g.key, { action }])) }))
  const inactive = pending.filter(g => g.canSave && g.kind === 'inactive')
  const missing = pending.filter(g => g.canSave && g.kind === 'new')
  const start = (page - 1) * perPage
  const shared = groups.filter(g => g.shared && decisions[g.key]?.action === 'activate' && g.rows.some(n => !skipped.has(n))).length
  return <Modal open centered width={840} title="Master Resolution" className="bulk-master-resolution"
    maskClosable={false} closable={!busy} keyboard={!busy} onCancel={onCancel}
    footer={<div className="bmr-actions">
      <span aria-live="polite">{pending.length ? pending.length + ' left to review' : 'Ready to continue'}{skipped.size > 0 && ' · ' + skipped.size + ' rows to export'}</span>
      <Button disabled={busy} onClick={onCancel}>Back</Button>
      <Button type="primary" loading={busy} disabled={pending.length > 0} onClick={() => onContinue(decisions)}>
        {skipped.size > 0 ? 'Export & continue' : 'Continue'}
      </Button>
    </div>}>
    <div className="bmr-intro"><strong>{clientName}</strong> · {affected} {affected === 1 ? 'row' : 'rows'} · {groups.length} {groups.length === 1 ? 'value' : 'values'}</div>
    <p>Choose once for all rows with the same value. Changes are saved only when you import. Clearing a cell keeps any saved employee value. Skipped rows download as Excel when you continue.</p>
    {error && <Alert type="error" showIcon message={error} />}
    <div className="bmr-tools">
      {groups.some(g => g.canSave && g.kind === 'inactive') && <Button disabled={busy || !inactive.length} onClick={() => batch('activate', inactive)}>Activate all inactive ({inactive.length})</Button>}
      {groups.some(g => g.canSave && g.kind === 'new') && <Button disabled={busy || !missing.length} onClick={() => batch('create', missing)}>Create all new ({missing.length})</Button>}
      <Button disabled={busy || !pending.length} onClick={() => batch('skip', pending)}>Skip remaining</Button>
    </div>
    {shared > 0 && <Alert type="warning" showIcon message={shared + ' shared ' + (shared === 1 ? 'value will' : 'values will') + ' become active for all clients.'} />}
    <div className="bmr-list" key={page}>
      {groups.slice(start, start + perPage).map(group => {
        const [label, color] = status[group.kind]
        const choice = decisions[group.key]
        const matches = targets.get(group.field) ?? []
        const selected = group.rows.filter(n => !skipped.has(n)).length
        const disabled = !selected && choice?.action !== 'skip'
        const actions = [
          ...(group.canSave ? [group.kind === 'inactive' ? { value: 'activate', label: group.shared ? 'Activate for all clients' : 'Activate' } : { value: 'create', label: 'Create for this client' }] : []),
          ...(matches.length ? [{ value: 'map', label: 'Use existing' }] : []),
          ...(!group.required ? [{ value: 'clear', label: group.kind === 'invalidId' ? 'Clear ID only' : 'Clear value' }] : []),
          { value: 'skip', label: 'Skip rows & export' }
        ]
        return <section className="bmr-row" key={group.key}>
          <div>
            <div className="bmr-label">{group.field} <Tag color={color}>{label}</Tag></div>
            <strong>{group.value}</strong>
            <div>{disabled ? 'These rows are already skipped.' : group.reason}</div>
            {!group.canSave && ['inactive', 'new'].includes(group.kind) && <div>Ask a master administrator to {group.kind === 'new' ? 'create' : 'activate'} this value.</div>}
            <details><summary>{group.rows.length} {group.rows.length === 1 ? 'row' : 'rows'}{selected > 0 && selected < group.rows.length && ' · ' + selected + ' remaining'}</summary>
              <div className="bmr-affected">{group.rows.map(n => <div key={n}>Row {n}{rowLabels?.get(n) && ' · ' + rowLabels.get(n)}{skipped.has(n) && ' · Skipped'}</div>)}</div>
            </details>
          </div>
          <div className="bmr-controls">
            <Select aria-label={'Action for ' + group.value} placeholder="Choose action" options={actions}
              value={choice?.action} disabled={busy || disabled}
              onChange={(action: MasterDecision['action']) => setChoice(group, { action })} />
            {choice?.action === 'map' && !disabled && <Select showSearch optionFilterProp="label" aria-label={'Existing ' + group.field}
              placeholder={'Choose ' + group.field.toLowerCase()} options={matches} disabled={busy}
              value={choice.target ? options.indexOf(choice.target) : undefined}
              onChange={(index: number) => setChoice(group, { action: 'map', target: options[index] })} />}
          </div>
        </section>
      })}
    </div>
    {groups.length > perPage && <Pagination size="small" responsive current={page} pageSize={perPage} total={groups.length} showSizeChanger={false} onChange={setPage} />}
  </Modal>
}
