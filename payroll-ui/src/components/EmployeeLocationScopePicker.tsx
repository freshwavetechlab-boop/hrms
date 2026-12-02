import { useId, useMemo } from 'react'
import { Button, Checkbox, Col, Form, Row, Select, Space } from 'antd'
import type { Employee, WorkLocation } from '../types/payroll'
import { employeeLocationSelection, type EmployeeLocationScope } from '../utils/employeeLocationScope'

type Props = {
  clientId: number
  employees: readonly Employee[]
  locations: readonly WorkLocation[]
  scope: EmployeeLocationScope
  onChange: (scope: EmployeeLocationScope) => void
  disabled?: boolean
}

export default function EmployeeLocationScopePicker({ clientId, employees, locations, scope, onChange, disabled }: Props) {
  const id = useId()
  const { stateOptions, matchingLocations, matchingEmployees, selectedEmployees } = useMemo(
    () => employeeLocationSelection(clientId, employees, locations, scope), [clientId, employees, locations, scope],
  )
  const locationOptions = matchingLocations.map(location => ({ value: location.id, label: [location.name, location.city || location.state].filter(Boolean).join(' · ') }))
  const employeeOptions = matchingEmployees.map(employee => ({ value: employee.id, label: `${employee.employeeCode} · ${employee.firstName} ${employee.lastName}`.trim() }))
  const selectedIds = selectedEmployees.map(employee => employee.id)

  return <Form component="div" layout="vertical" requiredMark={false}>
    <Row gutter={12}>
      <Col xs={24} sm={12}>
        <Form.Item label="State" htmlFor={`${id}-state`} style={{ marginBottom: 12 }}>
          <Select<string> id={`${id}-state`} showSearch allowClear optionFilterProp="label" placeholder="All states"
            className="app-search-select" popupClassName="app-search-select-dropdown" disabled={disabled}
            value={scope.state || undefined} options={stateOptions} notFoundContent="No states in Work Location Master"
            onChange={state => onChange({ state: state ?? '', locationIds: [], employeeIds: null })} />
        </Form.Item>
      </Col>
      <Col xs={24} sm={12}>
        <Form.Item label="Work Location" htmlFor={`${id}-locations`} style={{ marginBottom: 12 }}>
          <Select<number[]> id={`${id}-locations`} mode="multiple" showSearch allowClear optionFilterProp="label" placeholder="All matching locations"
            className="app-search-select" popupClassName="app-search-select-dropdown" disabled={disabled}
            value={scope.locationIds} options={locationOptions} maxTagCount={1}
            notFoundContent="No work locations match this state"
            onChange={locationIds => onChange({ ...scope, locationIds, employeeIds: null })} />
        </Form.Item>
      </Col>
    </Row>
    <small>Leave blank for all states and work locations.</small>
    <Form.Item label="Employees" htmlFor={`${id}-employees`} style={{ marginTop: 10, marginBottom: 0 }}>
      <Select<number[]> id={`${id}-employees`} mode="multiple" showSearch optionFilterProp="label" placeholder="Choose employees"
        className="app-search-select" popupClassName="app-search-select-dropdown" disabled={disabled}
        value={selectedIds} options={employeeOptions} maxTagCount={0} maxTagPlaceholder={hidden => `${hidden.length} selected`}
        notFoundContent="No employees match this scope" onChange={employeeIds => onChange({ ...scope, employeeIds })} />
      <Space size="middle" wrap>
        <Checkbox checked={matchingEmployees.length > 0 && selectedIds.length === matchingEmployees.length}
          indeterminate={selectedIds.length > 0 && selectedIds.length < matchingEmployees.length}
          disabled={disabled || !matchingEmployees.length}
          onChange={event => onChange({ ...scope, employeeIds: event.target.checked ? null : [] })}>Select all matching employees ({matchingEmployees.length})</Checkbox>
        <Button size="small" type="link" disabled={disabled || !selectedIds.length}
          onClick={() => onChange({ ...scope, employeeIds: [] })}>Clear selection</Button>
      </Space>
    </Form.Item>
  </Form>
}
