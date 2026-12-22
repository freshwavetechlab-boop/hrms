import { useLayoutEffect, useMemo, useRef, useState } from 'react'
import { Button, Input, Modal, Pagination } from 'antd'
import { FileExcelOutlined, UserDeleteOutlined } from '@ant-design/icons'
import type { Employee } from '../types/payroll'
import './RegularPayrollEmployeePicker.css'

type Props = {
  clientId: number
  employees: Employee[]
  includedIds: number[]
  onChange: (ids: number[]) => void
  onExport: (excluded: Employee[], signal: AbortSignal) => Promise<void>
  disabled?: boolean
  loading?: boolean
}
const rosterPageSize = 40

/** Exclusions apply to the payroll-ready roster for the current run scope. */
export default function RegularPayrollEmployeePicker({ clientId, employees, includedIds, onChange, onExport, disabled = false, loading = false }: Props) {
  const [open, setOpen] = useState(false)
  const [search, setSearch] = useState('')
  const [excludedOnly, setExcludedOnly] = useState(false)
  const [page, setPage] = useState(1)
  const [exporting, setExporting] = useState(false)
  const [exportError, setExportError] = useState<{ scope: string; message: string } | null>(null)
  const download = useRef<AbortController | null>(null)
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
  const blocked = disabled || loading || exporting
  const selectionScope = useMemo(() => JSON.stringify([clientId, [...eligibleIds].sort((a, b) => a - b)]), [clientId, eligibleIds])
  const excluded = eligible.filter(employee => !included.has(employee.id))
  const exportScope = JSON.stringify([clientId, excluded.map(employee => employee.id), open, disabled, loading])
  const current = useRef({ scope: selectionScope, exportScope, blocked, included, search, excludedOnly })
  useLayoutEffect(() => { current.current = { scope: selectionScope, exportScope, blocked, included, search, excludedOnly } })
  useLayoutEffect(() => () => download.current?.abort(), [exportScope])

  const exportExcluded = async () => {
    if (!open || current.current.blocked || current.current.exportScope !== exportScope || download.current || !excluded.length) return
    const controller = new AbortController()
    download.current = controller
    setExportError(null)
    setExporting(true)
    try {
      await onExport(excluded, controller.signal)
    } catch (error) {
      if (!controller.signal.aborted) setExportError({ scope: exportScope, message: error instanceof Error ? error.message : 'Could not export excluded employees.' })
      controller.abort()
    } finally {
      download.current = null
      setExporting(false)
    }
  }

  const emit = (ids: number[]) => {
    if (!current.current.blocked && current.current.scope === selectionScope) onChange(ids)
  }
  const options = useMemo(() => eligible.map(employee => {
    const name = `${employee.firstName || ''} ${employee.lastName || ''}`.replace(/\s+/g, ' ').trim() || `Employee ${employee.id}`
    const code = employee.employeeCode?.trim() ?? ''
    return { id: employee.id, code, name, searchText: `${code} ${name}`.toUpperCase() }
  }), [eligible])
  const codeIndex = useMemo(() => {
    const ids = new Map<string, number | null>()
    for (const employee of options) {
      const code = employee.code.toUpperCase()
      if (code) ids.set(code, ids.has(code) ? null : employee.id)
    }
    return ids
  }, [options])
  const searchText = search.trim().toUpperCase()
  const tokens = searchText.split(/[\s,]+/).filter(Boolean)
  const codes = [...new Set(tokens)]
  const textMatches = options.filter(employee => employee.searchText.includes(searchText))
  // Keep normal multi-word name searches. Lists only match complete employee codes.
  const bulk = tokens.length > 1 && (/[,\r\n]/.test(searchText) || !textMatches.length || codes.every(code => codeIndex.has(code)))
  const matchedIds = new Set(bulk ? codes.map(code => codeIndex.get(code)).filter((id): id is number => id != null) : [])
  const missing = bulk ? codes.filter(code => !codeIndex.has(code)) : []
  const ambiguous = bulk ? codes.filter(code => codeIndex.get(code) === null) : []
  const matches = bulk ? options.filter(employee => matchedIds.has(employee.id)) : textMatches
  const filtered = excludedOnly ? matches.filter(employee => !included.has(employee.id)) : matches
  const toExclude = bulk ? matches.filter(employee => included.has(employee.id)).length : 0
  const excludeMatched = () => {
    const latest = current.current
    if (!toExclude || latest.search !== search || latest.excludedOnly || latest.exportScope !== exportScope) return
    emit([...latest.included].filter(id => !matchedIds.has(id)))
  }
  const currentPage = Math.min(page, Math.max(1, Math.ceil(filtered.length / rosterPageSize)))
  const visible = filtered.slice((currentPage - 1) * rosterPageSize, currentPage * rosterPageSize)
  const setExcluded = (id: number, exclude: boolean) => {
    const next = new Set(current.current.included)
    if (exclude) next.delete(id)
    else next.add(id)
    emit([...next])
  }
  const close = () => { download.current?.abort(); setExportError(null); setOpen(false); setSearch(''); setExcludedOnly(false); setPage(1) }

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
        <Button className="regular-employee-picker-export" icon={<FileExcelOutlined />} loading={exporting}
          disabled={blocked || !excludedCount} onClick={exportExcluded}>
          Export Excluded Employees{excludedCount > 0 ? ` (${excludedCount})` : ''}
        </Button>
        <Button type="primary" onClick={close}>Done</Button>
      </div>}>
      <div className="regular-employee-picker-toolbar">
        <p>Check employees to exclude them, or paste codes separated by spaces, commas or new lines.</p>
        <span role="status">{included.size} included · {excludedCount} excluded</span>
      </div>
      <div className="regular-employee-picker-filters">
        <Input.TextArea aria-label="Search employee name or code" placeholder="Search by name or paste employee codes" autoSize={{ minRows: 1, maxRows: 3 }}
          value={search} allowClear onChange={event => { setSearch(event.target.value); setPage(1) }} />
        <label className="regular-employee-picker-excluded-only">
          <input type="checkbox" checked={excludedOnly} onChange={event => { setExcludedOnly(event.target.checked); setPage(1) }} />
          Excluded only
        </label>
      </div>
      {bulk && <div className="regular-employee-picker-matches">
        <div role="status">
          <strong>{matches.length} matched</strong>
          {matches.length > toExclude && <span> · {matches.length - toExclude} already excluded</span>}
          {missing.length > 0 && <div>Not found in this run · {missing.join(', ')}</div>}
          {ambiguous.length > 0 && <div>Multiple employees share these codes · {ambiguous.join(', ')}</div>}
        </div>
        {!excludedOnly && toExclude > 0 && <Button danger icon={<UserDeleteOutlined />} disabled={blocked} onClick={excludeMatched}>
          Exclude matched ({toExclude})
        </Button>}
      </div>}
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
      {exportError?.scope === exportScope && <p className="regular-employee-picker-error" role="alert">{exportError.message}</p>}
    </Modal>
  </>
}
