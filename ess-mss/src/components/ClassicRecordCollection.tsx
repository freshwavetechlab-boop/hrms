import type { ReactNode } from 'react'
import { AppstoreOutlined, TableOutlined } from '@ant-design/icons'
import type { ClassicRecordView } from '../hooks/useClassicRecordView'

type RecordEntry = { id: string | number; cells: ReactNode[] }

export function ClassicRecordViewSwitch({ view, changeView }: { view: ClassicRecordView; changeView: (next: ClassicRecordView) => void }) {
  return <div className="frevo-record-view" role="group" aria-label="Record view">
    <button type="button" aria-pressed={view === 'table'} onClick={() => changeView('table')}><TableOutlined aria-hidden="true" /> Table</button>
    <button type="button" aria-pressed={view === 'cards'} onClick={() => changeView('cards')}><AppstoreOutlined aria-hidden="true" /> Cards</button>
  </div>
}

export function RecordCollection({ columns, rows, view, empty, label, tableClass = 'travel-table', landmark = true }: {
  columns: string[]
  rows: RecordEntry[]
  view: ClassicRecordView
  empty: ReactNode
  label: string
  tableClass?: string
  landmark?: boolean
}) {
  const scroller = tableClass === 'task-table' ? 'task-table-scroll' : 'travel-table-scroll'
  const cardDetails = columns.slice(1, -2)
  return <div className={`${scroller}${landmark ? ' frevo-record-scroll' : ''}`}
    aria-label={landmark ? label : undefined} role={landmark ? 'region' : undefined} tabIndex={landmark && rows.length ? 0 : undefined}>
    {view === 'cards' ? rows.length ? <ul className="frevo-record-cards" aria-label={label}>
      {rows.map(row => <li key={row.id} className="frevo-record-card">
        <header className="frevo-record-card-head">
          <div className="frevo-record-identity">{row.cells[0]}</div>
          {row.cells.at(-2)}
        </header>
        {cardDetails.length > 0 && <dl className="frevo-record-facts">
          {cardDetails.map((column, index) => <div key={column}><dt>{column}</dt><dd>{row.cells[index + 1]}</dd></div>)}
        </dl>}
        <div className="frevo-record-actions">{row.cells.at(-1)}</div>
      </li>)}
    </ul> : <div className="empty-work">{empty}</div>
      : <table className={tableClass}>
        <thead><tr>{columns.map(column => <th key={column} scope="col">{column}</th>)}</tr></thead>
        <tbody>{rows.map(row => <tr key={row.id}>{row.cells.map((cell, index) => <td key={columns[index]} data-label={columns[index]}>{cell}</td>)}</tr>)}
          {!rows.length && <tr><td className={landmark ? 'frevo-record-empty' : undefined} colSpan={columns.length}>{empty}</td></tr>}
        </tbody>
      </table>}
  </div>
}
