export type InvoiceBank = { bankName: string; accountNumber: string; ifsc: string; bankAddress: string }

export type BillingInvoiceTemplate = {
  clientId: number; billToName: string; billToAddress: string; placeOfSupply: string; gstin: string
  loaNumber: string; workOrderDate: string | null; serviceDescription: string; sac: string
  taxMode: 'IGST' | 'CGST_SGST' | ''; wageComponentCode: string
  revision?: number; wageRateLabel?: string; restrictChargeLines?: boolean
  chargeLabels?: { componentCode: string; label: string; showWhenZero: boolean }[]
  regionName?: string | null; regionLocationIds?: number[] | null; regionEmail?: string | null
  layout?: InvoiceCustomLayout | null
  bankOverride?: InvoiceBank | null
}
export type BillingReportScopes = { regionMode: boolean; locations: { id: number; name: string; active: boolean; state?: string }[]
  regions: { id: number; name: string; locationIds: number[] }[] }

export type InvoiceCustomLayout = {
  name: string; showEmployeeBreakdown: boolean; wageLabel: string; wageSources: string[]
  lines: { label: string; sources: string[]; showWhenZero: boolean }[]
  baseTotalLabel: string; taxableTotalLabel: string; invoiceTotalLabel: string
  showAmountInWords: boolean; showPaymentDetails: boolean; footerNote: string
}

type InvoiceAmount<Amount> = { label: string; amount: Amount; componentCode?: string }
type InvoicePaper<Amount extends number | string> = {
  clientId: number; clientCode: string; month: string; invoiceNumber: string; invoiceDate: string | null
  issuer: {
    name: string; address: string; pan: string; gstin: string; state: string; stateCode: string
    bankName: string; accountNumber: string; ifsc: string; bankAddress: string; email1: string; email2: string
  }
  template: BillingInvoiceTemplate
  groups: { designation: string; rate: Amount | null; manpower: Amount; attendance: Amount; amount: Amount }[]
  manpower: Amount; attendance: Amount; wageTotal: Amount
  charges: InvoiceAmount<Amount>[]; subtotal: Amount
  taxes: { label: string; amount: Amount }[]; grandTotal: Amount
  sealDataUrl: string | null
  regionId?: number | null
  layoutAmounts?: { wages: Amount; charges: InvoiceAmount<Amount>[]; baseTotal: Amount
    serviceCharges: InvoiceAmount<Amount>[]; amountInWords?: string | null }
}
export type BillingInvoiceDocument = InvoicePaper<number>
export type BillingInvoicePaperData = InvoicePaper<number | string>

export type InvoiceCell = {
  value: string | number; span: number; bold?: boolean; money?: boolean; centered?: boolean
  edit?: { field: 'rate' } | { field: 'charge'; code: string }
}
export type InvoiceRow = { cells: InvoiceCell[]; kind?: 'title' | 'heading' | 'total' | 'seal' }
export const invoiceColumnWidths = [26, 17, 15, 20, 22]
const text = (value: string | null, span = 1, bold = false): InvoiceCell => ({ value: value || '', span, bold })
const numeric = (value: number | string, money = false): InvoiceCell => ({ value, money, span: 1 })
const dateLabel = (date: string | null) => date && /^\d{4}-\d{2}-\d{2}/.test(date)
  ? date.slice(0, 10).split('-').reverse().join('.') : date || ''
const monthLabel = (month: string) => /^\d{4}-(0[1-9]|1[0-2])$/.test(month)
  ? new Intl.DateTimeFormat('en-GB', { month: 'short', year: '2-digit', timeZone: 'UTC' }).format(new Date(month + '-01T00:00:00Z')).replace(' ', '-') : month
const pair = (a: string, b: string | null, c: string, d: string | null): InvoiceRow => ({
  cells: [text(a, 1, true), text(b, 2), text(c, 1, true), text(d)],
})
const heading = (value: string): InvoiceRow => ({ kind: 'heading', cells: [text(value, 5, true)] })
const amountRow = (label: string, amount: number | string, total = false, componentCode?: string): InvoiceRow => ({
  kind: total ? 'total' : undefined, cells: [
    { ...text(label, 4, true), edit: componentCode ? { field: 'charge', code: componentCode } : undefined },
    numeric(amount, true),
  ],
})
const moneyFormat = new Intl.NumberFormat('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
const unitsFormat = new Intl.NumberFormat('en-IN', { maximumFractionDigits: 4 })
export const invoiceCellText = (cell: InvoiceCell) => typeof cell.value === 'number'
  ? (cell.money ? moneyFormat : unitsFormat).format(cell.value) : cell.value

export function billingInvoiceSections(invoice: BillingInvoicePaperData) {
  const { issuer, template } = invoice
  const custom = template.layout
  const amounts = custom ? invoice.layoutAmounts : undefined
  const showBreakdown = custom?.showEmployeeBreakdown !== false
  const identity: InvoiceRow[] = [
    { kind: 'title', cells: [{ ...text(issuer.name, 5, true), centered: true }] },
    { cells: [{ ...text(`Registered office: ${issuer.address}`, 5), centered: true }] },
    pair('GSTIN', issuer.gstin, 'PAN', issuer.pan),
    pair('State', issuer.state, 'State code', issuer.stateCode),
    pair('Bill to', template.billToName, 'Month', monthLabel(invoice.month)),
    pair('Billing address', template.billToAddress, 'Invoice no.', invoice.invoiceNumber),
    pair('Place of supply / services', template.placeOfSupply, 'Invoice date', dateLabel(invoice.invoiceDate)),
    pair('Client GSTIN', template.gstin, 'LOA no.', template.loaNumber),
    pair('Service description', template.serviceDescription, 'Work order date', dateLabel(template.workOrderDate)),
    { cells: [text('SAC code', 1, true), text(template.sac, 4)] },
  ]
  if (custom) identity.unshift({ kind: 'heading', cells: [{ ...text('Tax invoice', 5, true), centered: true }] })
  const columnHeader: InvoiceRow | undefined = showBreakdown ? { kind: 'heading', cells: [
    text('Designation', 1, true), { ...text(template.wageRateLabel?.trim() || 'Rate', 1, true), edit: { field: 'rate' } },
    text('Manpower', 1, true), text('Attendance', 1, true), text('Amount', 1, true),
  ] } : undefined
  const items: InvoiceRow[] = showBreakdown ? invoice.groups.map(group => ({
    cells: [text(group.designation), group.rate == null ? text('') : numeric(group.rate, true), numeric(group.manpower), numeric(group.attendance), numeric(group.amount, true)],
  })) : []
  const chargeRows = (rows: InvoiceAmount<number | string>[]) => rows.map(charge =>
    amountRow(charge.label, charge.amount, false, charge.componentCode))
  const wageLabel = custom?.wageLabel || (showBreakdown ? 'Total' : 'Total wages')
  const totals: InvoiceRow[] = [
    showBreakdown
      ? { kind: 'total', cells: [text(wageLabel, 2, true), numeric(invoice.manpower), numeric(invoice.attendance), numeric(invoice.wageTotal, true)] }
      : amountRow(wageLabel, amounts?.wages ?? invoice.wageTotal, true),
    ...chargeRows(amounts?.charges ?? invoice.charges),
    ...(amounts?.serviceCharges.length ? [amountRow(custom?.baseTotalLabel || 'Total before service charge', amounts.baseTotal, true),
      ...chargeRows(amounts.serviceCharges)] : []),
    amountRow(custom?.taxableTotalLabel || (custom ? 'Taxable value' : 'Subtotal'), invoice.subtotal, true),
    ...invoice.taxes.map(tax => amountRow(tax.label, tax.amount)),
    amountRow(custom?.invoiceTotalLabel || (custom ? 'Invoice amount' : 'Gross total'), invoice.grandTotal, true),
  ]
  if (custom?.showAmountInWords && amounts?.amountInWords)
    totals.push({ cells: [text('Amount in words', 1, true), text(amounts.amountInWords, 4)] })
  const payment: InvoiceRow[] = []
  if (custom?.showPaymentDetails !== false) payment.push(
    heading('Payment instructions'),
    pair('NEFT / Transfer', issuer.bankName, 'IFSC code', issuer.ifsc),
    pair('Bank address', issuer.bankAddress, 'Account no.', issuer.accountNumber))
  if (custom?.showPaymentDetails !== false && (issuer.email1 || issuer.email2))
    payment.push({ cells: [text('Billing email', 1, true), text([issuer.email1, issuer.email2].filter(Boolean).join('\n'), 4)] })
  if (custom?.footerNote) payment.push({ cells: [text(custom.footerNote, 5)] })
  payment.push({ cells: [text('For and on behalf of', 2), text(issuer.name, 3, true)] },
    { kind: 'seal', cells: [text('Authorized signatory', 2, true), text('', 3)] })
  return { identity, columnHeader, items, totals, payment }
}
