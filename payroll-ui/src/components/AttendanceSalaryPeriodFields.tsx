import { useRef, useState } from 'react'
import { Col, Form, Input, Row } from 'antd'
import { attendanceCycleDayOptions, attendanceCycleEndOptions, attendanceCyclePreview, currentAttendanceMonth, suggestedAttendanceCycleEnd } from '../utils/attendanceCycle'
import SearchSelect from './SearchSelect'
import './AttendancePolicySettings.css'

type Props = {
  startDay: number
  endDay: number
  onCycleChange: (start: number, end: number) => void
  previewMonth: string
  onPreviewMonthChange: (month: string) => void
  cutoffDay: number | null
  onCutoffChange: (day: number | null) => void
  disabled?: boolean
}

const periodOptions = [{ value: 'calendar', label: 'Calendar month' }, { value: 'custom', label: 'Custom cycle' }]
const cutoffOptions = [{ value: '', label: 'No cutoff' }, ...attendanceCycleEndOptions]

export default function AttendanceSalaryPeriodFields({ startDay, endDay, onCycleChange, previewMonth, onPreviewMonthChange,
  cutoffDay, onCutoffChange, disabled }: Props) {
  const [editingCustom, setEditingCustom] = useState(false)
  const previousCustom = useRef<{ startDay: number; endDay: number } | null>(null)
  const calendarDates = startDay === 1 && endDay === 31
  const custom = editingCustom || !calendarDates
  const preview = attendanceCyclePreview(previewMonth, startDay, endDay)

  const changeMode = (mode: string) => {
    if (mode === 'calendar') {
      if (!calendarDates) previousCustom.current = { startDay, endDay }
      setEditingCustom(false)
      onCycleChange(1, 31)
    } else {
      setEditingCustom(true)
      if (calendarDates && previousCustom.current) onCycleChange(previousCustom.current.startDay, previousCustom.current.endDay)
    }
  }

  return <>
    <section className="attendance-salary-period" aria-label="Salary period">
      <Row gutter={12}>
        <Col xs={24} sm={12}><Form.Item label="Salary period">
          <SearchSelect value={custom ? 'custom' : 'calendar'} options={periodOptions} onChange={changeMode} disabled={disabled} testId="salary-period-mode" />
        </Form.Item></Col>
        <Col xs={24} sm={12}><Form.Item label="Payroll month preview">
          <Input aria-label="Payroll month preview" type="month" value={previewMonth} disabled={disabled} data-testid="salary-period-month"
            onChange={event => onPreviewMonthChange(event.target.value || currentAttendanceMonth())} />
        </Form.Item></Col>
      </Row>
      {custom && <Row gutter={12}>
        <Col xs={24} sm={12}><Form.Item label="Start day" extra={startDay > 1 ? 'Previous month' : 'Payroll month'}>
          <SearchSelect value={startDay} options={attendanceCycleDayOptions} disabled={disabled} testId="salary-period-start"
            onChange={value => {
              const day = Number(value)
              if (day === startDay) return
              setEditingCustom(true)
              onCycleChange(day, suggestedAttendanceCycleEnd(day))
            }} />
        </Form.Item></Col>
        <Col xs={24} sm={12}><Form.Item label="End day" extra="Payroll month">
          <SearchSelect value={endDay} options={attendanceCycleEndOptions} disabled={disabled} testId="salary-period-end"
            onChange={value => { setEditingCustom(true); onCycleChange(startDay, Number(value)) }} />
        </Form.Item></Col>
      </Row>}
      <div className="attendance-salary-period-preview" aria-live="polite">
        <span>{preview.label}</span>
        {preview.days > 0 && <strong>{preview.days} payroll days</strong>}
      </div>
    </section>
    <Form.Item label="Attendance cutoff" extra="Attendance submission deadline in the payroll month.">
      <SearchSelect value={cutoffDay ?? ''} options={cutoffOptions} disabled={disabled} testId="attendance-cutoff-day"
        onChange={value => onCutoffChange(value === '' ? null : Number(value))} />
    </Form.Item>
  </>
}
