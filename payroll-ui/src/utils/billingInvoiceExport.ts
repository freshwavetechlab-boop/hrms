import { buildOfficePackage, downloadOfficeBlob, downloadXlsx, packageRelations, type OfficeImage, type XlsxCell, type XlsxSheet } from './xlsx'
import { billingInvoiceSections, invoiceCellText, invoiceColumnWidths, type BillingInvoiceDocument, type InvoiceRow } from './billingInvoiceLayout'
import { clientExportLabel } from './clientExportName'
import { apiRequest, readError } from '../services/apiClient'
export type { BillingInvoiceDocument, BillingInvoiceTemplate } from './billingInvoiceLayout'
export type InvoiceExportFormat = 'excel' | 'word' | 'pdf'

const columns = invoiceColumnWidths
const relNs = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships'
const signatureLabel = 'Authorized signature and seal'
const xml = (value: string) => value.replace(/[^\u0009\u000A\u000D\u0020-\uD7FF\uE000-\uFFFD\u{10000}-\u{10FFFF}]/gu, '')
  .replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' })[char]!)

async function invoiceImage(dataUrl: string | null): Promise<OfficeImage | undefined> {
  if (!dataUrl) return undefined
  const match = /^data:image\/(png|jpeg);base64,([A-Za-z0-9+/=]+)$/i.exec(dataUrl)
  if (!match) throw new Error('The saved invoice seal is not a PNG or JPEG image.')
  const element = new Image()
  element.src = dataUrl
  await element.decode()
  const scale = Math.min(240 / element.naturalWidth, 92 / element.naturalHeight, 1)
  return {
    bytes: Uint8Array.from(atob(match[2]), character => character.charCodeAt(0)), extension: match[1].toLowerCase() as 'png' | 'jpeg',
    widthPx: Math.max(1, Math.round(element.naturalWidth * scale)), heightPx: Math.max(1, Math.round(element.naturalHeight * scale)),
  }
}

function invoiceSheet(rows: InvoiceRow[], printHeaderRow?: number, seal?: OfficeImage): XlsxSheet {
  const mergedCells: NonNullable<XlsxSheet['mergedCells']> = []
  const rowHeights: Record<number, number> = {}
  let image: XlsxSheet['image']
  const widths = columns.map(width => width * 1.15)
  const sheetRows = rows.map((row, index) => {
    const r = index + 1, cells: XlsxCell[] = []
    let lineCount = 1
    for (const cell of row.cells) {
      const first = cells.length
      const width = widths.slice(first, first + cell.span).reduce((sum, w) => sum + w, 0) * 0.86
      const lines = String(cell.value).split(/\r?\n/).reduce((sum, s) => sum + Math.max(1, Math.ceil(s.length / width)), 0)
      lineCount = Math.max(lineCount, lines)
      if (cell.span > 1) mergedCells.push({ row: r, firstColumn: first + 1, lastColumn: first + cell.span })
      cells.push({ value: cell.value, style: cell.centered ? 'centeredTitle'
        : cell.money ? (row.kind === 'total' ? 'boldAmount' : 'borderedCurrency')
          : cell.bold || row.kind === 'total' ? 'borderedBold' : 'borderedWrap' })
      for (let extra = 1; extra < cell.span; extra++) cells.push({ value: '', style: 'bordered' })
    }
    rowHeights[r] = Math.min(409, Math.max(row.kind === 'title' ? 29 : 20, lineCount * 16 + 4))
    if (row.kind === 'seal' && seal) {
      image = { ...seal, row: r, column: 3, name: signatureLabel }
      rowHeights[r] = Math.max(rowHeights[r], seal.heightPx * 0.75 + 6)
    }
    return cells
  })
  return { name: 'Invoice', rows: sheetRows, rowHeights, columnWidths: widths, mergedCells, image, printFitWidth: true, printHeaderRow }
}

function wordPicture(seal: OfficeImage) {
  const cx = seal.widthPx * 9525, cy = seal.heightPx * 9525
  return `<w:drawing><wp:inline distT="0" distB="0" distL="0" distR="0"><wp:extent cx="${cx}" cy="${cy}"/><wp:docPr id="1" name="${signatureLabel}"/>
    <a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:pic><pic:nvPicPr><pic:cNvPr id="0" name="Invoice seal"/><pic:cNvPicPr/></pic:nvPicPr>
    <pic:blipFill><a:blip r:embed="rIdSeal"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill><pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="${cx}" cy="${cy}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr>
    </pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing>`
}

function wordTable(rows: InvoiceRow[], seal?: OfficeImage, repeatFirst = false) {
  const colWidths = columns.map(percent => percent * 103)
  const borders = ['top', 'left', 'bottom', 'right', 'insideH', 'insideV'].map(side => `<w:${side} w:val="single" w:sz="5" w:color="555555"/>`).join('')
  const body = rows.map((row, index) => {
    let column = 0
    const cells = row.cells.map(cell => {
      const width = colWidths.slice(column, column + cell.span).reduce((sum, w) => sum + w, 0)
      const picture = row.kind === 'seal' && column > 0 && seal
      column += cell.span
      const align = cell.centered ? 'center' : typeof cell.value === 'number' ? 'right' : 'left'
      const run = picture ? wordPicture(picture) : invoiceCellText(cell).split(/\r?\n/).map(part => `<w:t xml:space="preserve">${xml(part)}</w:t>`).join('<w:br/>')
      return `<w:tc><w:tcPr><w:tcW w:w="${width}" w:type="dxa"/>${cell.span > 1 ? `<w:gridSpan w:val="${cell.span}"/>` : ''}
        ${row.kind === 'heading' || row.kind === 'total' ? '<w:shd w:val="clear" w:fill="F0F3F5"/>' : ''}<w:vAlign w:val="center"/></w:tcPr>
        <w:p><w:pPr><w:spacing w:before="35" w:after="35"/><w:jc w:val="${align}"/></w:pPr>
        <w:r><w:rPr><w:rFonts w:ascii="Arial" w:hAnsi="Arial"/>${cell.bold || row.kind === 'total' ? '<w:b/>' : ''}<w:sz w:val="${row.kind === 'title' ? 28 : 19}"/></w:rPr>${run}</w:r></w:p></w:tc>`
    }).join('')
    return `<w:tr><w:trPr><w:cantSplit/>${repeatFirst && index === 0 ? '<w:tblHeader/>' : ''}</w:trPr>${cells}</w:tr>`
  }).join('')
  return `<w:tbl><w:tblPr><w:tblW w:w="10300" w:type="dxa"/><w:tblBorders>${borders}</w:tblBorders><w:tblLayout w:type="fixed"/></w:tblPr>
    <w:tblGrid>${colWidths.map(w => `<w:gridCol w:w="${w}"/>`).join('')}</w:tblGrid>${body}</w:tbl>`
}

function invoiceWord(sections: ReturnType<typeof billingInvoiceSections>, seal?: OfficeImage) {
  const { identity, columnHeader, items, totals, payment } = sections
  const tables = [wordTable(identity)]
  if (columnHeader) tables.push(wordTable([columnHeader, ...items], undefined, true))
  tables.push(wordTable([...totals, ...payment], seal))
  const separator = '<w:p><w:pPr><w:spacing w:before="0" w:after="0" w:line="1" w:lineRule="exact"/></w:pPr></w:p>'
  const document = `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="${relNs}"
    xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture">
    <w:body>${tables.join(separator)}
    <w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="660" w:right="803" w:bottom="660" w:left="803" w:header="280" w:footer="280" w:gutter="0"/></w:sectPr></w:body></w:document>`
  const files: Record<string, string | Uint8Array> = {
    '[Content_Types].xml': `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/>
      ${seal ? `<Default Extension="${seal.extension}" ContentType="image/${seal.extension}"/>` : ''}<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>`,
    '_rels/.rels': packageRelations(`<Relationship Id="rId1" Type="${relNs}/officeDocument" Target="word/document.xml"/>`),
    'word/document.xml': document,
  }
  if (seal) {
    files[`word/media/seal.${seal.extension}`] = seal.bytes
    files['word/_rels/document.xml.rels'] = packageRelations(`<Relationship Id="rIdSeal" Type="${relNs}/image" Target="media/seal.${seal.extension}"/>`)
  }
  return buildOfficePackage(files, 'application/vnd.openxmlformats-officedocument.wordprocessingml.document')
}

export async function billingInvoiceSheet(invoice: BillingInvoiceDocument): Promise<XlsxSheet> {
  const { identity, columnHeader, items, totals, payment } = billingInvoiceSections(invoice)
  const details = columnHeader ? [columnHeader, ...items] : []
  return invoiceSheet([...identity, ...details, ...totals, ...payment],
    columnHeader ? identity.length + 1 : undefined, await invoiceImage(invoice.sealDataUrl))
}

export async function exportBillingInvoice(format: InvoiceExportFormat, invoice: BillingInvoiceDocument) {
  if (!invoice.invoiceNumber?.trim()) throw new Error('Issue the invoice before exporting it.')
  const client = clientExportLabel({ code: invoice.clientCode, name: invoice.template.billToName })
  const reference = invoice.invoiceNumber.replace(/[^\p{L}\p{N}._-]+/gu, '-').slice(0, 100)
  const filename = `${client}-${invoice.month}-${reference}`
  if (format === 'excel') {
    downloadXlsx(filename + '.xlsx', [await billingInvoiceSheet(invoice)])
    return
  }
  const seal = await invoiceImage(invoice.sealDataUrl)
  const sections = billingInvoiceSections(invoice)
  if (format === 'word') {
    downloadOfficeBlob(filename + '.docx', invoiceWord(sections, seal))
  } else {
    // The browser renderer shapes local scripts using installed system fonts.
    const needsLocalFonts = Object.values(sections).flat().some(row => row &&
      row.cells.some(cell => typeof cell.value === 'string' && /[^\p{Script=Latin}\p{Script=Common}\p{Script=Inherited}]/u.test(cell.value)))
    if (!needsLocalFonts) {
      const response = await apiRequest('/api/client-billing/invoice/pdf-copy?clientId=' + invoice.clientId, {
        method: 'POST', body: JSON.stringify({ month: invoice.month, applySeal: !!invoice.sealDataUrl, regionId: invoice.regionId }), loader: false, timeoutMs: 120000,
      })
      if (!response.ok) throw new Error(await readError(response))
      if (!response.headers.get('content-type')?.includes('application/pdf')) throw new Error('The server did not return an invoice PDF.')
      downloadOfficeBlob(filename + '.pdf', await response.blob())
      return
    }
    const { downloadInvoicePdf } = await import('./billingInvoicePdf')
    await downloadInvoicePdf(sections, seal, filename + '.pdf')
  }
}
