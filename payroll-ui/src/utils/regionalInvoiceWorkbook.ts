import { postJson } from '../services/apiClient'
import { billingInvoiceSheet } from './billingInvoiceExport'
import type { BillingInvoiceDocument, BillingReportScopes } from './billingInvoiceLayout'
import { regionalBillingTotals, type BillingReportRow } from './clientBillingFinalWorkbook'
import type { XlsxSheet } from './xlsx'

type Region = BillingReportScopes['regions'][number]
type Preview = { issued: boolean; invoice: BillingInvoiceDocument | null }

function sheetTitle(region: string, suffix: string, taken: Set<string>) {
  const base = region.replace(/[\\/?*:[\]]/g, '-').trim().replace(/^'+|'+$/g, '').trim() || 'Region'
  for (let index = 1; ; index++) {
    const tail = (index === 1 ? '' : ' ' + index) + suffix
    const title = base.slice(0, 31 - tail.length).replace(/[\uD800-\uDBFF'\s]+$/, '') + tail
    if (!taken.has(title.toLowerCase())) {
      taken.add(title.toLowerCase())
      return title
    }
  }
}

export async function regionalInvoiceWorkbook(
  clientId: number, month: string, regions: Region[], rows: BillingReportRow[], report: XlsxSheet,
  signal: AbortSignal, progress: (completed: number) => void,
) {
  const totals = regionalBillingTotals(rows).filter(row => !row.grandTotal)
  const byName = new Map(totals.map(item => [item.region, item]))
  const unknown = totals.find(item => !regions.some(region => region.name === item.region))
  if (unknown || !regions.length) throw new Error('Check billing region assignments and refresh the report before exporting invoices.')
  const pending = totals.find(item => item.pending)
  if (pending) throw new Error(`${pending.region} has pending billing rows. Resolve them before exporting invoices.`)

  const taken = new Set([report.name.toLowerCase(), 'history'])
  const sheets = [report]
  let draft = false
  for (const region of regions) {
    signal.throwIfAborted()
    const total = byName.get(region.name)
    if (!total) {
      // Keep the template visible without inventing a zero-value invoice.
      sheets.push({ name: sheetTitle(region.name, ' (No data)', taken), columnWidths: [60],
        rows: [[region.name], [`No approved billing rows for ${month}.`]] })
    } else {
      // Preview returns the saved snapshot for an issued invoice. An unissued
      // preview needs a valid date, but the workbook must not assign one.
      const response = await postJson('/api/client-billing/invoice/preview?clientId=' + clientId,
        { month, regionId: region.id, invoiceNumber: '', invoiceDate: month + '-01', applySeal: false },
        null as Preview | null, { signal, loader: false, toast: false, timeoutMs: 120000 })
      signal.throwIfAborted()
      const invoice = response.data?.invoice
      if (!response.ok || !invoice)
        throw new Error(`${region.name} — ${response.error || 'Invoice preview unavailable.'}`)
      if (invoice.clientId !== clientId || invoice.month !== month || invoice.regionId !== region.id ||
        total.invoice == null || Math.round(invoice.grandTotal * 100) !== Math.round(total.invoice * 100))
        throw new Error(`${region.name} — invoice and report do not match. Refresh the report and check the regional invoice.`)
      const issued = response.data?.issued
      const tab = await billingInvoiceSheet(issued ? invoice : { ...invoice, invoiceNumber: 'DRAFT', invoiceDate: null })
      tab.name = sheetTitle(region.name, issued ? '' : ' (Draft)', taken)
      sheets.push(tab)
      draft ||= !issued
    }
    progress(sheets.length - 1)
  }
  return { sheets, draft }
}
