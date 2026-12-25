import { useEffect, useState } from 'react'
import { Button, Form, Input, InputNumber, Popover, Select, Space } from 'antd'
import { EnvironmentOutlined, SaveOutlined } from '@ant-design/icons'
import type { HardshipRateUpdate, WageRateUpdate } from '../types/locationSalaryRules'

type RateRow = WageRateUpdate['wageRate']
type Site = { id: number; name: string; city: string; state: string; category: string }
type Props = {
  saved: RateRow[]
  editable: boolean
  saving: boolean
  onDirtyChange: (dirty: boolean) => void
  wageCategories?: string[]
  sites?: Site[]
  onSave: (update: HardshipRateUpdate | WageRateUpdate) => void
}

const siteName = (site: Site) => [site.name, site.city, site.state].filter(Boolean).join(' · ')

function LocationList({ sites, category }: { sites: Site[]; category?: string }) {
  if (!sites.length) return category ? <span>No locations</span> : null
  const count = category ? sites.length + (sites.length === 1 ? ' location' : ' locations') : sites.length + ' unassigned'
  return <div className="hardship-site-summary"><Popover trigger="click" title={category ? `Work locations · ${category}` : 'Unassigned work locations'}
    content={<ul className="hardship-site-list" tabIndex={0}>{sites.map(site => <li key={site.id}>{siteName(site)}</li>)}</ul>}>
    <Button size="small" type="link" className="hardship-site-count" icon={<EnvironmentOutlined />}
      aria-label={category ? `View ${count} for ${category}` : `View ${count} work locations`}>{count}</Button>
  </Popover>
    {category && <span>{sites.slice(0, 2).map(site => site.name).join(', ')}{sites.length > 2 && '…'}</span>}
  </div>
}

export default function CategoryRatesEditor({ saved, wageCategories, sites = [], editable, saving, onDirtyChange, onSave }: Props) {
  const [selected, setSelected] = useState<RateRow | null>(null)
  const [esicDays, setEsicDays] = useState<number | null>(null)
  const [changes, setChanges] = useState<HardshipRateUpdate['locationChanges']>()
  const [name, setName] = useState(''), [date, setDate] = useState(''), [rate, setRate] = useState<number | null>(null)
  const label = name.trim()
  const wage = !!wageCategories
  const invalidDays = wage && esicDays !== null && (!Number.isInteger(esicDays) || esicDays < 1 || esicDays > 31)
  const duplicate = wage && !selected && saved.some(row => row.category === label && row.effectiveFrom === date)
  const dirty = !!changes || name !== (selected?.category ?? '') || date !== (selected?.effectiveFrom ?? '') || rate !== (selected?.rate ?? null)
    || esicDays !== (selected?.esicEligibilityDays ?? null)
  const groups = new Map<string, Site[]>()
  for (const site of sites) {
    const key = site.category.toUpperCase()
    const group = groups.get(key)
    if (group) group.push(site)
    else groups.set(key, [site])
  }
  const assigned = (category: string) => groups.get(category.toUpperCase()) ?? []
  const original = selected && !wage ? assigned(selected.category).map(site => site.id) : []
  const chosen = [...original.filter(id => !changes?.unassign.includes(id)), ...(changes?.assign ?? [])]
  function chooseSites(ids: number[]) {
    const before = new Set(original), after = new Set(ids)
    const assign = ids.filter(id => !before.has(id)), unassign = original.filter(id => !after.has(id))
    setChanges(assign.length || unassign.length ? { assign, unassign } : undefined)
  }
  useEffect(() => { onDirtyChange(dirty); return () => onDirtyChange(false) }, [dirty, onDirtyChange])
  function select(row: RateRow | null) {
    if (dirty && !window.confirm(changes ? 'Discard unsaved rate and location changes?' : 'Discard unsaved rate changes?')) return
    setChanges(undefined)
    setEsicDays(row?.esicEligibilityDays ?? null)
    setSelected(row); setName(row?.category ?? ''); setDate(row?.effectiveFrom ?? ''); setRate(row?.rate ?? null)
  }
  function save() {
    if (rate === null || !editable || saving || invalidDays) return
    if (wage) return onSave({ wageRate: { category: label, effectiveFrom: date, rate, esicEligibilityDays: esicDays } })
    onSave({
      effectiveFrom: date, rates: { [label]: rate },
      ...(selected && selected.category !== label ? { renameFrom: selected.category } : {}),
      ...(changes && { locationChanges: changes }),
    })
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
      {wage && <Form.Item label="ESIC eligibility days" validateStatus={invalidDays ? 'error' : undefined}
        help={invalidDays ? 'Enter 1 to 31 whole days.' : undefined}>
        <InputNumber aria-label="ESIC eligibility days" placeholder="Monthly wages" value={esicDays}
          disabled={!editable} onChange={setEsicDays} />
      </Form.Item>}
    </Form>
    {wage && <small>{duplicate ? 'A rate already exists for this date. Use Edit below.' : 'Use WAGE_RATE in a formula. Add a new date to keep earlier rates. ESIC days only affect eligibility. Leave blank to use monthly wages.'}</small>}
    <Space wrap>
      <Button type="primary" loading={saving} disabled={!editable || !date || !label || rate === null || !dirty || duplicate || invalidDays || wage && rate <= 0} icon={<SaveOutlined />}
        onClick={save}>
        {wage ? 'Save wage rate' : changes ? 'Save rate & locations' : 'Save hardship rate'}</Button>
      {(selected || wage && dirty) && <Button disabled={!editable} onClick={() => select(null)}>{wage ? 'New rate' : 'New category'}</Button>}
    </Space>
    {saved.length > 0 && <div className="location-salary-rule-table-scroll"><table className={wage ? 'location-salary-rule-table' : 'location-salary-rule-table hardship-rate-table'}>
      <caption>{wage ? 'Saved daily wages' : 'Saved hardship rates'}</caption>
      <thead><tr><th>Category</th><th>Effective from</th><th>Rate</th>
        {wage && <th>ESIC eligibility</th>}
        {!wage && <th><div className="hardship-sites-heading">Work locations <LocationList sites={assigned('')} /></div></th>}
        <th>Actions</th></tr></thead>
      <tbody>{[...saved].sort((a, b) => a.category.localeCompare(b.category) || b.effectiveFrom.localeCompare(a.effectiveFrom)).map(row =>
        <tr key={row.category + ':' + row.effectiveFrom}><th scope="row">{row.category}</th><td>{row.effectiveFrom}</td><td>{wage ? '₹' + row.rate.toLocaleString('en-IN', { minimumFractionDigits: 2 }) : row.rate + '%'}</td>
          {wage && <td>{row.esicEligibilityDays == null ? 'Monthly wages' : row.esicEligibilityDays + ' days'}</td>}
          {!wage && <td>{selected === row ? <div className="hardship-site-editor">
            <Select mode="multiple" showSearch optionFilterProp="label" optionLabelProp="name"
              popupClassName="location-salary-picker-popup" aria-label={`Work locations for ${row.category}`}
              placeholder="Choose work locations" maxTagCount={1} maxTagTextLength={18} value={chosen}
              disabled={!editable} onChange={chooseSites}
              options={sites.map(site => ({ value: site.id, name: site.name, label: `${siteName(site)} · ${site.category || 'Unassigned'}` }))} />
            <small aria-live="polite">{chosen.length} selected{changes && ' · Updates Work Location master immediately on save, across all rate dates.'}</small>
            {changes && <ul className="hardship-site-changes" tabIndex={0}>
              {sites.filter(site => changes.assign.includes(site.id) || changes.unassign.includes(site.id)).map(site =>
                <li key={site.id}>{site.name} · {site.category || 'Unassigned'} → {changes.assign.includes(site.id) ? label : 'Unassigned'}</li>)}
            </ul>}
          </div> : <LocationList sites={assigned(row.category)} category={row.category} />}</td>}
          <td><Button size="small" disabled={!editable} onClick={() => select(selected === row && !wage ? null : row)}>{selected === row && !wage ? 'Cancel' : 'Edit'}</Button></td></tr>)}</tbody>
    </table></div>}
  </>
}
