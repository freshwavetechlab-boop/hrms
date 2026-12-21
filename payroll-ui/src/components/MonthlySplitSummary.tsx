import { Button, Popover } from 'antd'
import { BranchesOutlined } from '@ant-design/icons'
import type { MonthlySplitLine } from '../services/payrollCalculationService'
import './MonthlySplitSummary.css'

export type { MonthlySplitLine } from '../services/payrollCalculationService'

const amount = new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR', minimumFractionDigits: 0, maximumFractionDigits: 2 })
const units = new Intl.NumberFormat('en-IN', { maximumFractionDigits: 4 })

export function MonthlySplitSummary({ lines, compact = false }: { lines?: MonthlySplitLine[] | null; compact?: boolean }) {
  if (!lines?.length) return null
  const breakdown = <div className="monthly-split-summary">
    <strong><BranchesOutlined /> Split Location</strong>
    <div className="monthly-split-scroll" tabIndex={0} role="region" aria-label="Location amounts">
      <table aria-label="Monthly attendance split by work location">
        <thead><tr><th scope="col">Work location</th><th scope="col">Payable days</th><th scope="col">Rate</th><th scope="col">Hardship</th><th scope="col">PT</th><th scope="col">Employee LWF</th><th scope="col">Employer LWF</th></tr></thead>
        <tbody>{lines.map(line => <tr key={line.workLocationId}>
          <th scope="row">{line.name || `Location #${line.workLocationId}`}{line.state && <small>{line.state}</small>}</th>
          <td>{units.format(line.payableDays)}</td>
          <td>{line.hardshipRate == null ? '—' : `${units.format(line.hardshipRate)}%`}</td>
          <td>{amount.format(line.hardshipAmount)}</td>
          <td>{amount.format(line.pt)}</td>
          <td>{amount.format(line.employeeLwf)}</td>
          <td>{amount.format(line.employerLwf)}</td>
        </tr>)}</tbody>
      </table>
    </div>
  </div>
  return compact ? <Popover trigger="click" content={<div className="monthly-split-popover">{breakdown}</div>}>
    <Button type="link" size="small" icon={<BranchesOutlined />}>{lines.length} locations</Button>
  </Popover> : breakdown
}
