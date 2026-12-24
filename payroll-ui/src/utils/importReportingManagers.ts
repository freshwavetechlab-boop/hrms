import type { EmployeeImportReviewRow } from '../services/settingsService'
import type { ImportPreviewData } from './importPreview'
import type { Contact, WorkflowReportingManager as Manager } from '../services/reportingManagers'

type ManagerGroup = { contact: Contact; userId: string; rows: number[]; names: string[] }
export type ManagerChoice = Contact & { selectedId?: number }
export type ManagerMatch = { rows: number[]; manager: Manager }

const fields = {
  displayName: 'Reporting Manager Name', email: 'Reporting Manager Email',
  mobile: 'Reporting Manager Phone', userId: 'Reporting Manager User Id',
}
const key = (text: string) => text.trim().toLowerCase()
const phone = (text: string) => text.replace(/\D/g, '').slice(-10)
function managerColumns(headers: string[]) {
  const names = headers.map(header => key(header).replace(/[\s_-]/g, ''))
  return {
    displayName: names.indexOf('reportingmanagername'),
    email: names.findIndex(h => h === 'reportingmanageremail' || h === 'reportingmanagerworkemail'),
    mobile: names.findIndex(h => ['reportingmanagerphone','reportingmanagermobile','reportingmanagerphonenumber'].includes(h)),
    userId: names.indexOf('reportingmanageruserid'),
  }
}

export function groupImportManagers(sheet: ImportPreviewData, reviews: EmployeeImportReviewRow[]) {
  const groups = new Map<string, ManagerGroup>()
  const columns = managerColumns(sheet.headers)
  for (const review of reviews) {
    if (!review.needsReportingManager) continue
    const row = sheet.rows[review.rowNumber - 2]
    const read = (field: keyof typeof columns) => row?.[columns[field]]?.trim() || ''
    const displayName = read('displayName'), email = key(read('email')), mobile = read('mobile'), userId = read('userId')
    if (!displayName && !email && !mobile && !userId) continue
    const identity = JSON.stringify([userId, key(displayName), email, phone(mobile) || mobile])
    const group: ManagerGroup = groups.get(identity) ?? { contact: {displayName,email,mobile}, userId, rows: [], names: [] }
    group.rows.push(review.rowNumber)
    group.names.push(['Row ' + review.rowNumber, review.importedEmployeeName, review.proposedEmployeeCode].filter(Boolean).join(' · '))
    groups.set(identity, group)
  }
  return [...groups.values()]
}

export function planImportManagers(groups: ManagerGroup[], choices: ManagerChoice[], directory: Manager[], canAdd: boolean) {
  const byId = new Map(directory.map(entry => [entry.id, entry]))
  const byEmail = new Map(directory.map(entry => [key(entry.email), entry]))
  const phones = new Set(directory.map(entry => phone(entry.mobile || '')).filter(Boolean))
  const emails = new Map<string, number>(), mobiles = new Map<string, number>()
  const contacts = new Set<string>()
  for (const choice of choices) if (!choice.selectedId) {
    const email = key(choice.email), mobile = phone(choice.mobile)
    const identity = JSON.stringify([key(choice.displayName), email, mobile])
    if (contacts.has(identity)) continue
    contacts.add(identity)
    if (email) emails.set(email, (emails.get(email) || 0) + 1)
    if (mobile) mobiles.set(mobile, (mobiles.get(mobile) || 0) + 1)
  }
  return groups.map((group, index) => {
    const choice = choices[index]
    const contact = { displayName: choice.displayName.trim(), email: key(choice.email), mobile: choice.mobile.trim() }
    const mobile = phone(contact.mobile)
    const selected = choice.selectedId ? byId.get(choice.selectedId) : undefined
    const existing = byEmail.get(contact.email)
    let issue = ''
    if (!selected) {
      if (!canAdd || group.userId || choice.selectedId) issue = 'Choose an existing manager for these rows.'
      else if (existing) issue = 'This email belongs to ' + existing.displayName + '. Choose their saved profile or correct the email.'
      else if (mobile && phones.has(mobile)) issue = 'This phone is already in the directory. Choose the manager or correct the phone.'
      else if (!contact.displayName || contact.displayName.length > 190) issue = 'Enter the manager’s name.'
      else if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(contact.email) || contact.email.length > 190) issue = 'Enter the manager’s work email.'
      else if (contact.mobile && (mobile.length !== 10 || /^0+$/.test(mobile) || contact.mobile.length > 40))
        issue = 'Correct the phone number or leave it blank.'
      else if ((emails.get(contact.email) || 0) > 1 || (mobiles.get(mobile) || 0) > 1)
        issue = 'Different entries share this email or phone. Check their details before adding a manager.'
    }
    return { ...group, contact, selected, issue }
  })
}

// Update only the workbook, then the standard preflight checks identity and the reporting chain again.
export function applyImportManagers(sheet: ImportPreviewData, matches: ManagerMatch[]) {
  const headers = [...sheet.headers], columns = managerColumns(headers)
  const rows = sheet.rows.map(row => [...row])
  if (columns.userId < 0) columns.userId = headers.push(fields.userId) - 1
  for (const row of rows) while (row.length < headers.length) row.push('')
  for (const match of matches) {
    const manager = match.manager
    for (const n of match.rows) {
      const row = rows[n - 2]
      if (!row || !manager.id) throw Error('Check the uploaded rows again before assigning the manager.')
      row[columns.userId] = String(manager.id)
      if (columns.displayName >= 0) row[columns.displayName] = manager.displayName
      if (columns.email >= 0) row[columns.email] = manager.email
      if (columns.mobile >= 0) row[columns.mobile] = manager.mobile || ''
    }
  }
  return { headers, rows }
}
