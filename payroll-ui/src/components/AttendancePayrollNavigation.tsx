import { useEffect, useState } from 'react'
import { Button, Modal } from 'antd'
import { ArrowRightOutlined } from '@ant-design/icons'
import { PageHeaderPortal } from './layout/AppPageHeader'
import type { AttendancePayrollStep } from '../utils/payrollAttendanceNavigation'

export type AttendancePayrollNavigate = (step: AttendancePayrollStep, scope: { month: string; workLocationId: number; employeeIds?: number[] }) => void
type Props = { onNavigate?: AttendancePayrollNavigate; month: string; workLocationId: number; employeeIds?: number[]; hasUnsavedChanges: boolean; busy: boolean; canContinue: boolean; headerSlot?: string }

export default function AttendancePayrollNavigation(p: Props) {
  const [confirmLeave, setConfirmLeave] = useState(false)
  const employeeScope = p.employeeIds?.join(',') || ''
  useEffect(() => { setConfirmLeave(false) }, [p.month, p.workLocationId, employeeScope])
  const go = () => {
    if (p.busy || !p.canContinue) return
    p.onNavigate?.('run', { month: p.month, workLocationId: p.workLocationId, ...(p.employeeIds ? { employeeIds: [...p.employeeIds] } : {}) })
    setConfirmLeave(false)
  }
  if (!p.onNavigate) return null
  const buttons = <div className="attendance-payroll-navigation">
    <Button type="primary" className="attendance-next-payroll" data-testid="attendance-next-payroll" disabled={p.busy || !p.canContinue}
      onClick={() => p.hasUnsavedChanges ? setConfirmLeave(true) : go()}>Continue to payroll <ArrowRightOutlined /></Button>
  </div>
  return <>
    {p.headerSlot ? <PageHeaderPortal slot={p.headerSlot}>{buttons}</PageHeaderPortal> : buttons}
    <Modal title="Leave unsaved attendance edits?" open={confirmLeave} onCancel={() => setConfirmLeave(false)} onOk={go}
      okText="Discard edits and continue" cancelText="Keep editing" okButtonProps={{ disabled: p.busy }} cancelButtonProps={{ disabled: p.busy }} closable={!p.busy} maskClosable={!p.busy}>
      <p>Your attendance edits have not been saved. Keep editing to review and apply them, or discard them to return to payroll.</p>
    </Modal>
  </>
}
