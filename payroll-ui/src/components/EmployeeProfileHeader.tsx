import type { Employee } from '../types/payroll'
import { useWindowsMode } from '../theme/workspaceMode'
import { EmployeeMasterPhoto } from './EmployeeProfilePhoto'
import './EmployeeProfileWindows.css'

export function EmployeeProfileHeader({ employee }: { employee: Employee }) {
  const windows = useWindowsMode()
  const name = [employee.firstName, employee.lastName].filter(Boolean).join(' ') || employee.employeeCode
  const details = <>
    <h2>{name}</h2>
    <span>{[employee.employeeCode, employee.designation].filter(Boolean).join(' · ')}</span>
  </>
  return <header className="salary-profile-person">
    {windows ? <>
      <EmployeeMasterPhoto employeeId={employee.id} personName={name} size={48} hasPhoto={employee.hasPhoto} canUpload={false} />
      <div>{details}</div>
    </> : details}
  </header>
}
