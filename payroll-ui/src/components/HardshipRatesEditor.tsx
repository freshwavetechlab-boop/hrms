import { useEffect, useState } from 'react'
import { Button, Form, Input, InputNumber, Select, Space } from 'antd'
import { SaveOutlined } from '@ant-design/icons'
import type { HardshipCategoryRate, HardshipRateUpdate, WageRateUpdate } from '../types/locationSalaryRules'

type Props = {
  saved: HardshipCategoryRate[]
  editable: boolean
  saving: boolean
  onDirtyChange: (dirty: boolean) => void
  wageCategories?: string[]
  onSave: (update: HardshipRateUpdate | WageRateUpdate) => void
}

export default function CategoryRatesEditor({ saved, wageCategories, editable, saving, onDirtyChange, onSave }: Props) {
  const [selected, setSelected] = useState<HardshipCategoryRate | null>(null)
  const [name, setName] = useState(''), [date, setDate] = useState(''), [rate, setRate] = useState<number | null>(null)
  const label = name.trim()
  const wage = !!wageCategories
  const duplicate = wage && !selected && saved.some(row => row.category === label && row.effectiveFrom === date)
  const dirty = name !== (selected?.category ?? '') || date !== (selected?.effectiveFrom ?? '') || rate !== (selected?.rate ?? null)
  useEffect(() => { onDirtyChange(dirty); return () => onDirtyChange(false) }, [dirty, onDirtyChange])
  function select(row: HardshipCategoryRate | null) {
    if (dirty && !window.confirm('Discard unsaved rate changes?')) return
    setSelected(row); setName(row?.category ?? ''); setDate(row?.effectiveFrom ?? ''); setRate(row?.rate ?? null)
  }
  return <>
    <Form component="div" layout="vertical" className="hardship-rate-inputs">
      {wage ? <Form.Item label="Employee category" required>
        <Select aria-label="Wage category" showSearch optionFilterProp="label" placeholder="Choose category"
          value={name || undefined} disabled={!editable || !!selected} onChange={setName}
          options={wageCategories.map(value => ({ value, label: value }))} />
      </Form.Item> : <Form.Item label="Category name" required><Input aria-label="Hardship category name" maxLength={100} value={name} disabled={!editable} onChange={event => setName(event.target.value)} /></Form.Item>}
      <Form.Item label="Effective from" required><Input aria-label={wage ? 'Wage effective from' : 'Hardship rates effective from'} type="date"
        value={date} disabled={!editable || wage && !!selected} onChange={event => setDate(event.target.value)} /></Form.Item>
      <Form.Item label={wage ? 'Daily rate (₹)' : 'Rate (%)'} required><InputNumber aria-label={wage ? 'Daily wage rate' : 'Hardship percentage'}
        min={wage ? 0.01 : 0} max={wage ? 1000000000 : 100} precision={wage ? 2 : undefined} value={rate} disabled={!editable} onChange={setRate} /></Form.Item>
    </Form>
    {wage && <small>{duplicate ? 'A rate already exists for this date. Use Edit below.' : 'Use WAGE_RATE in a formula. Add a new date to keep earlier rates.'}</small>}
    <Space wrap>
      <Button type="primary" loading={saving} disabled={!editable || !date || !label || rate === null || !dirty || duplicate || wage && rate <= 0} icon={<SaveOutlined />}
        onClick={() => { if (rate !== null) onSave(wage ? { wageRate: { category: label, effectiveFrom: date, rate } } : { effectiveFrom: date, rates: { [label]: rate }, ...(selected && selected.category !== label ? { renameFrom: selected.category } : {}) }) }}>
        {wage ? 'Save wage rate' : 'Save hardship rate'}</Button>
      {(selected || wage && dirty) && <Button disabled={!editable} onClick={() => select(null)}>{wage ? 'New rate' : 'New category'}</Button>}
    </Space>
    {saved.length > 0 && <div className="location-salary-rule-table-scroll"><table className="location-salary-rule-table">
      <caption>{wage ? 'Saved daily wages' : 'Saved hardship rates'}</caption>
      <thead><tr><th>Category</th><th>Effective from</th><th>Rate</th><th>Actions</th></tr></thead>
      <tbody>{[...saved].sort((a, b) => a.category.localeCompare(b.category) || b.effectiveFrom.localeCompare(a.effectiveFrom)).map(row =>
        <tr key={row.category + ':' + row.effectiveFrom}><th scope="row">{row.category}</th><td>{row.effectiveFrom}</td><td>{wage ? '₹' + row.rate.toLocaleString('en-IN', { minimumFractionDigits: 2 }) : row.rate + '%'}</td>
          <td><Button size="small" disabled={!editable} onClick={() => select(row)}>Edit</Button></td></tr>)}</tbody>
    </table></div>}
  </>
}
