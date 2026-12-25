import { useMemo, useState, type ReactNode } from 'react'
import { Alert, Button, Modal, Segmented } from 'antd'
import { CalendarOutlined, DownloadOutlined, EditOutlined, TeamOutlined, UploadOutlined } from '@ant-design/icons'
import { useNavigate } from 'react-router-dom'
import type { XlsxCell, XlsxSheet } from '../utils/xlsx'
import DataTable, { type Column } from './DataTable'

export type ProgressWorkbook = { fileName: string; sheets: XlsxSheet[] }
export type ProgressAttendanceEditor = (mode: 'edit' | 'upload', onState: (state: { dirty: boolean; busy: boolean }) => void, employeeId?: number) => ReactNode
type RowAction = (rowIndex: number, code: string, employeeId?: number) =>
  { label: string; href: string } | { label: string; open: () => void } | { label: string; employeeId: number } | undefined

type PreviewRow = { id: number; cells: XlsxCell[] }
const cellValue = (cell: XlsxCell) => typeof cell === 'object' ? cell.value : cell
const columnWidths: Record<string, number> = {
  Employee: 205, EmployeeName: 205, EmployeeCode: 165, 'Employee Code': 165, 'Work location': 210,
  WorkLocation: 210, Status: 184, 'Review reason': 320, 'Next step': 360, 'Gross incl. one-time earnings': 255,
  'Total deductions': 185, 'Pay run': 120, Selection: 135,
}

function SheetPreview({ sheet, rowAction, edit }: { sheet: XlsxSheet; rowAction?: RowAction; edit: (id: number) => void }) {
  const navigate = useNavigate()
  const rows = useMemo(() => sheet.rows.slice(1).map((cells, id) => ({ id, cells })), [sheet])
  const headers = sheet.rows[0].map(cell => String(cellValue(cell)))
  const codeColumn = headers.findIndex(name => name === 'Employee Code' || name === 'EmployeeCode')
  const idColumn = headers.indexOf('EmployeeId')
  const actionFor = (row: PreviewRow) => rowAction?.(row.id, String(cellValue(row.cells[codeColumn]) ?? ''),
    idColumn >= 0 ? Number(cellValue(row.cells[idColumn])) : undefined)
  const openRow = (row: PreviewRow) => {
    const action = actionFor(row)
    if (!action) return
    if ('href' in action) navigate(action.href)
    else if ('open' in action) action.open()
    else edit(action.employeeId)
  }
  const columns: Column<PreviewRow>[] = headers.map((label, index) => ({
    key: String(index), label, width: columnWidths[label] ?? 150, wrap: true,
    value: row => cellValue(row.cells[index]) ?? '',
  }))
  if (rowAction) {
    const priority = ['Employee', 'EmployeeName', 'Review reason', 'Next step', 'Employee Code', 'EmployeeCode']
    const rank = (label: string) => priority.includes(label) ? priority.indexOf(label) : priority.length
    columns.sort((a, b) => rank(a.label) - rank(b.label))
    const reason = headers.findIndex(label => label === 'Review reason' || label === 'Next step')
    const name = headers.findIndex(label => label === 'Employee' || label === 'EmployeeName')
    if (reason >= 0 && name >= 0) {
      columns[0].render = row => <>{cellValue(row.cells[name])}
        <small className="regular-preview-mobile-reason">{cellValue(row.cells[reason])}</small></>
    }
    columns.unshift({ key: 'edit', label: 'Action', width: 134, sortable: false, filterable: false, render: row => {
      const action = actionFor(row)
      return action ? <Button size="small" className="regular-preview-edit" icon={<EditOutlined />}
        aria-label={action.label + ' · ' + cellValue(row.cells[codeColumn])} onClick={() => openRow(row)}>{action.label}</Button> : '—'
    } })
  }
  return <DataTable rows={rows} columns={columns} getRowId={row => row.id}
    onRowClick={rowAction ? openRow : undefined} rowClassName={row => actionFor(row) ? 'regular-preview-actionable' : ''}
    hideExport rowLabel="employees" scrollY="clamp(130px, 49dvh, 580px)" emptyText="No matching employees on this sheet." />
}

export default function PayrollProgressPreview({ status, period, scope, locationPicker, workbook, onDownload, onClose, onOpenAttendance, onOpenEmployees, onUploadEmployees, attendanceEditor, rowAction }: {
  status: string; period: string; scope: string; locationPicker?: ReactNode; workbook: ProgressWorkbook | string
  onDownload: (book: ProgressWorkbook) => void; onClose: (refreshAttendance: boolean) => void
  onOpenAttendance?: () => void
  onOpenEmployees?: () => void
  onUploadEmployees?: () => void
  attendanceEditor?: ProgressAttendanceEditor
  rowAction?: RowAction
}) {
  const [sheetName, setSheetName] = useState('')
  const [editor, setEditor] = useState<'edit' | 'upload'>()
  const [editingId, setEditingId] = useState<number>()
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
    title={<div className="regular-preview-title"><strong>{editor ? 'Edit pending attendance' : status}</strong><span>{period}{(!locationPicker || editor) && ` · ${scope}`}</span>{!editor && locationPicker}
      {!editor && !!total && (onOpenAttendance || onOpenEmployees) && <Button type="primary" className="regular-preview-open"
        icon={onOpenAttendance ? <CalendarOutlined /> : <TeamOutlined />} onClick={onOpenAttendance ?? onOpenEmployees}>
        {onOpenAttendance ? 'Open Attendance' : 'Open Employee Master'} ({total})
      </Button>}
    </div>}
    footer={<div className="regular-preview-footer">
      {!editor && <span>{total > 0 && `Full workbook · ${total.toLocaleString('en-IN')} ${total === 1 ? 'employee' : 'employees'}${sheets.length > 1 ? ' · All sheets' : ''}`}</span>}
      <Button disabled={editorState.busy} onClick={close}>Close</Button>
      {!editor && <>
        <Button type={onOpenAttendance || onOpenEmployees ? 'default' : 'primary'} icon={<DownloadOutlined />} disabled={!total}
          onClick={() => { if (typeof workbook !== 'string') onDownload(workbook) }}>Download Excel</Button>
        {attendanceEditor && canUpload && <Button icon={<UploadOutlined />} onClick={() => setEditor('upload')}>Upload Excel</Button>}
        {onUploadEmployees && <Button icon={<UploadOutlined />} disabled={!total} onClick={onUploadEmployees}>Upload Excel</Button>}
        {attendanceEditor && canUpload && <Button type="primary" icon={<EditOutlined />} onClick={() => setEditor('edit')}>Edit attendance</Button>}
      </>}
    </div>}>
    {editor && attendanceEditor ? attendanceEditor(editor, setEditorState, editingId) : typeof workbook === 'string' ? <Alert type="warning" message={workbook} showIcon /> : <>
      {sheets.length > 1 && <Segmented aria-label="Workbook sheets" value={active.name} onChange={value => setSheetName(String(value))}
        options={sheets.map(sheet => ({ value: sheet.name, label: `${sheet.name} (${sheet.rows.length - 1})` }))} />}
      {active && <SheetPreview key={active.name} sheet={active} rowAction={rowAction} edit={id => { setEditingId(id); setEditor('edit') }} />}
    </>}
  </Modal>
}
