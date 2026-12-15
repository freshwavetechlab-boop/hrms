import { Radio, Select } from 'antd'
import { SwapOutlined, UserAddOutlined } from '@ant-design/icons'
import { useEffect, useId, useState } from 'react'
import { getJsonResult, postJson } from '../../services/apiClient'
import './RecruitmentQEditor.css'

const path = '/api/recruitment/quick/bulk-candidates'
const options = { toast: false as const, loader: false, timeoutMs: 120_000 }
export type CandidateHiring = { replacement: boolean; employeeIds: number[] }
type ReplacementEmployee = { id: number; employeeCode: string; name: string; status: string }

export const prepareCandidateIntakeJob = (clientId: number, requestKey: string, replacement: boolean) =>
  postJson(`${path}/intake-job?clientId=${clientId}`, { requestKey, replacement }, null as { positionId: number } | null, options)

export const saveCandidateReplacement = (clientId: number, positionIds: number[], employeeIds: number[]) =>
  postJson(`${path}/replacement?clientId=${clientId}`, { positionIds, employeeIds }, false, options)

export default function RecruitmentQCandidateHiring({ clientId, value, disabled, onChange }: {
  clientId: number; value: CandidateHiring; disabled: boolean; onChange: (value: CandidateHiring) => void
}) {
  const hiringTypeId = useId()
  const [employees, setEmployees] = useState<ReplacementEmployee[]>()
  const [error, setError] = useState('')
  useEffect(() => {
    if (!value.replacement) return
    let active = true
    void getJsonResult(`${path}/replacement-employees?clientId=${clientId}`, [] as ReplacementEmployee[], options).then(result => {
      if (!active) return
      setEmployees(result.data)
      setError(result.ok ? '' : 'Could not load employees.')
    })
    return () => { active = false }
  }, [clientId, value.replacement])

  return <>
    <div className="wide" role="radiogroup" aria-label="Hiring type">
      <Radio.Group className="recruitment-q-hiring-type" name={hiringTypeId}
        disabled={disabled} value={value.replacement ? 'replacement' : 'new'}
        onChange={event => onChange({ replacement: event.target.value === 'replacement', employeeIds: [] })}>
        <Radio.Button value="new"><UserAddOutlined aria-hidden="true" /> New Hiring</Radio.Button>
        <Radio.Button value="replacement"><SwapOutlined aria-hidden="true" /> Replacement Hiring</Radio.Button>
      </Radio.Group>
    </div>
    {value.replacement && <label className="wide">
      Employees to replace (optional)
      <Select mode="multiple" aria-label="Employees to replace" placeholder="Choose employees"
        style={{ width: '100%' }} optionFilterProp="label" disabled={disabled} loading={!employees}
        value={value.employeeIds} onChange={employeeIds => onChange({ replacement: true, employeeIds })}
        notFoundContent={error || undefined}
        options={employees?.map(employee => ({ value: employee.id, label: `${employee.name} · ${employee.employeeCode} · ${employee.status}` }))} />
      {value.employeeIds.some(id => employees?.some(employee => employee.id === id && employee.status === 'Active')) &&
        <small>Selected active employees will be marked Resigned when you save.</small>}
    </label>}
  </>
}
