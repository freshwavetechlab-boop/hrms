import { jsPDF } from 'jspdf'
import autoTable, { type CellDef, type UserOptions } from 'jspdf-autotable'
import { invoiceCellText, invoiceColumnWidths, type billingInvoiceSections, type InvoiceRow } from './billingInvoiceLayout'
import type { OfficeImage } from './xlsx'

type CellImage = { bytes: string | Uint8Array; type: 'PNG' | 'JPEG'; width: number; height: number }
type Sections = ReturnType<typeof billingInvoiceSections>
const margin = 28
const padding = 4

// The built-in PDF font handles Latin text. Render other scripts with the browser's
// font shaping so names and addresses survive export in the language entered.
function unicodeImage(value: string, width: number, size: number, bold: boolean, center: boolean): CellImage {
  const canvas = document.createElement('canvas')
  const ctx = canvas.getContext('2d')
  if (!ctx) throw new Error('The browser could not render invoice text.')
  const scale = 3, maxWidth = Math.floor(width * scale), lineHeight = size * 1.45
  const font = `${bold ? 'bold ' : ''}${size * scale}px Arial, sans-serif`
  ctx.font = font
  const lines: string[] = []
  for (const paragraph of value.split(/\r?\n/)) {
    let line = ''
    for (const word of paragraph.split(/\s+/)) {
      const next = line ? line + ' ' + word : word
      if (ctx.measureText(next).width <= maxWidth) { line = next; continue }
      if (line) lines.push(line)
      line = ''
      for (const ch of word) {
        if (line && ctx.measureText(line + ch).width > maxWidth) { lines.push(line); line = '' }
        line += ch
      }
    }
    lines.push(line)
  }
  canvas.width = maxWidth
  canvas.height = Math.ceil(lines.length * lineHeight * scale)
  ctx.font = font
  ctx.textAlign = center ? 'center' : 'left'
  ctx.fillStyle = '#17212b'
  lines.forEach((line, i) => ctx.fillText(line, center ? maxWidth / 2 : 0, (i * lineHeight + size * 1.08) * scale))
  return { bytes: canvas.toDataURL('image/png'), type: 'PNG', width, height: canvas.height / scale }
}

export async function downloadInvoicePdf(sections: Sections, seal: OfficeImage | undefined, filename: string) {
  const pdf = new jsPDF({ orientation: 'portrait', unit: 'pt', format: 'a4', compress: true })
  const tableWidth = pdf.internal.pageSize.getWidth() - 2 * margin
  const widths = invoiceColumnWidths.map(percent => tableWidth * percent / 100)
  const images = new Map<CellDef, CellImage>()
  function pdfRow(row: InvoiceRow): CellDef[] {
    let column = 0
    return row.cells.map(cell => {
      const size = row.kind === 'title' ? 14 : 9.3
      const bold = !!cell.bold || row.kind === 'total'
      const value = invoiceCellText(cell)
      const width = widths.slice(column, column + cell.span).reduce((sum, w) => sum + w, 0) - padding * 2
      const data: CellDef = { colSpan: cell.span, content: value, styles: {
        fontSize: size, fontStyle: bold ? 'bold' : 'normal', halign: cell.centered ? 'center' : typeof cell.value === 'number' ? 'right' : 'left',
        fillColor: row.kind === 'heading' || row.kind === 'total' ? [240, 243, 245] : 255,
      } }
      let image: CellImage | undefined
      if (row.kind === 'seal' && column && seal) {
        image = { bytes: seal.bytes, type: seal.extension === 'png' ? 'PNG' : 'JPEG', width: seal.widthPx * 0.75, height: seal.heightPx * 0.75 }
      } else if (/[^\x00-\x7e\xa0-\xff]/.test(value)) {
        image = unicodeImage(value, width, size, bold, !!cell.centered)
      }
      if (image) {
        data.content = ''
        data.styles!.minCellHeight = image.height + 2 * padding
        images.set(data, image)
      }
      column += cell.span
      return data
    })
  }
  let y = margin
  function table(body: InvoiceRow[], head?: InvoiceRow) {
    const options: UserOptions = {
      theme: 'grid', columns: widths.map((_, dataKey) => ({ dataKey })),
      startY: y, margin: { left: margin, right: margin, top: margin, bottom: margin }, tableWidth,
      head: head ? [pdfRow(head)] : [], body: body.map(pdfRow), showHead: head ? 'everyPage' : 'never',
      rowPageBreak: 'avoid', columnStyles: Object.fromEntries(widths.map((cellWidth, index) => [index, { cellWidth }])),
      headStyles: { textColor: [23, 33, 43], lineWidth: 0.5 },
      styles: { font: 'helvetica', textColor: [23, 33, 43], lineWidth: 0.5, lineColor: [105, 113, 121], cellPadding: padding, valign: 'middle', overflow: 'linebreak' },
      didDrawCell: ({ cell }) => {
        const image = images.get(cell.raw as CellDef)
        if (image) pdf.addImage(image.bytes, image.type, cell.x + padding, cell.y + (cell.height - image.height) / 2, image.width, image.height)
      },
      didDrawPage: ({ cursor }) => { if (cursor) y = cursor.y },
    }
    autoTable(pdf, options)
  }
  table(sections.identity)
  if (sections.columnHeader) table(sections.items, sections.columnHeader)
  table(sections.totals)
  table(sections.payment)
  if (pdf.getNumberOfPages() > 1) {
    const count = pdf.getNumberOfPages()
    for (let page = 1; page <= count; page++) {
      pdf.setPage(page)
      pdf.setFont('helvetica', 'normal').setFontSize(8)
      pdf.text(`${page} / ${count}`, pdf.internal.pageSize.getWidth() - margin, pdf.internal.pageSize.getHeight() - 12, { align: 'right' })
    }
  }
  pdf.save(filename)
}
