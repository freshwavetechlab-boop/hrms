import { useEffect, useState } from 'react'
import { Form, Select } from 'antd'
import { getLocationSalaryRules } from '../services/locationSalaryRulesService'

const categories = [{ value: '', label: 'Not set' }, { value: 'Metro', label: 'Metro' }, { value: 'NonMetro', label: 'Non-Metro' }]
export const salaryCityCategoryLabel = (value?: string | null) => value === 'NonMetro' ? 'Non-Metro' : value || 'Not set'

export function WorkLocationHardshipCategory({ clientId, value, disabled, onChange }: { clientId: number; value?: string | null; disabled: boolean; onChange: (category: string) => void }) {
  const [options, setOptions] = useState<{ clientId: number; names: string[]; error?: string } | null>(null)
  const [revision, setRevision] = useState(0)
  useEffect(() => {
    const changed = (event: Event) => { if ((event as CustomEvent).detail?.clientId === clientId) setRevision(value => value + 1) }
    window.addEventListener('payroll:location-salary-rules-updated', changed)
    return () => window.removeEventListener('payroll:location-salary-rules-updated', changed)
  }, [clientId])
  useEffect(() => {
    if (!clientId) return
    const controller = new AbortController()
    void getLocationSalaryRules(clientId, { signal: controller.signal }).then(result => {
      if (controller.signal.aborted) return
      const names = [...new Set((result.data.hardshipRates ?? []).map(rate => rate.category))].sort((a, b) => a.localeCompare(b))
      setOptions({ clientId, names, error: result.ok ? undefined : result.error || 'Unable to load hardship categories.' })
    }).catch(() => { if (!controller.signal.aborted) setOptions({ clientId, names: [], error: 'Unable to load hardship categories.' }) })
    return () => controller.abort()
  }, [clientId, revision])
  const current = options?.clientId === clientId ? options : null
  const names = current?.names ?? []
  return <Form.Item label="Hardship category" help={current?.error || (!disabled && current && !names.length ? 'Add a category in Salary component rules → Hardship rates.' : undefined)}>
    <Select aria-label="Work location hardship category" showSearch optionFilterProp="label" disabled={disabled || !current || !!current.error} loading={!!clientId && !current} value={disabled ? undefined : value || ''} placeholder="Category unavailable"
      options={[{ value: '', label: 'Not set' }, ...names.map(category => ({ value: category, label: category }))]} onChange={onChange} /></Form.Item>
}

export default function WorkLocationSalaryCategory({ value, error, onChange }: { value?: string | null; error?: string | null; onChange: (value: string) => void }) {
  const options = value && !categories.some(option => option.value === value) ? [...categories, { value, label: `${value} (saved)` }] : categories
  return <Form.Item label="Salary city category" validateStatus={error ? 'warning' : undefined} help={error || undefined}><Select aria-label="Work location salary city category" disabled={!!error} placeholder={error ? 'Category unavailable' : undefined} value={error ? undefined : value || ''} options={options} onChange={next => { if (!error && options.some(option => option.value === next)) onChange(next) }} /></Form.Item>
}
