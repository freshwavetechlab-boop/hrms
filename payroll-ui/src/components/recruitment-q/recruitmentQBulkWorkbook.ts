import { parseImportSourceSheets } from '../../utils/importPreview'
import { downloadXlsx, type XlsxCell, type XlsxSheet } from '../../utils/xlsx'

export type QWorkbookColumn = { key: string; label: string; required?: boolean; allowMissing?: boolean }
export type QWorkbookRow = { rowNumber: number; cells: Record<string, string> }
export type QWorkbookBatch = { batchKey: string; rows: QWorkbookRow[]; updateExisting: boolean }
export type QWorkbookIssue = { rowNumber: number; column: string; message: string }
export type QWorkbookResult = { rowCount: number; published: number; updated: number; issues: QWorkbookIssue[] }

function cleanHeader(value: string) {
  return value.replace(/^\s*\*\s*/, '').trim().toLowerCase()
}

export function downloadQWorkbook(filename: string, sheet: XlsxSheet, references: XlsxSheet[] = [], updateExisting = false) {
  const rows = [['Batch Key', 'Mode'], [crypto.randomUUID(), updateExisting ? 'Update existing' : 'New']]
  downloadXlsx(filename, [sheet, ...references, { name: 'Import Reference', hidden: true, rows }])
}

export function qWorkbookDataRows(columns: QWorkbookColumn[], records: Record<string, string>[]): XlsxCell[][] {
  return records.map(record => columns.map(column => record[column.key] ?? ''))
}

export function qWorkbookSheet(name: string, columns: QWorkbookColumn[], firstRow?: XlsxCell[]): XlsxSheet {
  return {
    name, rows: [columns.map(column => (column.required ? '* ' : '') + column.label), ...(firstRow ? [firstRow] : [])],
    columnWidths: columns.map(column => Math.max(19, column.label.length + 5)), styleHeaderRow: true, freezeRows: 1,
  }
}

export async function readQWorkbook(file: File, name: string, columns: QWorkbookColumn[], hasData?: (cells: Record<string, string>) => boolean) {
  if (!file.name.toLowerCase().endsWith('.xlsx') || file.size > 10 * 1024 * 1024)
    throw new Error('Upload the completed .xlsx template, up to 10 MB.')
  const sheets = await parseImportSourceSheets(file).catch(() => {
    throw new Error('Could not open this Excel file. Download a fresh template and copy your rows into it.')
  })
  const sheet = sheets.find(item => item.name.toLowerCase() === name.toLowerCase())
  const reference = sheets.find(item => item.name === 'Import Reference')?.rows.find(row => row.rowNumber === 2)?.values
  const batchKey = reference?.[0]
  const updateExisting = reference?.[1] === 'Update existing'
  if (!sheet || !batchKey || !/^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(batchKey))
    throw new Error('Use the Excel template downloaded from this screen and keep its sheet names.')
  const headers = sheet.rows.find(row => row.rowNumber === 1)?.values.map(cleanHeader) ?? []
  const indexes = columns.map(column => ({ ...column, index: headers.indexOf(cleanHeader(column.label)) }))
  const issues = indexes.filter(column => column.index < 0 ? !column.allowMissing : headers.lastIndexOf(cleanHeader(column.label)) !== column.index)
    .map(column => ({ rowNumber: 1, column: column.label, message: column.index < 0 ? 'Template column is missing.' : 'Template column appears more than once.' }))
  const rows = sheet.rows.filter(row => row.rowNumber > 1).map(row => ({
    rowNumber: row.rowNumber,
    cells: Object.fromEntries(indexes.map(column => [column.key, (row.values[column.index] ?? '').trim()])),
  })).filter(row => hasData ? hasData(row.cells) : Object.values(row.cells).some(Boolean))
  if (!rows.length && !issues.length) issues.push({ rowNumber: 2, column: name, message: 'Enter at least one row before uploading.' })
  return { batch: { batchKey, rows, updateExisting }, issues, sheets }
}
