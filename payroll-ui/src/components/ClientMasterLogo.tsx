import { BankOutlined, EditOutlined, LoadingOutlined } from '@ant-design/icons'
import { useState } from 'react'
import type { Client } from '../types/payroll'
import './ClientWorkspace.css'

export default function ClientMasterLogo({ client, size, onEditLogo, busy = false, decorative = false }: {
  client: Pick<Client, 'name' | 'logoDataUrl'>
  size: number
  onEditLogo?: () => void
  busy?: boolean
  decorative?: boolean
}) {
  const [failedSource, setFailedSource] = useState('')
  const source = client.logoDataUrl
  return <span className="client-master-logo" style={{ width: size, height: size }}>
    {source && source !== failedSource
      ? <img src={source} alt={decorative ? '' : `${client.name} logo`} loading={decorative ? 'lazy' : undefined} decoding="async" onError={() => setFailedSource(source)} />
      : <BankOutlined aria-hidden="true" />}
    {onEditLogo && <button type="button" className="client-master-logo-edit"
      aria-label={`Edit logo for ${client.name}`} title="Upload or replace logo" disabled={busy}
      onClick={onEditLogo}>
      {busy ? <LoadingOutlined /> : <EditOutlined />}
    </button>}
  </span>
}
