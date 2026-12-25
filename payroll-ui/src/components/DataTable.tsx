import { Children, isValidElement, useCallback, useEffect, useMemo, useState, type CSSProperties, type Key, type ReactNode } from 'react'
import ExportFormatButton, { tableExportFormats, type ExportFormat } from './ExportFormatButton'
import { Alert, Button, Checkbox, Empty, Input, Pagination, Table } from 'antd'
import type { ColumnsType, FilterValue, TablePaginationConfig, TableRowSelection } from 'antd/es/table/interface'
import { jsPDF } from 'jspdf'
import autoTable from 'jspdf-autotable'
import { downloadXlsx } from '../utils/xlsx'
import PageFooterPortal from './layout/PageFooterPortal'
import ClientTableIdentity from './ClientTableIdentity'

export type Column<T> = {
  key: keyof T | string
  label: string
  render?: (row: T) => ReactNode
  value?: (row: T) => string | number | boolean | null | undefined
  exportValue?: (row: T) => string | number | boolean | null | undefined
  sortable?: boolean
  filterable?: boolean
  width?: string | number
  wrap?: boolean
  cardHidden?: boolean
  clientIdentity?: boolean | ((row: T) => number | string | null | undefined)
}

export type RemoteTableState = {
  page: number
  pageSize: number
  filters: Record<string, string[]>
  sort?: { key: string; direction: 'asc' | 'desc' }
}

type RemoteTable = RemoteTableState & {
  total: number
  filterOptions?: Record<string, readonly string[]>
  onChange: (state: RemoteTableState) => void
}

type DataTableProps<T> = {
  rows: T[]
  columns: Column<T>[]
  onEdit?: (row: T) => void
  actions?: (row: T) => ReactNode
  getRowId?: (row: T, index: number) => string | number
  rowClassName?: (row: T) => string
  onRowClick?: (row: T) => void
  emptyText?: string
  title?: string
  rowLabel?: string
  exportFileName?: string
  exportToolbar?: ReactNode
  primaryAction?: ReactNode
  onExcelExport?: (visibleRows: T[]) => void
  getExportRows?: () => Promise<T[]>
  renderSummary?: (visibleRows: T[]) => ReactNode
  excelOnly?: boolean
  onVisibleRowsChange?: (visibleRows: T[]) => void
  exportDisabled?: boolean
  hideExport?: boolean
  hideInactiveClear?: boolean
  hideSearch?: boolean
  actionsWidth?: number
  pageSizeOptions?: number[]
  rowSelection?: TableRowSelection<T>
  view?: 'Cards' | 'Table'
  cardHeader?: (row: T) => ReactNode
  search?: { value: string; onChange: (value: string) => void }
  loading?: boolean
  scrollY?: number | string
  fillHeight?: boolean
  remote?: RemoteTable
}

const text = (value: unknown) => value === null || value === undefined ? '' : String(value)
const renderedText = (node: ReactNode): string => Children.toArray(node).map(child =>
  isValidElement<{ children?: ReactNode }>(child) ? renderedText(child.props.children) : typeof child === 'string' || typeof child === 'number' ? String(child) : '').join(' ')
const valueOf = <T extends object>(row: T, column: Column<T>) => column.value ? column.value(row) : (row as Record<string, unknown>)[String(column.key)]
const exportValueOf = <T extends object>(row: T, column: Column<T>) => {
  if (column.exportValue) return column.exportValue(row)
  const value = valueOf(row, column)
  return (value == null || typeof value === 'object') && column.render ? renderedText(column.render(row)) : value
}

export function downloadTableExcel<T extends object>(fileName: string, columns: Column<T>[], rows: T[]) {
  downloadXlsx(fileName + '.xlsx', [{ name: 'Records', rows: [
    columns.map(column => column.label),
    ...rows.map(row => columns.map(column => text(exportValueOf(row, column)))),
  ] }])
}

const htmlCell = (value: unknown) => text(value).replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char]!))
const csvCell = (value: unknown) => {
  const cell = text(value)
  return /[",\r\n]/.test(cell) ? `"${cell.replace(/"/g, '""')}"` : cell
}
const textCell = (value: unknown) => text(value).replace(/[\t\r\n]+/g, ' ')

const columnWidthInPixels = (width: string | number | undefined, fallback = 150) => {
  if (typeof width === 'number') return Number.isFinite(width) && width > 0 ? width : fallback
  if (!width) return fallback
  const normalized = width.trim().toLowerCase()
  const parsed = Number.parseFloat(normalized)
  if (!Number.isFinite(parsed) || parsed <= 0) return fallback
  if (normalized.endsWith('rem') || normalized.endsWith('em')) return parsed * 16
  if (normalized.endsWith('px') || /^\d+(?:\.\d+)?$/.test(normalized)) return parsed
  return fallback
}

const defaultColumnWidth = <T extends object>(column: Column<T>) => {
  const words = `${String(column.key).replace(/([a-z])([A-Z])/g, '$1 $2')} ${column.label}`.toLowerCase()
  if (/\b(address|description|details?|email|message|notes?|path|purpose|reason|remarks?|summary|url)\b/.test(words)) return 240
  if (/\b(active|amount|code|commission|count|date|duration|enabled|fy|gender|gst|id|lock|month|number|order|percent|percentage|priority|proof|rate|status|time|type|year)\b/.test(words)) return 128
  if (/\b(action|candidate|client|consultant|department|designation|employee|location|name|position|role|schedule|template|vendor|work order)\b/.test(words)) return 190
  return 150
}

const resolvedColumnWidth = <T extends object>(column: Column<T>) => columnWidthInPixels(column.width, defaultColumnWidth(column))

export default function DataTable<T extends object>(props: DataTableProps<T>) {
  const { rows, columns, onEdit, actions, rowClassName, emptyText = 'No records', title, exportFileName = 'table-export', renderSummary } = props
  const remote = props.view === 'Cards' ? undefined : props.remote
  const [localQuery, setLocalQuery] = useState('')
  const query = props.search?.value ?? localQuery
  const setQuery = props.search?.onChange ?? setLocalQuery
  const [tableKey, setTableKey] = useState(0)
  const [dirtyTable, setDirtyTable] = useState(false)
  const [visibleTableState, setVisibleTableState] = useState<{ source: T[]; rows: T[] } | null>(null)
  const [columnFilters, setColumnFilters] = useState<Record<string, FilterValue | null>>({})
  const [cardPage, setCardPage] = useState(1)
  const pageSizeOptions = props.pageSizeOptions ?? [25, 50, 100]
  const [tablePageSize, setTablePageSize] = useState(pageSizeOptions[0])
  const [tablePage, setTablePage] = useState(1)
  const [exporting, setExporting] = useState(false)
  const [exportError, setExportError] = useState('')
  const actionsWidth = props.actionsWidth ?? 170
  const selectionWidth = props.rowSelection ? columnWidthInPixels(props.rowSelection.columnWidth, 32) : 0
  const tableScrollX = Math.ceil(Math.max(640, columns.reduce((total, column) => total + resolvedColumnWidth(column), selectionWidth) + (actions || onEdit ? actionsWidth : 0)))
  const searchable = useCallback((row: T) => columns.map(column => text(valueOf(row, column))).join(' ').toLowerCase(), [columns])

  const data = useMemo(() => remote ? rows : rows.filter(row => !query || searchable(row).includes(query.toLowerCase())), [rows, query, searchable, remote])
  const antColumns = useMemo<ColumnsType<T>>(() => {
    const mapped = columns.map(column => {
      const key = String(column.key)
      const clientIdentity = column.clientIdentity ?? (key === 'clientName' || /^client(?: name)?$/i.test(column.label.trim()))
      const filterValues = remote ? remote.filterOptions?.[key] : rows.map(row => text(valueOf(row, column))).filter(Boolean)
      const activeFilters = remote ? remote.filters[key] : columnFilters[key]
      const filters = column.filterable === false || !filterValues ? undefined : Array.from(new Set(remote ? [...filterValues, ...(activeFilters ?? []).map(String)] : filterValues)).sort((a, b) => a.localeCompare(b)).map(value => ({ text: value, value }))
      return {
        key,
        title: column.label,
        width: resolvedColumnWidth(column),
        ellipsis: !column.wrap && !clientIdentity,
        sorter: column.sortable === false ? undefined : remote ? true : (a: T, b: T) => text(valueOf(a, column)).localeCompare(text(valueOf(b, column)), undefined, { numeric: true, sensitivity: 'base' }),
        ...(remote && { sortOrder: remote.sort?.key === key ? (remote.sort.direction === 'asc' ? 'ascend' as const : 'descend' as const) : null }),
        filters,
        filteredValue: filters ? activeFilters ?? null : undefined,
        filterSearch: true,
        onFilter: column.filterable === false || remote ? undefined : (value: boolean | Key, row: T) => text(valueOf(row, column)) === String(value),
        render: (_: unknown, row: T) => {
          const value = text(valueOf(row, column))
          if (clientIdentity) {
            const reference = typeof clientIdentity === 'function' ? clientIdentity(row) : ('clientId' in row ? row.clientId : undefined)
            const clientId = typeof reference === 'number' || typeof reference === 'string' ? reference : undefined
            return <ClientTableIdentity name={value} clientId={clientId}>{column.render?.(row)}</ClientTableIdentity>
          }
          const content = column.render ? column.render(row) : value
          return column.wrap
            ? <span title={value || undefined} style={{ display: 'block', whiteSpace: 'normal', overflowWrap: 'anywhere', lineHeight: 1.35 }}>{content}</span>
            : content
        }
      }
    })
    return actions || onEdit ? [...mapped, { key: '__actions', title: 'Actions', fixed: 'right' as const, width: actionsWidth, render: (_: unknown, row: T) => <div className="ant-table-row-actions">{actions ? actions(row) : <Button size="small" onClick={() => onEdit?.(row)}>Edit</Button>}</div> }] : mapped
  }, [columns, rows, actions, onEdit, actionsWidth, columnFilters, remote])

  const visibleRows = useMemo(() => {
    if (props.view === 'Cards' || remote) return data
    if (visibleTableState?.source === data) return visibleTableState.rows
    if (!Object.values(columnFilters).some(values => values?.length)) return data
    // Counts, exports and opted-in bulk actions share the native table facets,
    // including after refreshed data and when returning from Cards.
    return data.filter(row => antColumns.every(column => {
      const selectedValues = columnFilters[String(column.key)]
      return !selectedValues?.length || !('onFilter' in column) || !column.onFilter || selectedValues.some(value => column.onFilter!(typeof value === 'bigint' ? String(value) : value, row))
    }))
  }, [props.view, visibleTableState, data, antColumns, columnFilters, remote])
  useEffect(() => { props.onVisibleRowsChange?.(visibleRows) }, [props.onVisibleRowsChange, visibleRows])

  const rowHeight = 48
  const pageSize = remote?.pageSize ?? tablePageSize
  const total = remote?.total ?? visibleRows.length
  const tableBodyHeight = props.scrollY ?? Math.max(rowHeight * Math.max(1, pageSize), 360)
  const tableStyle = { '--data-table-body-min-height': typeof tableBodyHeight === 'number' ? `${tableBodyHeight}px` : String(tableBodyHeight) } as CSSProperties
  const tableVerticalScroll = props.fillHeight || props.scrollY !== undefined ? tableBodyHeight : undefined
  const pagination: TablePaginationConfig = { current: remote?.page ?? Math.min(tablePage, Math.max(1, Math.ceil(total / pageSize))), pageSize, total: remote?.total, pageSizeOptions: pageSizeOptions.map(String), showSizeChanger: true, showTotal: (total, range) => `${range[0]}-${range[1]} of ${total}` }
  const changePage = (next: number, size: number) => {
    if (remote) {
      remote.onChange({ page: size === pageSize ? next : 1, pageSize: size, filters: remote.filters, sort: remote.sort })
      return
    }
    setTablePage(next); setTablePageSize(size); setDirtyTable(true)
  }
  const clear = () => {
    setQuery('')
    if (remote) { remote.onChange({ page: 1, pageSize, filters: {} }); return }
    setTablePage(1); setDirtyTable(false); setVisibleTableState(null); setColumnFilters({}); setTableKey(value => value + 1)
  }
  const downloadExport = async (format: ExportFormat) => {
    let exportRows = visibleRows
    if (props.getExportRows) {
      if (exporting) return
      setExporting(true); setExportError('')
      try { exportRows = await props.getExportRows() }
      catch (error) { setExportError(error instanceof Error ? error.message : 'Unable to export records.'); return }
      finally { setExporting(false) }
    }
    if (format === 'excel' && props.onExcelExport) {
      props.onExcelExport(exportRows)
      return
    }
    if (format === 'excel') {
      downloadTableExcel(exportFileName, columns, exportRows)
      return
    }
    let content: string
    let mimeType: string
    let extension: string
    if (format === 'pdf') {
      const pdf = new jsPDF({ format: 'a4', orientation: columns.length > 6 ? 'landscape' : 'portrait', unit: 'mm' })
      autoTable(pdf, {
        head: [columns.map(column => column.label)],
        body: exportRows.map(row => columns.map(column => text(exportValueOf(row, column)))),
        margin: 10,
        styles: { cellPadding: 2.5, fontSize: 8, overflow: 'linebreak' },
        headStyles: { fillColor: [220, 38, 38], textColor: 255, fontStyle: 'bold' },
        alternateRowStyles: { fillColor: [254, 242, 242] }
      })
      pdf.save(`${exportFileName}.pdf`)
      return
    }
    if (format === 'csv') {
      content = `\uFEFF${columns.map(column => csvCell(column.label)).join(',')}\r\n${exportRows.map(row => columns.map(column => csvCell(exportValueOf(row, column))).join(',')).join('\r\n')}`
      mimeType = 'text/csv;charset=utf-8'
      extension = 'csv'
    } else if (format === 'txt') {
      content = `${columns.map(column => textCell(column.label)).join('\t')}\r\n${exportRows.map(row => columns.map(column => textCell(exportValueOf(row, column))).join('\t')).join('\r\n')}`
      mimeType = 'text/plain;charset=utf-8'
      extension = 'txt'
    } else {
      const header = columns.map(column => `<th>${htmlCell(column.label)}</th>`).join('')
      const body = exportRows.map(row => `<tr>${columns.map(column => `<td>${htmlCell(exportValueOf(row, column))}</td>`).join('')}</tr>`).join('')
      content = `<!doctype html><html><head><meta charset="utf-8"><style>table{border-collapse:collapse;font-family:Arial,sans-serif;font-size:11px}th,td{border:1px solid #cbd5e1;padding:6px;text-align:left}th{background:#eff6ff;color:#1d4ed8}</style></head><body><table><thead><tr>${header}</tr></thead><tbody>${body}</tbody></table></body></html>`
      mimeType = 'application/msword'
      extension = 'doc'
    }
    const anchor = document.createElement('a')
    anchor.href = URL.createObjectURL(new Blob([content], { type: mimeType }))
    anchor.download = `${exportFileName}.${extension}`
    document.body.appendChild(anchor)
    anchor.click()
    anchor.remove()
    window.setTimeout(() => URL.revokeObjectURL(anchor.href), 60_000)
  }

  return <div className={`ant-smart-table${props.fillHeight ? ' table-fill-height' : ''}`} style={tableStyle}>
    {exportError && <Alert type="error" message={exportError} showIcon closable onClose={() => setExportError('')} />}
    <div className="ant-table-toolbar">
      <div className="ant-table-summary">{title && <strong>{title}</strong>}<span>{visibleRows.length} of {remote?.total ?? rows.length} {props.rowLabel || 'rows'}</span></div>
      <div className="ant-table-actions">
        {!props.hideSearch && (!remote || props.search) && <Input allowClear className="table-filter" placeholder="Search table..." value={query} onChange={event => { setQuery(event.target.value); setTablePage(1); setCardPage(1) }} />}
        {(props.hideInactiveClear === false || query || dirtyTable || remote?.sort || remote && Object.values(remote.filters).some(values => values.length > 0)) && <Button onClick={clear}>Reset</Button>}
        {!props.hideExport && <ExportFormatButton formats={props.excelOnly ? ['excel'] : tableExportFormats} excelToolbar={props.exportToolbar} onExport={downloadExport} disabled={!visibleRows.length || exporting || props.exportDisabled} />}
        {props.primaryAction}
      </div>
    </div>
    {props.view === 'Cards' ? <>
      <div className="shared-record-cards" aria-busy={props.loading}>
        {data.slice((Math.min(cardPage, Math.max(1, Math.ceil(data.length / 10))) - 1) * 10, Math.min(cardPage, Math.max(1, Math.ceil(data.length / 10))) * 10).map((row, index) => <article className={rowClassName?.(row)} key={String(props.getRowId ? props.getRowId(row, rows.indexOf(row)) : (row as Record<string, unknown>).id ?? index)}>
          {props.rowSelection && <Checkbox aria-label={`Select record ${String(props.getRowId ? props.getRowId(row, rows.indexOf(row)) : (row as Record<string, unknown>).id ?? index)}`} {...props.rowSelection.getCheckboxProps?.(row)} checked={props.rowSelection.selectedRowKeys?.map(String).includes(String(props.getRowId ? props.getRowId(row, rows.indexOf(row)) : (row as Record<string, unknown>).id ?? index))} onChange={event => {
            const key = String(props.getRowId ? props.getRowId(row, rows.indexOf(row)) : (row as Record<string, unknown>).id ?? index)
            const keys = (props.rowSelection?.selectedRowKeys || []).map(String).filter(id => id !== key)
            if (event.target.checked) keys.push(key)
            props.rowSelection?.onChange?.(keys, rows.filter(item => keys.includes(String(props.getRowId ? props.getRowId(item, rows.indexOf(item)) : (item as Record<string, unknown>).id))), { type: 'single' })
          }}>Select</Checkbox>}
          {props.cardHeader?.(row)}
          <dl>{columns.filter(column => !column.cardHidden).map(column => <div key={String(column.key)}><dt>{column.label}</dt><dd>{column.render ? column.render(row) : text(valueOf(row, column)) || '—'}</dd></div>)}</dl>
          {(actions || onEdit) && <footer>{actions ? actions(row) : <Button onClick={() => onEdit?.(row)}>Edit</Button>}</footer>}
        </article>)}
        {!data.length && <Empty description={emptyText} />}
      </div>
      {data.length > 10 && (props.fillHeight ? <PageFooterPortal><div className="workspace-table-footer"><Pagination current={Math.min(cardPage, Math.ceil(data.length / 10))} pageSize={10} total={data.length} showSizeChanger={false} onChange={setCardPage} /></div></PageFooterPortal> : <Pagination current={Math.min(cardPage, Math.ceil(data.length / 10))} pageSize={10} total={data.length} showSizeChanger={false} onChange={setCardPage} />)}
    </> : <Table<T>
      key={tableKey}
      size="middle"
      loading={props.loading}
      className="zoho-ant-table"
      columns={antColumns}
      dataSource={data}
      summary={renderSummary && visibleRows.length ? () => renderSummary(visibleRows) : undefined}
      rowKey={row => {
        const rowIndex = rows.indexOf(row)
        return String(props.getRowId ? props.getRowId(row, rowIndex) : (row as Record<string, unknown>).id ?? rowIndex)
      }}
      rowClassName={row => rowClassName?.(row) ?? ''}
      onRow={props.onRowClick ? row => ({ onClick: event => {
        if ((event.target as Element).closest('a, button, input, select, textarea, [role="button"]') || window.getSelection()?.toString()) return
        props.onRowClick?.(row)
      } }) : undefined}
      locale={{ emptyText }}
      pagination={props.fillHeight ? { ...pagination, position: [] } : pagination}
      rowSelection={props.rowSelection ? { preserveSelectedRowKeys: true, ...props.rowSelection, selectedRowKeys: props.rowSelection.selectedRowKeys?.map(String) } : undefined}
      tableLayout="fixed"
      scroll={tableVerticalScroll === undefined ? { x: tableScrollX } : { x: tableScrollX, y: tableVerticalScroll }}
      onChange={(paginationState, filters, sorter, extra) => {
        if (remote) {
          if (extra.action === 'paginate') { changePage(paginationState.current ?? 1, paginationState.pageSize ?? pageSize); return }
          const selection = Array.isArray(sorter) ? sorter[0] : sorter
          const sort = selection?.order && selection.columnKey != null
            ? { key: String(selection.columnKey), direction: selection.order === 'ascend' ? 'asc' as const : 'desc' as const } : undefined
          remote.onChange({ page: 1, pageSize,
            filters: extra.action === 'filter' ? Object.fromEntries(Object.entries(filters).filter(([, values]) => values?.length).map(([key, values]) => [key, values!.map(String)])) : remote.filters,
            sort: extra.action === 'sort' ? sort : remote.sort })
          return
        }
        if (paginationState.current) setTablePage(paginationState.current)
        if (paginationState.pageSize && paginationState.pageSize !== tablePageSize) setTablePageSize(paginationState.pageSize)
        setDirtyTable(true)
        setVisibleTableState({ source: data, rows: extra.currentDataSource as T[] })
        setColumnFilters(filters)
        props.onVisibleRowsChange?.(extra.currentDataSource as T[])
      }}
    />}
    {props.fillHeight && props.view !== 'Cards' && <PageFooterPortal><div className="workspace-table-footer"><Pagination {...pagination} total={total} onChange={changePage} /></div></PageFooterPortal>}
  </div>
}
