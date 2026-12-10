import { useEffect, useState } from 'react'
import { Alert, Button, Input, Select, Space } from 'antd'
import type { Client, TaxDeclarationSection } from '../types/payroll'
import { getSalaryTaxMappings, saveSalaryTaxMappings, type SalaryTaxComponentMapping } from '../services/taxEngineService'
import { F } from './FormPrimitives'

export default function SalaryTaxMappings({ clients, sections, initialYear }: { clients: Client[]; sections: TaxDeclarationSection[]; initialYear: string }) {
  const [client, setClient] = useState<number>()
  const [year, setYear] = useState(initialYear)
  const [setup, setSetup] = useState<Awaited<ReturnType<typeof getSalaryTaxMappings>>['data']>(null)
  const [rows, setRows] = useState<SalaryTaxComponentMapping[]>([])
  const [status, setStatus] = useState<{ type: 'success' | 'error'; text: string }>()
  const [saving, setSaving] = useState(false)
  const yearValid = /^20\d{2}-\d{2}$/.test(year)
  useEffect(() => {
    let current = true
    setSetup(null)
    setStatus(undefined)
    if (client && yearValid) void getSalaryTaxMappings(client, year).then(result => {
      if (!current) return
      if (!result.ok || !result.data) { setStatus({ type: 'error', text: result.error || 'Could not load the mappings.' }); return }
      setSetup(result.data)
      setRows(result.data.mappings)
    })
    return () => { current = false }
  }, [client, year, yearValid])
  const options = sections.filter(section => section.active && section.financialYear === year && (section.category === 'Exemption' || section.code === 'HRA'))
    .map(section => ({ value: section.code, label: `${section.code} · ${section.name} · ${section.regime}` }))
  const save = async () => {
    if (!setup || !client) return
    setSaving(true)
    const result = await saveSalaryTaxMappings(client, year, rows)
    setStatus({ type: result.ok ? 'success' : 'error', text: result.ok ? 'Salary tax mappings saved.' : result.error })
    setSaving(false)
  }
  return <div>
    <Space wrap align="start"><F l="Client"><Select showSearch optionFilterProp="label" style={{ minWidth: 230 }} value={client} placeholder="Select client" disabled={saving} onChange={setClient} options={clients.map(item => ({ value: item.id, label: item.name }))} /></F>
      <F l="Tax year"><Input value={year} disabled={saving} onChange={event => setYear(event.target.value)} /></F></Space>
    <p>Choose the exemption that payroll may apply to each taxable component when an eligible claim is approved. The Taxable flag is managed in Salary Components.</p>
    {status && <Alert type={status.type} message={status.text} showIcon />}
    {setup && <>
      {rows.map((row, index) => <Space key={index} wrap style={{ display: 'flex', marginBlock: 8 }}>
        <Select aria-label="Taxable component" showSearch optionFilterProp="label" style={{ minWidth: 230 }} placeholder="Select taxable component" value={row.componentCode || undefined} disabled={saving} options={setup.components.map(item => ({ value: item.code, label: `${item.code} · ${item.name}`, disabled: rows.some((other, i) => i !== index && other.componentCode === item.code) }))} onChange={componentCode => setRows(rows.map((item, i) => i === index ? { ...item, componentCode } : item))} />
        <Select aria-label="Exemption section" showSearch optionFilterProp="label" style={{ minWidth: 230 }} placeholder="Select exemption section" value={row.sectionCode || undefined} disabled={saving} options={options} onChange={sectionCode => setRows(rows.map((item, i) => i === index ? { ...item, sectionCode } : item))} />
        <Button disabled={saving} onClick={() => setRows(rows.filter((_, i) => i !== index))}>Remove</Button>
      </Space>)}
      <Space wrap><Button disabled={saving || !options.length} onClick={() => setRows([...rows, { componentCode: '', sectionCode: '' }])}>Add mapping</Button>
        <Button type="primary" loading={saving} disabled={rows.some(row => !row.componentCode || !row.sectionCode)} onClick={() => void save()}>Save mappings</Button></Space>
    </>}
  </div>
}
