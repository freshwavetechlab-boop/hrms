import type { ReactNode } from 'react'
import { findClientMetadata, useClientMetadata } from '../hooks/useClientMetadata'
import ClientMasterLogo from './ClientMasterLogo'
import './ClientTableIdentity.css'

const scopeLabel = /^(?:[-—]|all (?:permitted |accessible )?clients|no (?:active )?clients?|shared template|reusable across permitted clients|global|default|unassigned|selected:.*)$/i

export default function ClientTableIdentity({ name, clientId, logoDataUrl, children }: {
  name: string
  clientId?: number | string | null
  logoDataUrl?: string
  children?: ReactNode
}) {
  const directory = useClientMetadata()
  const label = name.trim()
  const showLogo = label.length > 0 && !scopeLabel.test(label)
  const client = showLogo ? findClientMetadata(directory, label, clientId) : undefined
  return <div className="client-table-identity">
    {showLogo && <ClientMasterLogo client={{ name: label, logoDataUrl: logoDataUrl || client?.logoDataUrl || '' }} size={24} decorative />}
    <div className="client-table-copy">{children ?? <strong>{label || '—'}</strong>}</div>
  </div>
}
