import { useEffect, useState } from 'react'
import { Button, Form, Input, InputNumber, Space } from 'antd'
import { SaveOutlined } from '@ant-design/icons'
import type { HardshipCategoryRate, HardshipRateUpdate } from '../types/locationSalaryRules'

type Props = {
  saved: HardshipCategoryRate[]
  editable: boolean
  saving: boolean
  onDirtyChange: (dirty: boolean) => void
  onSave: (update: HardshipRateUpdate) => void
}

export default function HardshipRatesEditor({ saved, editable, saving, onDirtyChange, onSave }: Props) {
  const [selected, setSelected] = useState<HardshipCategoryRate | null>(null)
  const [name, setName] = useState(''), [date, setDate] = useState(''), [rate, setRate] = useState<number | null>(null)
  const label = name.trim()
  const dirty = name !== (selected?.category ?? '') || date !== (selected?.effectiveFrom ?? '') || rate !== (selected?.rate ?? null)
  useEffect(() => { onDirtyChange(dirty); return () => onDirtyChange(false) }, [dirty, onDirtyChange])
  function select(row: HardshipCategoryRate | null) {
    if (dirty && !window.confirm('Discard unsaved hardship rate changes?')) return
    setSelected(row); setName(row?.category ?? ''); setDate(row?.effectiveFrom ?? ''); setRate(row?.rate ?? null)
  }
  return <>
    <Form component="div" layout="vertical" className="hardship-rate-inputs">
      <Form.Item label="Category name" required><Input aria-label="Hardship category name" maxLength={100} value={name} disabled={!editable} onChange={event => setName(event.target.value)} /></Form.Item>
      <Form.Item label="Effective from" required><Input aria-label="Hardship rates effective from" type="date" value={date} disabled={!editable} onChange={event => setDate(event.target.value)} /></Form.Item>
      <Form.Item label="Rate (%)" required><InputNumber aria-label="Hardship percentage" min={0} max={100} value={rate} disabled={!editable} onChange={setRate} /></Form.Item>
    </Form>
    <Space wrap>
      <Button type="primary" loading={saving} disabled={!editable || !date || !label || rate === null || !dirty} icon={<SaveOutlined />}
        onClick={() => { if (rate !== null) onSave({ effectiveFrom: date, rates: { [label]: rate }, ...(selected && selected.category !== label ? { renameFrom: selected.category } : {}) }) }}>
        Save hardship rate</Button>
      {selected && <Button disabled={!editable} onClick={() => select(null)}>New category</Button>}
    </Space>
    {saved.length > 0 && <div className="location-salary-rule-table-scroll"><table className="location-salary-rule-table">
      <caption>Saved hardship rates</caption>
      <thead><tr><th>Category</th><th>Effective from</th><th>Rate</th><th>Actions</th></tr></thead>
      <tbody>{[...saved].sort((a, b) => a.category.localeCompare(b.category) || b.effectiveFrom.localeCompare(a.effectiveFrom)).map(row =>
        <tr key={row.category + ':' + row.effectiveFrom}><th scope="row">{row.category}</th><td>{row.effectiveFrom}</td><td>{row.rate}%</td>
          <td><Button size="small" disabled={!editable} onClick={() => select(row)}>Edit</Button></td></tr>)}</tbody>
    </table></div>}
  </>
}
