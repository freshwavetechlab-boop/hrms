import type { IconName } from '../components/AppIcon'

export type ArtworkName = IconName | 'travel' | 'suitcase' | 'payrollSetup' | 'payBatch' | 'spreadsheet' | 'mail' | 'approvals' | 'contract' | 'bank' | 'ledger' | 'avatar' | 'reminders' | 'pilot' | 'support'
  | 'contactCall' | 'contactMessage' | 'managerMessage'
  | 'handset' | 'mobile' | 'address' | 'emailAt' | 'smsChat' | 'chatPhone' | 'mailFilter' | 'mailRefresh'
  | 'Inbox' | 'Sent' | 'Outbox' | 'Drafts' | 'Archived' | 'mailSearch' | 'mailRead' | 'mailPreview'
  | 'employeeId' | 'employeeKey' | 'activate' | 'deactivate' | 'resign' | 'salaryWallet'
  | 'employeeCards' | 'employeeTable' | 'employeeAdd' | 'jobBag' | 'calendarCheck' | 'profilePlus'

const dashboardIcons: Record<string, { classic: IconName; windows?: ArtworkName }> = {
  overview: { classic: 'dashboard' },
  workforce: { classic: 'employees' },
  payroll: { classic: 'payruns' },
  attendance: { classic: 'calendar' },
  approvals: { classic: 'role', windows: 'approvals' },
  'excel-payslips': { classic: 'payslip', windows: 'spreadsheet' },
  recruitment: { classic: 'job' },
}
export const classicDashboardIcon = (code: string): IconName => dashboardIcons[code]?.classic ?? 'reports'
export const dashboardIcon = (code: string): ArtworkName => dashboardIcons[code]?.windows ?? classicDashboardIcon(code)

// Specific destinations take priority over broad words such as pay, client or dashboard.
const destinations: Record<string, ArtworkName> = {
  FrevMeet: 'support',
  Organization: 'org', Clients: 'building', 'Work Locations': 'location',
  'Dropdown Masters': 'dropdown', Attachments: 'paperclip', 'Client Config Check': 'shield',
  'Client Billing Configuration': 'billing', 'Travel & Expense Policies': 'suitcase',
  'Scheduled Jobs': 'history', 'Payroll Setup': 'payrollSetup', 'Leave & Attendance': 'calendar',
  'Salary Templates': 'template', 'Payslip Templates': 'payslip', 'Statutory Setup': 'bank',
  'Travel Advances': 'travel', 'Pay Run': 'payBatch', 'Regular Run': 'run', 'Off-cycle Run': 'offcycle',
  Adjustments: 'adjustments', 'Employee Tax Profile': 'tax', 'Pay History': 'history',
  'Employee Communication': 'mail', 'Org Structure': 'workflow', 'Employee Master': 'employees',
  'Salary Register': 'ledger', 'Excel Payslips': 'spreadsheet', 'Payslip Register': 'payslip',
  'Payroll Summary': 'reports', 'Bank Transfer Report': 'bank', 'Monthly Advice Report': 'mail',
  'Net Pay Report': 'money', 'Department Payroll Cost': 'org', 'Payroll Reports': 'payBatch',
  'Work Orders': 'contract', 'Open Positions': 'job', 'Hiring Requests': 'request',
  'Pending for approval': 'approvals', 'Offers & Pre-Onboarding': 'mail', 'Talent Pool': 'employees',
  'Department Head Assignments': 'role', 'API Catalog': 'api', 'Client Billing Report': 'billing',
}
export function menuArtwork(label: string, fallback: IconName): ArtworkName {
  return destinations[label.replace(/ \(\d+\)$/, '')] ?? fallback
}
