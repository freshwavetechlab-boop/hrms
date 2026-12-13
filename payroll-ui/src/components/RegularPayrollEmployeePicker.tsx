import { useMemo, useRef, useState } from 'react'
import { Button, Input, Modal, Pagination } from 'antd'
import { SearchOutlined, UserDeleteOutlined } from '@ant-design/icons'
import type { Employee } from '../types/payroll'
import './RegularPayrollEmployeePicker.css'

export type RegularPayrollPickerEmployee = Pick<Employee, 'id' | 'clientId' | 'employeeCode' | 'firstName' | 'lastName' | 'isActive'>

type Props = {
  clientId: number
  employees: RegularPayrollPickerEmployee[]
  includedIds: number[]
  onChange: (ids: number[]) => void
  disabled?: boolean
  loading?: boolean
}
const rosterPageSize = 40

/** Exclusions apply to the payroll-ready roster for the current run scope. */
export default function RegularPayrollEmployeePicker({ clientId, employees, includedIds, onChange, disabled = false, loading = false }: Props) {
  const [open, setOpen] = useState(false)
  const [search, setSearch] = useState('')
  const [excludedOnly, setExcludedOnly] = useState(false)
  const [page, setPage] = useState(1)
  const eligible = useMemo(() => {
    const seen = new Set<number>()
    return employees.filter(employee => {
      if (employee.clientId !== clientId || !employee.isActive || !Number.isSafeInteger(employee.id) || employee.id <= 0 || seen.has(employee.id)) return false
      seen.add(employee.id)
      return true
    })
  }, [clientId, employees])
  const eligibleIds = useMemo(() => new Set(eligible.map(employee => employee.id)), [eligible])
  const included = new Set(includedIds.filter(id => eligibleIds.has(id)))
  const excludedCount = eligibleIds.size - included.size
  const blocked = disabled || loading
  const selectionScope = useMemo(() => JSON.stringify([clientId, [...eligibleIds].sort((a, b) => a - b)]), [clientId, eligibleIds])
  const current = useRef({ scope: selectionScope, blocked, included })
  current.current = { scope: selectionScope, blocked, included }

  const emit = (ids: number[]) => {
    if (!current.current.blocked && current.current.scope === selectionScope) onChange(ids)
  }
  const options = useMemo(() => eligible.map(employee => {
    const name = `${employee.firstName || ''} ${employee.lastName || ''}`.replace(/\s+/g, ' ').trim() || `Employee ${employee.id}`
    const code = employee.employeeCode?.trim() ?? ''
    return { id: employee.id, code, name, searchText: `${code} ${name}`.toLocaleLowerCase() }
  }), [eligible])
  const searchText = search.trim().toLocaleLowerCase()
  const filtered = options.filter(employee => (!excludedOnly || !included.has(employee.id)) && employee.searchText.includes(searchText))
  const currentPage = Math.min(page, Math.max(1, Math.ceil(filtered.length / rosterPageSize)))
  const visible = filtered.slice((currentPage - 1) * rosterPageSize, currentPage * rosterPageSize)
  const setExcluded = (id: number, exclude: boolean) => {
    const next = new Set(current.current.included)
    if (exclude) next.delete(id)
    else next.add(id)
    emit([...next])
  }
  const close = () => { setOpen(false); setSearch(''); setExcludedOnly(false); setPage(1) }

  if (clientId <= 0 || !eligible.length) return null

  return <>
    <Button danger className="regular-employee-picker-trigger" icon={<UserDeleteOutlined aria-hidden="true" />}
      aria-haspopup="dialog" aria-expanded={open} data-testid="regular-exclude-employees"
      disabled={blocked} onClick={() => { if (!current.current.blocked && current.current.scope === selectionScope) setOpen(true) }}>
      Exclude employees{excludedCount > 0 ? ` (${excludedCount})` : ''}
    </Button>
    <Modal open={open} destroyOnClose title="Exclude employees" className="regular-employee-picker-modal" width={650}
      onCancel={close} footer={<div className="regular-employee-picker-footer">
        <Button disabled={blocked || !excludedCount} onClick={() => emit([...eligibleIds])}>Clear exclusions</Button>
        <Button type="primary" onClick={close}>Done</Button>
      </div>}>
      <div className="regular-employee-picker-toolbar">
        <p>Check an employee to exclude them from this run. Uncheck to include them again.</p>
        <span role="status">{included.size} included · {excludedCount} excluded</span>
      </div>
      <div className="regular-employee-picker-filters">
        <Input aria-label="Search employee name or code" placeholder="Search employee name or code" prefix={<SearchOutlined />}
          value={search} allowClear onChange={event => { setSearch(event.target.value); setPage(1) }} />
        <label className="regular-employee-picker-excluded-only">
          <input type="checkbox" checked={excludedOnly} onChange={event => { setExcludedOnly(event.target.checked); setPage(1) }} />
          Excluded only
        </label>
      </div>
      {visible.length ? <ul key={`${currentPage}:${searchText}:${excludedOnly}`} className="regular-employee-picker-roster" aria-label="Payroll-ready employees">
        {visible.map(employee => {
          const excluded = !included.has(employee.id)
          return <li key={employee.id}>
            <label className={excluded ? 'is-excluded' : undefined}>
              <input type="checkbox" data-employee-id={employee.id} checked={excluded} disabled={blocked}
                aria-label={`Exclude ${employee.name}${employee.code ? ` · ${employee.code}` : ''}`}
                onChange={event => setExcluded(employee.id, event.target.checked)} />
              <span className="regular-employee-picker-name"><strong>{employee.name}</strong>{employee.code && <small>{employee.code}</small>}</span>
              <span className="regular-employee-picker-row-status">{excluded ? 'Excluded' : 'Included'}</span>
            </label>
          </li>
        })}
      </ul> : <p className="regular-employee-picker-empty" role="status">
        {excludedOnly && !excludedCount ? 'No employees excluded.' : 'No matching employees.'}
      </p>}
      {filtered.length > rosterPageSize && <Pagination className="regular-employee-picker-pagination" current={currentPage} total={filtered.length}
        pageSize={rosterPageSize} size="small" showSizeChanger={false} onChange={setPage} />}
    </Modal>
  </>
}
