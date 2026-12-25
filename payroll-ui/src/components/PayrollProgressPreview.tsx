import { useMemo, useState, type ReactNode } from 'react'
import { Alert, Button, Modal, Segmented } from 'antd'
import { DownloadOutlined } from '@ant-design/icons'
import type { XlsxCell, XlsxSheet } from '../utils/xlsx'
import DataTable, { type Column } from './DataTable'

export type ProgressWorkbook = { fileName: string; sheets: XlsxSheet[] }

type PreviewRow = { id: number; cells: XlsxCell[] }
const cellValue = (cell: XlsxCell) => typeof cell === 'object' ? cell.value : cell
const columnWidths: Record<string, number> = {
  Employee: 205, EmployeeName: 205, EmployeeCode: 165, 'Employee Code': 165, 'Work location': 210,
  WorkLocation: 210, Status: 184, 'Review reason': 320, 'Next step': 360, 'Gross incl. one-time earnings': 255,
  'Total deductions': 185, 'Pay run': 120, Selection: 135,
}

function SheetPreview({ sheet }: { sheet: XlsxSheet }) {
  const rows = useMemo(() => sheet.rows.slice(1).map((cells, id) => ({ id, cells })), [sheet])
  const columns = useMemo<Column<PreviewRow>[]>(() => sheet.rows[0].map((cell, index) => {
    const label = String(cellValue(cell))
    return {
      key: String(index), label, width: columnWidths[label] ?? 150, wrap: true,
      value: row => cellValue(row.cells[index]) ?? '',
    }
  }), [sheet])
  return <DataTable rows={rows} columns={columns} getRowId={row => row.id}
    hideExport rowLabel="employees" scrollY="clamp(130px, 49dvh, 580px)" emptyText="No matching employees on this sheet." />
}

export default function PayrollProgressPreview({ status, period, scope, locationPicker, workbook, onDownload, onClose }: {
  status: string; period: string; scope: string; locationPicker?: ReactNode; workbook: ProgressWorkbook | string
  onDownload: (book: ProgressWorkbook) => void; onClose: () => void
}) {
  const [sheetName, setSheetName] = useState('')
  const sheets = typeof workbook === 'string' ? [] : workbook.sheets
  const active = sheets.find(sheet => sheet.name === sheetName) ?? sheets.find(sheet => sheet.rows.length > 1) ?? sheets[0]
  const total = sheets.reduce((sum, sheet) => sum + sheet.rows.length - 1, 0)
  return <Modal open centered width="min(1380px, 96vw)" className="regular-progress-preview" onCancel={onClose}
    title={<div className="regular-preview-title"><strong>{status}</strong><span>{period}{!locationPicker && ` · ${scope}`}</span>{locationPicker}</div>}
    footer={<div className="regular-preview-footer">
      <span>{total > 0 && `Full workbook · ${total.toLocaleString('en-IN')} ${total === 1 ? 'employee' : 'employees'}${sheets.length > 1 ? ' · All sheets' : ''}`}</span>
      <Button onClick={onClose}>Close</Button>
      <Button type="primary" icon={<DownloadOutlined />} disabled={!total}
        onClick={() => { if (typeof workbook !== 'string') onDownload(workbook) }}>Download Excel</Button>
    </div>}>
    {typeof workbook === 'string' ? <Alert type="warning" message={workbook} showIcon /> : <>
      {sheets.length > 1 && <Segmented aria-label="Workbook sheets" value={active.name} onChange={value => setSheetName(String(value))}
        options={sheets.map(sheet => ({ value: sheet.name, label: `${sheet.name} (${sheet.rows.length - 1})` }))} />}
      {active && <SheetPreview key={active.name} sheet={active} />}
    </>}
  </Modal>
}
