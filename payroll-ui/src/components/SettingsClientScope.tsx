import { Select } from 'antd'
import type { Client } from '../types/payroll'
import { clientChoice, clientSelectProps } from './ClientOption'
import { PageHeaderPortal } from './layout/AppPageHeader'

export function inSettingsScope(clientId: number, rowClientId: number | null | undefined) {
  return !clientId || !rowClientId || rowClientId === clientId
}

export default function SettingsClientScope({ clients, value, onChange, label, allLabel = 'All clients' }: {
  clients: Client[]
  value: number
  onChange: (id: number) => void
  label: string
  allLabel?: string
}) {
  const { options, ...selectProps } = clientSelectProps(clients.map(clientChoice))
  return <PageHeaderPortal slot="workspace-client-controls">
    <Select<number> aria-label={label} value={value} onChange={onChange} {...selectProps}
      options={[{ value: 0, label: allLabel, selectedLabel: allLabel, searchText: allLabel }, ...options]} />
  </PageHeaderPortal>
}
