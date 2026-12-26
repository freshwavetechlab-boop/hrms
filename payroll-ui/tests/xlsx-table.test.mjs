import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import ts from 'typescript'

const exports = {}
new Function('exports', ts.transpileModule(readFileSync(new URL('../src/utils/xlsx.ts', import.meta.url), 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText)(exports)
const { buildXlsxBlob: build } = exports
const loadFinanceUtil = (name, dependencies = {}) => {
  const moduleExports = {}
  new Function('exports', 'require', ts.transpileModule(readFileSync(new URL(`../src/utils/${name}.ts`, import.meta.url), 'utf8'),
    { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText)(moduleExports, key => dependencies[key])
  return moduleExports
}
const billing = {}
new Function('exports', 'require', ts.transpileModule(readFileSync(new URL('../src/utils/clientBillingFinalWorkbook.ts', import.meta.url), 'utf8'),
  { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText)(billing, path => {
  assert.equal(path, './xlsx')
  return exports
})
async function unzip(blob) {
  const bytes = new Uint8Array(await blob.arrayBuffer()), view = new DataView(bytes.buffer), decoder = new TextDecoder(), files = new Map()
  let offset = 0
  while (view.getUint32(offset, true) === 0x04034b50) {
    assert.equal(view.getUint16(offset + 8, true), 0, 'test reads the writer’s actual stored ZIP entries')
    const size = view.getUint32(offset + 18, true), length = view.getUint16(offset + 26, true), extra = view.getUint16(offset + 28, true)
    const name = decoder.decode(bytes.slice(offset + 30, offset + 30 + length)), start = offset + 30 + length + extra
    files.set(name, decoder.decode(bytes.slice(start, start + size))); offset = start + size
  }
  assert.equal(view.getUint32(offset, true), 0x02014b50, 'ZIP central directory follows the stored files')
  return files
}
const fixture = () => ({ name: 'Employees', rows: [['Employee code', 'Monthly amount', 'Calculated HRA'], ['SYN001', 10000, { value: 1000, formula: 'B2*10%', type: 'number' }], ['SYN002', 0, { value: 0, formula: 'B3*10%', type: 'number' }]], table: { name: 'EmployeeInputs_1', columns: [{ name: 'Employee code' }, { name: 'Monthly amount' }, { name: 'Calculated HRA', formula: 'B2*10%' }] }, freezeRows: 1 })

function regionalExport(regions, rows, override = {}) {
  const calls = []
  const report = billing.clientBillingFinalSheet([{ label: 'Client', value: 'Demo' }], ['Employee Code', 'Billing Region', 'Invoice'], rows)
  const { regionalInvoiceWorkbook } = loadFinanceUtil('regionalInvoiceWorkbook', {
    './billingInvoiceExport': loadFinanceUtil('billingInvoiceExport', {
      './xlsx': exports, './billingInvoiceLayout': loadFinanceUtil('billingInvoiceLayout'),
    }),
    './clientBillingFinalWorkbook': billing,
    '../services/apiClient': { postJson: async (url, body) => {
      assert.equal(url, '/api/client-billing/invoice/preview?clientId=71')
      assert.equal(body.applySeal, false)
      const { regionId, month } = body
      calls.push(regionId)
      const issued = regionId === 82
      return { ok: true, data: { issued, invoice: {
        clientId: 71, regionId, month, invoiceNumber: issued ? 'INV-82' : '', invoiceDate: issued ? '2026-12-03' : body.invoiceDate,
        issuer: { name: 'Demo issuer' }, template: { billToName: 'Office ' + regionId, layout: {
          showEmployeeBreakdown: false, wageLabel: 'Wages ' + regionId, showPaymentDetails: false,
        } }, groups: [], charges: [], taxes: [], wageTotal: regionId, subtotal: regionId, grandTotal: regionId, ...override,
      } } }
    } },
  })
  return { calls, report, workbook: regionalInvoiceWorkbook(71, '2026-11', regions, rows, report, new AbortController().signal, () => {}) }
}

test('regional export follows configured templates, including a single selected region, without issuing invoices', async () => {
  for (const count of [1, 3, 15, 17]) {
    const regions = Array.from({ length: count }, (_, i) => ({ id: 81 + i, name: 'Zone ' + i }))
    const rows = regions.flatMap(({ name, id }) => [
      { 'Employee Code': 'Split', 'Billing Region': name, Invoice: id + 5 },
      { 'Billing Region': name, 'Billing Adjustment': -5, Invoice: -5 },
    ])
    const { calls, report, workbook } = regionalExport(regions, rows)
    const { sheets, draft } = await workbook
    assert.equal(draft, true)
    assert.deepEqual(calls, regions.map(item => item.id))
    assert.equal(sheets.length, count + 1)
    const files = await unzip(build(sheets))
    assert.equal(files.get('xl/worksheets/sheet1.xml'), (await unzip(build([report]))).get('xl/worksheets/sheet1.xml'))
    for (const [i, region] of regions.entries()) {
      const sheet = files.get(`xl/worksheets/sheet${i + 2}.xml`)
      assert.ok(sheet.includes('Wages ' + region.id))
      assert.ok(sheet.includes(region.id === 82 ? 'INV-82' : 'DRAFT'))
      assert.ok(!sheet.includes('01.11.2026'))
      assert.equal(sheets[i + 1].name, region.name + (region.id === 82 ? '' : ' (Draft)'))
    }
  }
})

test('regional sheets have valid unique names and empty regions never get fabricated invoices', async () => {
  const regions = ['A/B', 'A:B', 'A'.repeat(50), 'A'.repeat(49) + 'B', 'No employees'].map((name, i) => ({ name, id: i + 1 }))
  const { calls, workbook } = regionalExport(regions, regions.slice(0, 4).map(({ name, id }) => ({ 'Billing Region': name, Invoice: id })))
  const { sheets } = await workbook
  assert.deepEqual(calls, [1, 2, 3, 4])
  assert.equal(new Set(sheets.map(s => s.name.toLowerCase())).size, 6)
  assert.ok(sheets.every(s => s.name.length <= 31 && !/[/:]/.test(s.name)))
  assert.match(sheets.at(-1).name, /No data/)
})

test('regional workbook stops on missing allocations, pending charges, incorrect scope or changed totals', async () => {
  const regions = [{ name: 'West', id: 7 }]
  const rows = [{ 'Billing Region': 'West', Invoice: 7 }]
  await assert.rejects(regionalExport(regions, [{ 'Billing Region': 'West', Invoice: null }]).workbook, /pending/)
  await assert.rejects(regionalExport(regions, [{ 'Billing Region': 'Other', Invoice: 7 }]).workbook, /assignments/)
  for (const override of [{ regionId: 1 }, { month: '2026-12' }, { clientId: 99 }, { grandTotal: 7.01 }]) {
    await assert.rejects(regionalExport(regions, rows, override).workbook, /West .*do not match/)
  }
})

test('monthly billing adjustments change invoice totals without counting another employee or inflating gross', async () => {
  const rows = [
    { 'Employee Code': '001', 'Billing Region': 'North', Gross: 100, 'Service Charge': 10, GST: 19.8, Invoice: 129.8 },
    { 'Billing Region': 'North', 'Billing Adjustment': -10, 'Service Charge': -1, GST: -1.98, Invoice: -12.98 },
  ]
  const total = billing.regionalBillingTotals(rows).at(-1)
  assert.equal(total.count, 1)
  assert.equal(total.gross, 100)
  assert.equal(total.adjustment, -10)
  assert.equal(total.invoice, 116.82)
  const files = await unzip(build([billing.regionalBillingSheet(rows)]))
  assert.match(files.get('xl/worksheets/sheet1.xml'), /Billing Adjustment/)
})

test('regional workbook counts a split employee once in the grand total and leaves unreconciled invoices blank', async () => {
  const rows = [
    { 'Employee Code': '001', 'Billing Region': 'North', Gross: 100, 'Service Charge': 10, GST: 19.8, Invoice: 129.8 },
    { 'Employee Code': '001', 'Billing Region': 'East', Gross: 200, 'Service Charge': 20, GST: 39.6, Invoice: 259.6 },
  ]
  const total = billing.regionalBillingTotals(rows).at(-1)
  assert.equal(total.count, 1)
  assert.equal(total.invoice, 389.4)
  const pending = [...rows, { 'Employee Code': '002', 'Billing Region': 'East', Gross: 50, Invoice: null }]
  assert.equal(billing.regionalBillingTotals(pending).at(-1).invoice, null)
  const files = await unzip(build([billing.regionalBillingSheet(pending)]))
  const sheet = files.get('xl/worksheets/sheet1.xml')
  assert.match(sheet, /Grand total/)
  assert.match(sheet, /Pending billing rows/)
  assert.match(sheet, /<v>129.8<\/v>/)
  assert.doesNotMatch(sheet, /<v>389.4<\/v>/)
})

test('adding the configured invoice as sheet two leaves the billing report sheet XML intact', async () => {
  const { billingInvoiceSheet } = loadFinanceUtil('billingInvoiceExport', {
    './xlsx': exports, './billingInvoiceLayout': loadFinanceUtil('billingInvoiceLayout'),
  })
  const report = billing.clientBillingFinalSheet([{ label: 'Client', value: 'Demo' }], ['Employee Code', 'Invoice'], [{ 'Employee Code': '001', Invoice: 1416 }])
  const invoice = await billingInvoiceSheet({
    month: '2026-11', invoiceNumber: 'DEMO/2026/1', invoiceDate: '2026-12-03', issuer: { name: 'Demo issuer', address: 'Delhi' },
    template: { billToName: 'Demo', layout: { showEmployeeBreakdown: false, wageLabel: 'Total Wages', showAmountInWords: true } },
    groups: [{ designation: 'Sample role' }], wageTotal: 1000, charges: [], subtotal: 1200,
    layoutAmounts: { wages: 1000, charges: [{ label: 'EPF @ 13%', amount: 130 }], baseTotal: 1130,
      serviceCharges: [{ label: 'Service charge', amount: 70 }], amountInWords: 'Rupees One thousand four hundred sixteen only' },
    taxes: [{ label: 'IGST @ 18%', amount: 216 }], grandTotal: 1416, sealDataUrl: null,
  })
  const original = await unzip(build([report])), workbook = await unzip(build([report, invoice]))
  assert.equal(workbook.get('xl/worksheets/sheet1.xml'), original.get('xl/worksheets/sheet1.xml'))
  assert.match(workbook.get('xl/workbook.xml'), /name="Client Billing Final Report" sheetId="1".*name="Invoice" sheetId="2"/)
  const sheet = workbook.get('xl/worksheets/sheet2.xml')
  assert.match(sheet, /Total Wages/)
  assert.match(sheet, /EPF @ 13%/)
  assert.match(sheet, /Invoice amount[\s\S]*<v>1416<\/v>/)
  assert.doesNotMatch(sheet, /Designation|Sample role/)
})

test('billing report preserves its dynamic header, typed employee results and missing billing amounts', async () => {
  const columns = ['Employee Code', 'Employee Name', 'Work Location', 'Total Days', 'Payable Days', 'Employee EPF', 'Service Charge', 'GST', 'Invoice']
  const headers = [{ label: 'Client', value: 'District & Office' }, { label: 'Company', value: '=Test' }, { label: 'Month', value: billing.billingMonthLabel('2026-09') }]
  const rows = [{ 'Employee Code': '001', 'Total Days': 31, 'Payable Days': 25.5, 'Employee EPF': 100.51, 'Service Charge': 0, 'GST': null, Invoice: null }]
  const files = await unzip(build([billing.clientBillingFinalSheet(headers, columns, rows)]))
  const sheet = files.get('xl/worksheets/sheet1.xml')
  assert.match(sheet, /r="A1"[^>]*t="inlineStr".*?>Client<\/t>/)
  assert.match(sheet, /District &amp; Office/)
  assert.match(sheet, /Sep-26/)
  assert.match(sheet, /<mergeCell ref="D4:I4"\/>/)
  assert.match(sheet, /r="A6"[^>]* t="inlineStr"><is><t xml:space="preserve">001<\/t>/)
  assert.match(sheet, /r="D6"[^>]*><v>31<\/v>/)
  assert.match(sheet, /r="E6"[^>]*><v>25\.5<\/v>/)
  assert.match(sheet, /r="F6"[^>]*><v>100\.51<\/v>/)
  assert.match(sheet, /r="G6"[^>]*><v>0<\/v>/)
  assert.match(sheet, /r="H6"[^>]* t="inlineStr"><is><t xml:space="preserve"><\/t>/)
  assert.match(sheet, /r="E7"[^>]*><f>SUM\(E6:E6\)<\/f><v>25\.5<\/v>/)
  assert.match(sheet, /r="F7"[^>]*><f>SUM\(F6:F6\)<\/f><v>100\.51<\/v>/)
  assert.match(files.get('xl/styles.xml'), /fgColor rgb="FFFFFF00"/)
  assert.match(files.get('xl/styles.xml'), /textRotation="90"/)
})

test('billing totals only add supplied days and amounts, and export identifiers as text', async () => {
  const columns = ['Employee Code', 'Employee Name', 'Work Location', 'Total Days', 'Payable Days', 'Basic', 'Account No.', 'IFSC', 'UAN', 'ESIC', 'GST', 'Invoice']
  const headers = [{ label: 'Client', value: 'Example' }, { label: 'Company', value: 'Example' }, { label: 'Month', value: 'Jul-26' }]
  const employees = [
    { 'Employee Code': '001', 'Total Days': 31, 'Payable Days': 25.5, Basic: 0.1, 'Account No.': '000123456789012345', IFSC: 'ABCD0000001', UAN: '000012345678', ESIC: '0000012345', GST: 0, Invoice: null },
    { 'Employee Code': '002', 'Total Days': 31, 'Payable Days': 0, Basic: 0.2, 'Account No.': 123, GST: null, Invoice: null },
  ]
  const totals = billing.clientBillingFinalTotals(columns, employees)
  assert.deepEqual(totals, { 'Employee Code': 'Total', 'Total Days': 62, 'Payable Days': 25.5, Basic: 0.3, GST: 0, Invoice: null })
  const read = async (rows, includeTotal) => (await unzip(build([billing.clientBillingFinalSheet(headers, columns, rows, includeTotal)]))).get('xl/worksheets/sheet1.xml')
  const sheet = await read(employees, true)
  for (const [letter, value] of [['G', '000123456789012345'], ['H', 'ABCD0000001'], ['I', '000012345678'], ['J', '0000012345']]) {
    assert.match(sheet, new RegExp(`<c r="${letter}6"[^>]* t="inlineStr"><is><t xml:space="preserve">${value}</t>`))
    assert.ok(!sheet.includes(`<f>SUM(${letter}6`))
  }
  assert.match(sheet, /r="D8"[^>]*><f>SUM\(D6:D7\)<\/f><v>62<\/v>/)
  assert.match(sheet, /r="F8"[^>]*><f>SUM\(F6:F7\)<\/f><v>0\.3<\/v>/)
  assert.match(sheet, /r="K8"[^>]*><f>SUM\(K6:K7\)<\/f><v>0<\/v>/)
  assert.doesNotMatch(sheet, /SUM\(L6:/)
  for (const disabledOrEmpty of [await read(employees, false), await read([], true)]) {
    assert.doesNotMatch(disabledOrEmpty, /<f>SUM\(|>Total<\/t>/)
  }
})

test('billing selections keep the banner within the chosen columns and total only those columns', async () => {
  const headings = [{ label: 'Client', value: 'Example Agency' }, { label: 'Company', value: 'Company' }, { label: 'Month', value: 'Jul-26' }]
  const row = { 'Employee Code': 'NOT-EXPORTED', 'Department': 'Engineering', 'Bank Name': 'Example Bank', 'Present Days': 24.5, 'LOP Days': 2, 'Total Deductions': 100.75 }
  const exportSelection = (...columns) => billing.clientBillingFinalSheet(headings, columns, [row])
  assert.throws(() => exportSelection(), /Select at least one report column/)
  const one = exportSelection('Present Days')
  assert.equal(one.rows[0][0].value, 'Client · Example Agency')
  assert.deepEqual(one.mergedCells, [])
  assert.deepEqual(one.rows.at(-1), [{ value: 24.5, formula: 'SUM(A6:A6)', style: 'bordered' }])
  const two = exportSelection('Present Days', 'Bank Name')
  assert.deepEqual(two.rows[0].map(c => c.value), ['Client', 'Example Agency'])
  assert.deepEqual(two.mergedCells, [])
  assert.deepEqual(two.rows.at(-1).map(c => c.value), [24.5, 'Total'])
  const three = exportSelection('Department', 'Present Days', 'LOP Days')
  assert.deepEqual(three.mergedCells, [1, 2, 3, 4].map(row => ({row, firstColumn: 2, lastColumn: 3})))
  assert.deepEqual(three.rows.at(-1).map(c => c.value), ['Total', 24.5, 2])
  const four = exportSelection('Present Days', 'Department', 'LOP Days', 'Total Deductions')
  assert.deepEqual(four.mergedCells, [1, 2, 3, 4].map(row => ({row, firstColumn: 1, lastColumn: 3})))
  const xml = (await unzip(build([four]))).get('xl/worksheets/sheet1.xml')
  assert.match(xml, /<mergeCell ref="A1:C1"\/>/)
  assert.doesNotMatch(xml, /ref="D1:D1"|NOT-EXPORTED|Employee Code/)
  assert.match(xml, /r="D1"[^>]*><is><t[^>]*>Example Agency<\/t>/)
  assert.match(xml, /r="D7"[^>]*><f>SUM\(D6:D6\)<\/f><v>100\.75<\/v>/)
  const custom = billing.clientBillingFinalSheet(headings, ['Remarks'], [{ Remarks: 999 }], true, ['Remarks'])
  assert.equal(custom.rows[5][0].value, '')
  assert.deepEqual(custom.rows[6], [{ value: 'Total', style: 'borderedHeader' }])
  assert.deepEqual(billing.clientBillingFinalTotals(['Total Deductions', 'Remarks'], [row], ['Remarks']),
    { 'Remarks': 'Total', 'Total Deductions': 100.75 })
})

test('selected employee master details stay literal text while saved salary components total', async () => {
  const columns = ['Mobile Number', 'Aadhaar Number', 'Date of Birth', 'Address', 'Site Allowance', 'Annual CTC']
  const employees = [
    { 'Mobile Number': '0012345678', 'Aadhaar Number': '000000000123', 'Date of Birth': '1990-02-01', Address: '=Sample', 'Site Allowance': 0, 'Annual CTC': 12000 },
    { 'Site Allowance': null, 'Annual CTC': 24000, Unselected: 'EXCLUDED-FIELD' },
  ]
  const sheet = billing.clientBillingFinalSheet(['Client', 'Company', 'Month'].map(label => ({ label, value: 'Example' })), columns, employees)
  const xml = (await unzip(build([sheet]))).get('xl/worksheets/sheet1.xml')
  assert.deepEqual(sheet.rows[5].slice(0, 4).map(cell => cell.value), ['0012345678', '000000000123', '1990-02-01', '=Sample'])
  assert.deepEqual(sheet.rows.at(-1).map(cell => cell.value), ['Total', '', '', '', 0, 36000])
  assert.match(xml, /r="B6"[^>]* t="inlineStr"><is><t[^>]*>000000000123<\/t>/)
  assert.match(xml, /r="F8"[^>]*><f>SUM\(F6:F7\)<\/f><v>36000<\/v>/)
  assert.doesNotMatch(xml, /EXCLUDED-FIELD|<f>SUM\([A-D]6:/)
})

test('the billing worksheet borders every exported cell and preserves each cell’s original formatting', async () => {
  const columns = ['Employee Code', 'Total Days', 'Basic', 'Account No.', 'Invoice']
  const headings = ['Client', 'Company', 'Month'].map(label => ({ label, value: 'Example' }))
  const rows = [{ 'Employee Code': '01', 'Total Days': 31, Basic: 10.25, 'Account No.': '00123', Invoice: null }]
  const ordinary = { name: 'Other export', rows: [['01', '', 31, { value: 10.25, style: 'currency' }]] }
  const otherSheetXml = (await unzip(build([ordinary]))).get('xl/worksheets/sheet1.xml')
  for (const includeTotal of [true, false]) {
    const files = await unzip(build([billing.clientBillingFinalSheet(headings, columns, rows, includeTotal), ordinary]))
    const styles = files.get('xl/styles.xml')
    const formats = styles.match(/<cellXfs\b[^>]*>(.*?)<\/cellXfs>/s)[1].match(/<xf\b[^>]*\/>|<xf\b[^>]*>.*?<\/xf>/gs)
    const borders = styles.match(/<borders\b[^>]*>(.*?)<\/borders>/s)[1].match(/<border\b[^>]*\/>|<border\b[^>]*>.*?<\/border>/gs)
    const sheet = files.get('xl/worksheets/sheet1.xml')
    const cells = new Map([...sheet.matchAll(/<c\b[^>]*>/g)].map(([tag]) =>
      [tag.match(/ r="([^"]+)"/)[1], formats[Number(tag.match(/ s="(\d+)"/)?.[1] ?? 0)]]))
    for (let row = 1; row <= (includeTotal ? 7 : 6); row++) {
      for (const column of 'ABCDE') {
        const ref = column + row
        const format = cells.get(ref)
        assert.match(format, /applyBorder="1"/, ref)
        const border = borders[Number(format.match(/borderId="(\d+)"/)[1])]
        for (const side of ['left', 'right', 'top', 'bottom']) {
          assert.match(border, new RegExp('<' + side + '\\b[^>]*style="thin"'), ref + ' ' + side)
        }
      }
    }
    assert.match(cells.get('A5'), /textRotation="90"/)
    assert.match(cells.get('C6'), /numFmtId="4"/)
    if (includeTotal) assert.match(cells.get('C7'), /numFmtId="4"/)
    assert.doesNotMatch(cells.get('B6'), /numFmtId="4"/)
    assert.match(sheet, /<mergeCell ref="A1:C1"\/>/)
    assert.match(sheet, /<mergeCell ref="D1:E1"\/>/)
    assert.equal(files.get('xl/worksheets/sheet2.xml'), otherSheetXml)
    assert.doesNotMatch(formats[0], /borderId="[1-9]/)
    assert.doesNotMatch(formats[3], /borderId="[1-9]/)
  }
})

test('Excel tables carry real package parts, matching sheet relationships, range and row-relative calculated-column metadata', async () => {
  const files = await unzip(build([fixture()]))
  assert.match(files.get('[Content_Types].xml'), /PartName="\/xl\/tables\/table1.xml" ContentType="application\/vnd.openxmlformats-officedocument.spreadsheetml.table\+xml"/)
  assert.match(files.get('xl/worksheets/_rels/sheet1.xml.rels'), /Id="rId1" Type="http:\/\/schemas.openxmlformats.org\/officeDocument\/2006\/relationships\/table" Target="\.\.\/tables\/table1.xml"/)
  const sheet = files.get('xl/worksheets/sheet1.xml'), table = files.get('xl/tables/table1.xml')
  assert.match(sheet, /xmlns:r="http:\/\/schemas.openxmlformats.org\/officeDocument\/2006\/relationships"/)
  assert.match(sheet, /<\/sheetData><tableParts count="1"><tablePart r:id="rId1"\/><\/tableParts><\/worksheet>/)
  assert.match(sheet, /<c r="C2"><f>B2\*10%<\/f><v>1000<\/v><\/c>/)
  assert.match(sheet, /<c r="C3"><f>B3\*10%<\/f><v>0<\/v><\/c>/)
  assert.match(table, /id="1" name="EmployeeInputs_1" displayName="EmployeeInputs_1" ref="A1:C3" totalsRowShown="0"/)
  assert.match(table, /<autoFilter ref="A1:C3"\/>/)
  assert.match(table, /<tableColumn id="3" name="Calculated HRA"><calculatedColumnFormula>B2\*10%<\/calculatedColumnFormula><\/tableColumn>/)
  assert.equal((table.match(/<calculatedColumnFormula>/g) || []).length, 1, 'input columns remain editable values')
  assert.match(table, /<tableStyleInfo name="TableStyleMedium2"/)
  assert.match(files.get('xl/workbook.xml'), /<calcPr calcMode="auto" fullCalcOnLoad="1"\/>/)
})

test('an empty-roster scaffold is a genuine header-plus-blank-data table and preserves formula XML escaping', async () => {
  const sheet = { name: 'Empty', rows: [['Input & amount', 'Result'], ['', { value: 0, formula: 'IF(A2<1,0,A2*10%)', type: 'number', missingCachedValue: true }]], table: { name: '_EmployeeRows', columns: [{ name: 'Input & amount' }, { name: 'Result', formula: '=IF(A2<1,0,A2*10%)' }] } }
  const files = await unzip(build([sheet]))
  assert.match(files.get('xl/tables/table1.xml'), /ref="A1:B2"/)
  assert.match(files.get('xl/tables/table1.xml'), /name="Input &amp; amount"/)
  assert.match(files.get('xl/tables/table1.xml'), /<calculatedColumnFormula>IF\(A2&lt;1,0,A2\*10%\)<\/calculatedColumnFormula>/)
  assert.match(files.get('xl/worksheets/sheet1.xml'), /<c r="B2"><f>IF\(A2&lt;1,0,A2\*10%\)<\/f><\/c>/)
})

test('table IDs are workbook-wide and point to the correct worksheets when ordinary sheets are interleaved', async () => {
  const one = fixture(), two = fixture(); two.name = 'Second'; two.table.name = 'EmployeeInputs_2'
  const files = await unzip(build([{ name: 'Instructions', rows: [['Read me']] }, one, { name: 'Reference', rows: [['Key', 'Value']] }, two]))
  assert.equal(files.has('xl/worksheets/_rels/sheet1.xml.rels'), false)
  assert.equal(files.has('xl/worksheets/_rels/sheet3.xml.rels'), false)
  assert.match(files.get('xl/worksheets/_rels/sheet2.xml.rels'), /Target="\.\.\/tables\/table1.xml"/)
  assert.match(files.get('xl/worksheets/_rels/sheet4.xml.rels'), /Target="\.\.\/tables\/table2.xml"/)
  assert.match(files.get('xl/tables/table2.xml'), /id="2" name="EmployeeInputs_2"/)
  assert.equal((files.get('[Content_Types].xml').match(/spreadsheetml.table\+xml/g) || []).length, 2)
})

test('table names reject duplicates, invalid characters, Excel addresses and reserved R/C names', () => {
  for (const name of ['', '2Employees', 'Employee rows', 'A1', 'XFD1048576', 'R1C1', 'C', 'r', '.Employee', 'Employee-1', 'N'.repeat(256)]) {
    const sheet = fixture(); sheet.table.name = name; assert.throws(() => build([sheet]), /table names/, name)
  }
  const one = fixture(), duplicate = fixture(); duplicate.table.name = one.table.name.toUpperCase()
  assert.throws(() => build([one, duplicate]), /unique across/)
  const dotted = fixture(); dotted.table.name = '_Employee.Table_1'; assert.doesNotThrow(() => build([dotted]))
})

test('table headers and rectangular data are validated without changing ordinary workbook behavior', () => {
  const mutation = apply => { const sheet = fixture(); apply(sheet); return () => build([sheet]) }
  assert.throws(mutation(sheet => { sheet.rows = [sheet.rows[0]] }), /at least one data row/)
  assert.throws(mutation(sheet => { sheet.rows[1] = ['Too short'] }), /column count/)
  assert.throws(mutation(sheet => { sheet.table.columns[1].name = 'Wrong header' }), /match the worksheet headers/)
  assert.throws(mutation(sheet => { sheet.table.columns[0].name = ''; sheet.rows[0][0] = '' }), /nonempty/)
  assert.throws(mutation(sheet => { sheet.table.columns[1].name = 'EMPLOYEE CODE'; sheet.rows[0][1] = 'EMPLOYEE CODE' }), /unique/)
  assert.throws(mutation(sheet => { sheet.table.columns[0].name = 'a'.repeat(256); sheet.rows[0][0] = 'a'.repeat(256) }), /255/)
  assert.throws(mutation(sheet => { sheet.rowNumbers = [1, 3, 4] }), /consecutive/)
  assert.throws(mutation(sheet => { sheet.table.columns[2].formula = 'A'.repeat(8193) }), /8,192/)
  assert.throws(mutation(sheet => { sheet.rows.length = 1_048_577 }), /1,048,576/)
  assert.throws(mutation(sheet => { sheet.table.columns = Array.from({ length: 16_385 }, (_, i) => ({ name: `C${i}` })) }), /16,384/)
})

test('legacy no-table exports remain byte-for-byte identical to the writer before optional table support', async () => {
  const sheets = [{ name: 'Employees & Inputs', rows: [[{ value: 'Employee Code', style: 'header' }, { value: 'Amount', style: 'header' }, { value: 'Calculated', style: 'header' }], ['0001', { value: 0, style: 'input' }, { value: 0, formula: 'B2*10%', type: 'number' }]], columnWidths: [22, 16, 18], freezeRows: 1, freezeColumns: 1 }, { name: 'Reference', rows: [['Key', 'Value'], ['Zero', 0]], hidden: true }]
  const blob = build(sheets), bytes = Buffer.from(await blob.arrayBuffer()), files = await unzip(blob)
  assert.equal(createHash('sha256').update(bytes).digest('hex'), 'd5ae5573af07879ed4da647eb4d4c4fdb356c83bf809630c06e77047b7270ab5')
  assert.equal([...files.keys()].some(name => name.includes('/tables/') || name.includes('/worksheets/_rels/')), false)
  assert.doesNotMatch(files.get('[Content_Types].xml'), /spreadsheetml.table\+xml/)
  assert.doesNotMatch(files.get('xl/worksheets/sheet1.xml'), /tableParts|xmlns:r=/)
})
