import type { ReportResult } from '../services/reportingService'
import { xlsxColumnName, type XlsxCell, type XlsxSheet } from './xlsx'

export const billingHeaderLabels = ['Department', 'Company', 'Month'] as const
export type BillingReportRow = ReportResult['rows'][number]

const dayColumns = new Set(['Total Days', 'Payable Days', 'Present Days', 'LOP Days'])
export const isBillingDayColumn = (name: string) => dayColumns.has(name)
const textColumns = new Set(['Employee Code', 'Employee Name', 'Work Location', 'Billing Region', 'Department', 'Bank Name', 'Account No.', 'IFSC', 'UAN', 'ESIC'])

export function regionalBillingTotals(rows: BillingReportRow[]) {
  const groups = new Map<string, BillingReportRow[]>()
  for (const row of rows) {
    const region = String(row['Billing Region'] || 'Unassigned')
    const group = groups.get(region) ?? []
    group.push(row)
    groups.set(region, group)
  }
  const summarize = (region: string, group: BillingReportRow[], grandTotal = false) => {
    const totals = clientBillingFinalTotals(['Gross', 'Billing Adjustment', 'Service Charge', 'GST', 'Invoice'], group)
    const pending = group.filter(row => typeof row.Invoice !== 'number').length
    const count = new Set(group.filter(row => row['Billing Adjustment'] == null).map(row => row['Employee Code'])).size
    const money = (column: string) => typeof totals[column] === 'number' ? totals[column] as number : null
    const invoice = pending === 0 ? money('Invoice') : null
    const gst = pending === 0 ? money('GST') : null
    return { region, count, gross: money('Gross'), adjustment: money('Billing Adjustment'), service: pending === 0 ? money('Service Charge') : null,
      taxable: invoice === null || gst === null ? null : Math.round((invoice - gst) * 100) / 100, gst, invoice, pending, grandTotal }
  }
  const totals = [...groups].sort(([a], [b]) => a.localeCompare(b)).map(([name, group]) => summarize(name, group))
  if (rows.length) totals.push(summarize('Grand total', rows, true))
  return totals
}

export function regionalBillingSheet(rows: BillingReportRow[]): XlsxSheet {
  const adjusted = rows.some(row => row['Billing Adjustment'] != null)
  return { name: 'Regional subtotals', freezeRows: 1, columnWidths: [28, 14, 18, ...(adjusted ? [20] : []), 18, 18, 18, 20, 18], rows: [
    ['Billing Region', 'Employees', 'Gross', ...(adjusted ? ['Billing Adjustment'] : []), 'Service Charge', 'Taxable Value', 'GST', 'Invoice', 'Pending billing rows']
      .map(value => ({ value, style: 'borderedHeader' })),
    ...regionalBillingTotals(rows).map(item => [
      { value: item.region, style: item.grandTotal ? 'borderedBold' : 'bordered' } as XlsxCell,
      item.count, ...[item.gross, ...(adjusted ? [item.adjustment] : []), item.service, item.taxable, item.gst, item.invoice].map((value): XlsxCell =>
        value === null ? '—' : { value, style: item.grandTotal ? 'boldAmount' : 'borderedCurrency' }), item.pending,
    ]),
  ] }
}

export function clientBillingFinalTotals(columns: string[], rows: BillingReportRow[], customColumns: readonly string[] = []): BillingReportRow {
  const totals: BillingReportRow = {}
  const labelColumn = columns.find(name => textColumns.has(name) || customColumns.includes(name)
    || rows.some(row => typeof row[name] === 'string' || typeof row[name] === 'boolean'))
  if (labelColumn) totals[labelColumn] = 'Total'
  for (const column of columns) {
    if (column === labelColumn || textColumns.has(column) || customColumns.includes(column)) continue
    let hundredths: number | null = null
    for (const row of rows) {
      const value = row[column]
      if (typeof value === 'number' && Number.isFinite(value)) {
        hundredths = (hundredths ?? 0) + Math.round(value * 100)
      }
    }
    totals[column] = hundredths === null ? null : hundredths / 100
  }
  return totals
}

export function billingMonthLabel(month: string, style: 'short' | 'long' = 'short') {
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) return ''
  const date = new Date(month + '-01T00:00:00Z')
  if (style === 'long') return date.toLocaleDateString('en-GB', { month: 'long', year: 'numeric', timeZone: 'UTC' })
  return `${date.toLocaleDateString('en-US', { month: 'short', timeZone: 'UTC' })}-${month.slice(2, 4)}`
}

export function clientBillingFinalSheet(
  headings: { label: string; value: string }[],
  columns: string[],
  employees: BillingReportRow[],
  includeTotal = true,
  customColumns: readonly string[] = [],
): XlsxSheet {
  if (!columns.length) throw new Error('Select at least one report column to export.')
  // Keep column D for the standard layout and fit the banner to narrower selections.
  const valueIndex = columns.length >= 4 ? 3 : 1
  const mergedCells: NonNullable<XlsxSheet['mergedCells']> = []
  const bannerRows = [...headings, { label: '', value: '' }].map(({ label, value }, index): XlsxCell[] => {
    if (columns.length === 1) return [{ value: [label, value].filter(Boolean).join(' · '), style: 'yellowBanner' }]
    const row = index + 1
    if (valueIndex > 1) mergedCells.push({ row, firstColumn: 1, lastColumn: valueIndex })
    if (columns.length > valueIndex + 1) mergedCells.push({ row, firstColumn: valueIndex + 1, lastColumn: columns.length })
    return columns.map((_, col): XlsxCell => ({ value: col === 0 ? label : col === valueIndex ? value : '', style: 'yellowBanner' }))
  })
  const firstDataRow = bannerRows.length + 2
  const lastDataRow = firstDataRow + employees.length - 1
  const totals = includeTotal && employees.length ? clientBillingFinalTotals(columns, employees, customColumns) : null
  const totalRow = totals && columns.map((key, index): XlsxCell => {
    const value = totals[key]
    if (typeof value !== 'number') return { value: value === 'Total' ? value : '', style: value === 'Total' ? 'borderedHeader' : 'bordered' }
    const letter = xlsxColumnName(index + 1)
    return { value, formula: `SUM(${letter}${firstDataRow}:${letter}${lastDataRow})`, style: isBillingDayColumn(key) ? 'bordered' : 'borderedCurrency' }
  })
  return {
    name: 'Client Billing Final Report',
    rows: [
      ...bannerRows,
      columns.map(value => ({ value, style: 'verticalHeader' })),
      ...employees.map(employee => columns.map((key): XlsxCell => {
        const value = Object.hasOwn(employee, key) && !customColumns.includes(key) ? employee[key] : null
        return typeof value === 'number' && !textColumns.has(key)
          ? { value, style: isBillingDayColumn(key) ? 'bordered' : 'borderedCurrency' }
          : { value: String(value ?? ''), style: 'bordered' }
      })),
      ...(totalRow ? [totalRow] : []),
    ],
    mergedCells,
    columnWidths: columns.map((name, index) => {
      const width = /address|e-?mail/i.test(name) ? 38 : name === 'Employee Name' || name === 'Work Location' ? 28 : 17
      if (columns.length === 1) return Math.min(255, Math.max(width, ...headings.map(h => h.label.length + h.value.length + 5)))
      if (columns.length === valueIndex + 1 && index === valueIndex) return Math.min(255, Math.max(width, ...headings.map(h => h.value.length + 2)))
      return width
    }),
    headerRowHeight: 110,
    freezeRows: bannerRows.length + 1,
  }
}
