import { useMemo, useState, type ReactNode } from 'react'
import { Alert, Button, Modal, Segmented } from 'antd'
import { CalendarOutlined, DownloadOutlined, EditOutlined, UploadOutlined } from '@ant-design/icons'
import { Link } from 'react-router-dom'
import type { XlsxCell, XlsxSheet } from '../utils/xlsx'
import DataTable, { type Column } from './DataTable'

export type ProgressWorkbook = { fileName: string; sheets: XlsxSheet[] }
export type ProgressAttendanceEditor = (mode: 'edit' | 'upload', onState: (state: { dirty: boolean; busy: boolean }) => void) => ReactNode

type PreviewRow = { id: number; cells: XlsxCell[] }
const cellValue = (cell: XlsxCell) => typeof cell === 'object' ? cell.value : cell
const columnWidths: Record<string, number> = {
  Employee: 205, EmployeeName: 205, EmployeeCode: 165, 'Employee Code': 165, 'Work location': 210,
  WorkLocation: 210, Status: 184, 'Review reason': 320, 'Next step': 360, 'Gross incl. one-time earnings': 255,
  'Total deductions': 185, 'Pay run': 120, Selection: 135,
}

function SheetPreview({ sheet, ctcLink }: { sheet: XlsxSheet; ctcLink?: (employeeCode: string) => string | undefined }) {
  const rows = useMemo(() => sheet.rows.slice(1).map((cells, id) => ({ id, cells })), [sheet])
  const columns = useMemo<Column<PreviewRow>[]>(() => sheet.rows[0].map((cell, index) => {
    const label = String(cellValue(cell))
    return {
      key: String(index), label, width: columnWidths[label] ?? 150, wrap: true,
      value: row => cellValue(row.cells[index]) ?? '',
      ...(label === 'Review reason' && ctcLink ? { render: (row: PreviewRow) => {
        const reason = cellValue(row.cells[index])
        const codeColumn = sheet.rows[0].findIndex(cell => cellValue(cell) === 'Employee Code')
        const href = ctcLink(String(cellValue(row.cells[codeColumn]) ?? ''))
        return <>{reason}{href && <div><Link to={href} target="_blank" rel="noopener">Edit CTC</Link></div>}</>
      } } : {}),
    }
  }), [sheet, ctcLink])
  return <DataTable rows={rows} columns={columns} getRowId={row => row.id}
    hideExport rowLabel="employees" scrollY="clamp(130px, 49dvh, 580px)" emptyText="No matching employees on this sheet." />
}

export default function PayrollProgressPreview({ status, period, scope, locationPicker, workbook, onDownload, onClose, onOpenAttendance, attendanceEditor, ctcLink }: {
  status: string; period: string; scope: string; locationPicker?: ReactNode; workbook: ProgressWorkbook | string
  onDownload: (book: ProgressWorkbook) => void; onClose: (refreshAttendance: boolean) => void
  onOpenAttendance?: () => void
  attendanceEditor?: ProgressAttendanceEditor
  ctcLink?: (employeeCode: string) => string | undefined
}) {
  const [sheetName, setSheetName] = useState('')
  const [editor, setEditor] = useState<'edit' | 'upload'>()
  const [editorState, setEditorState] = useState({ dirty: false, busy: false })
  const sheets = typeof workbook === 'string' ? [] : workbook.sheets
  const active = sheets.find(sheet => sheet.name === sheetName) ?? sheets.find(sheet => sheet.rows.length > 1) ?? sheets[0]
  const total = sheets.reduce((sum, sheet) => sum + sheet.rows.length - 1, 0)
  const canUpload = sheets.some(sheet => sheet.name === 'Attendance' && sheet.rows.length > 1)
  const close = () => {
    if (editorState.busy) return
    if (editorState.dirty && !window.confirm('Close without saving the remaining attendance changes?')) return
    onClose(!!editor)
  }
  return <Modal open centered width="min(1380px, 96vw)" className="regular-progress-preview" onCancel={close}
    closable={!editorState.busy} maskClosable={false}
    title={<div className="regular-preview-title"><strong>{editor ? 'Edit pending attendance' : status}</strong><span>{period}{(!locationPicker || editor) && ` · ${scope}`}</span>{!editor && locationPicker}</div>}
    footer={<div className="regular-preview-footer">
      {!editor && <span>{total > 0 && `Full workbook · ${total.toLocaleString('en-IN')} ${total === 1 ? 'employee' : 'employees'}${sheets.length > 1 ? ' · All sheets' : ''}`}</span>}
      <Button disabled={editorState.busy} onClick={close}>Close</Button>
      {!editor && <>
        <Button type={onOpenAttendance ? 'default' : 'primary'} icon={<DownloadOutlined />} disabled={!total}
          onClick={() => { if (typeof workbook !== 'string') onDownload(workbook) }}>Download Excel</Button>
        {attendanceEditor && canUpload && <Button icon={<UploadOutlined />} onClick={() => setEditor('upload')}>Upload Excel</Button>}
        {onOpenAttendance && <Button icon={<CalendarOutlined />} onClick={onOpenAttendance}>Open attendance</Button>}
        {attendanceEditor && canUpload && <Button type="primary" icon={<EditOutlined />} onClick={() => setEditor('edit')}>Edit attendance</Button>}
      </>}
    </div>}>
    {editor && attendanceEditor ? attendanceEditor(editor, setEditorState) : typeof workbook === 'string' ? <Alert type="warning" message={workbook} showIcon /> : <>
      {sheets.length > 1 && <Segmented aria-label="Workbook sheets" value={active.name} onChange={value => setSheetName(String(value))}
        options={sheets.map(sheet => ({ value: sheet.name, label: `${sheet.name} (${sheet.rows.length - 1})` }))} />}
      {active && <SheetPreview key={active.name} sheet={active} ctcLink={ctcLink} />}
    </>}
  </Modal>
}
