import { useRef, useState } from 'react'
import { Alert, Button, Space, Table } from 'antd'
import { EnvironmentOutlined } from '@ant-design/icons'
import type { PayRun } from '../types/payroll'
import { savePayslipLocations, type LocationPayslipIssue } from '../services/payslipService'
import SearchSelect from './SearchSelect'

type Props = {
  run: PayRun
  issues: LocationPayslipIssue[]
  onSaving: (busy: boolean) => void
  onSaved: (count: number, masterChanges: number) => void
  onCancel: () => void
}

export default function PayslipReferenceEditor({ run, issues, onSaving, onSaved, onCancel }: Props) {
  const [overrides, setOverrides] = useState<Record<number, number>>({})
  const [review, setReview] = useState(false)
  const [error, setError] = useState('')
  const [saving, setSaving] = useState(false)
  const pending = useRef(false)
  const choices: Record<number, number> = {}
  const selected: LocationPayslipIssue[] = []
  for (const issue of issues) {
    // Clearing a preselected location stores 0 so it stays blank when returning from review.
    const id = overrides[issue.employeeId] ?? issue.masterLocationId
    if (!issue.version || id <= 0) continue
    if (!issue.locations.some(site => site.selectable && site.workLocationId === id)) continue
    choices[issue.employeeId] = id
    selected.push(issue)
  }
  const changes = selected.filter(row => row.masterLocationId !== choices[row.employeeId]).length
  const save = async () => {
    if (pending.current || !review || !selected.length) return
    pending.current = true
    setError(''); setSaving(true); onSaving(true)
    try {
      const result = await savePayslipLocations(run, selected.map(row => ({
        employeeId: row.employeeId, workLocationId: choices[row.employeeId], version: row.version!,
      })))
      const receipt = result.data
      if (!result.ok || !receipt || receipt.payRunId !== run.id || receipt.clientId !== run.clientId ||
        receipt.payPeriod !== run.payPeriod || receipt.savedCount !== selected.length || receipt.masterChanges !== changes) {
        throw Error(result.error || 'Save could not be confirmed. Reload the list before trying again.')
      }
      onSaved(receipt.savedCount, receipt.masterChanges)
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'Reload the list and check the locations before trying again.')
    } finally {
      pending.current = false
      setSaving(false); onSaving(false)
    }
  }

  return <section aria-label="Monthly reference locations" className="payslip-reference-editor">
    <div className="payslip-reference-heading">
      <strong><EnvironmentOutlined /> {review ? 'Review locations' : 'Monthly reference locations'}</strong>
      <span>{selected.length} of {issues.length} selected</span>
    </div>
    <p>{review
      ? `Save these references for draft #${run.id}. ${changes} Employee Master work ${changes === 1 ? 'location will change' : 'locations will change'} from today. This can affect future attendance and payroll. Saved pay amounts stay the same.`
      : 'Matching Master locations are preselected. Choose a location for the remaining employees or clear a selection to leave it pending. Saving also updates Work location in Employee Master.'}</p>
    <Table<LocationPayslipIssue> size="small" rowKey="employeeId" pagination={false} tableLayout="fixed"
      dataSource={review ? selected : issues} scroll={{ x: 730, y: 'clamp(160px, 40vh, 480px)' }}
      columns={[
        { title: 'Employee', width: '30%', render: (_, row) => <div className="payslip-reference-person"><strong>{row.employeeName}</strong><small>{row.employeeCode}</small></div> },
        { title: 'Current Master location', width: '30%', render: (_, row) => row.masterLocationName || (row.masterLocationId ? `Location #${row.masterLocationId}` : 'Not assigned') },
        { title: review ? 'Location to save' : 'Monthly reference location', width: '40%', render: (_, row) => {
          const options = row.locations.filter(site => site.selectable).map(site => ({ value: site.workLocationId, label: site.workLocationName }))
          if (!row.version || !options.length) return <span>Review the saved assignments for this employee.</span>
          if (review) return <div className="payslip-reference-person">
            <strong>{options.find(option => option.value === choices[row.employeeId])?.label}</strong>
            <small>{choices[row.employeeId] === row.masterLocationId ? 'Already in Master' : 'Updates Employee Master'}</small>
          </div>
          return <SearchSelect ariaLabel={`Monthly location for ${row.employeeCode}`} allowClear
            placeholder="Choose a saved location" options={options} value={choices[row.employeeId]}
            onChange={value => setOverrides(current => ({ ...current, [row.employeeId]: Number(value) || 0 }))} />
        } },
      ]} />
    {error && <Alert type="error" showIcon message={error} action={<Button disabled={saving} onClick={onCancel}>Reload list</Button>} />}
    <div className="payslip-reference-actions">
      <span>{review ? `${changes} Master ${changes === 1 ? 'change' : 'changes'}` : 'Unselected employees stay pending.'}</span>
      <Space wrap>
        {review ? <>
          <Button disabled={saving} onClick={() => { setReview(false); setError('') }}>Back</Button>
          <Button type="primary" loading={saving} onClick={() => void save()}>Save to payroll &amp; Master ({selected.length})</Button>
        </> : <>
          <Button onClick={onCancel}>Cancel</Button>
          <Button type="primary" disabled={!selected.length} onClick={() => setReview(true)}>Review selection ({selected.length})</Button>
        </>}
      </Space>
    </div>
  </section>
}
