import { Input } from 'antd'
import { billingInvoiceSections, invoiceCellText, invoiceColumnWidths, type BillingInvoicePaperData, type InvoiceCell, type InvoiceRow } from '../utils/billingInvoiceLayout'
import './BillingInvoicePreview.css'

export type InvoiceLabelEditors = {
  onWageLabelChange?: (label: string) => void
  onChargeLabelChange?: (componentCode: string, label: string) => void
}

export default function BillingInvoicePreview({ invoice, sealPending = false, onWageLabelChange, onChargeLabelChange }:
  { invoice: BillingInvoicePaperData; sealPending?: boolean } & InvoiceLabelEditors) {
  const { identity, columnHeader, items, totals, payment } = billingInvoiceSections(invoice)
  function cellContent(cell: InvoiceCell) {
    const field = cell.edit
    if (field?.field === 'rate' && onWageLabelChange)
      return <Input.TextArea autoSize maxLength={100} className="invoice-label-editor" aria-label="Printed rate heading"
        placeholder="Rate" value={invoice.template.wageRateLabel ?? 'Rate'} onChange={event => onWageLabelChange(event.target.value)} />
    if (field?.field === 'charge' && onChargeLabelChange)
      return <Input.TextArea autoSize maxLength={140} className="invoice-label-editor" aria-label={`Printed label for ${field.code}`}
        placeholder={field.code} value={String(cell.value)} onChange={event => onChargeLabelChange(field.code, event.target.value)} />
    return invoiceCellText(cell)
  }
  function renderRow(row: InvoiceRow, index: number) {
    return <tr key={index} className={row.kind ? `invoice-row-${row.kind}` : undefined}>{row.cells.map((cell, position) => {
      const Tag = row === columnHeader ? 'th' : 'td'
      return <Tag key={position} colSpan={cell.span} scope={Tag === 'th' ? 'col' : undefined}
        style={{ textAlign: cell.centered ? 'center' : typeof cell.value === 'number' ? 'right' : 'left', fontWeight: cell.bold || row.kind === 'total' ? 700 : undefined }}>
        {row.kind === 'seal' && position === 1
          ? invoice.sealDataUrl ? <img src={invoice.sealDataUrl} alt="Authorized signature and seal" /> : sealPending ? 'Signature and seal selected for export' : ''
          : cellContent(cell)}
      </Tag>
    })}</tr>
  }
  return <div className="billing-invoice-paper"><table aria-label="Client invoice preview">
    <colgroup>{invoiceColumnWidths.map((width, index) => <col key={index} style={{ width: `${width}%` }} />)}</colgroup>
    <tbody>{identity.map(renderRow)}</tbody>
    {columnHeader && <tbody>{[columnHeader, ...items].map(renderRow)}</tbody>}
    <tbody>{totals.map(renderRow)}</tbody>
    <tbody>{payment.map(renderRow)}</tbody>
  </table></div>
}
