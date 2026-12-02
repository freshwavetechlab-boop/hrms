import { useEffect, useState } from 'react'
import { Alert, Button, Card, Drawer, Empty, Spin, Tag } from 'antd'
import { getJsonResult } from '../services/apiClient'
import type { Client, Component, Setup, Structure } from '../types/payroll'
import { salaryTemplateClientIds } from '../utils/salaryTemplateContext'
import { ClientOptionName } from './ClientOption'
import './SalaryComponentClientsDrawer.css'

type ClientIdentity = Pick<Client, 'id' | 'name' | 'code' | 'isActive'>
type Usage = { clients: { client: ClientIdentity; templates: Structure[]; tds: boolean }[]; sharedTemplates: Structure[] }
type Props = { component: Pick<Component, 'id' | 'name' | 'code'>; scopedClientId?: number; onClose: () => void }

function componentUsage(component: Props['component'], setup: Pick<Setup, 'salaryStructures' | 'tax'>, clients: ClientIdentity[], scopedClientId?: number): Usage {
  const byClient = new Map<number, Structure[]>()
  const sharedTemplates: Structure[] = []
  const matching = setup.salaryStructures.filter(template => template.lines.some(line => Number(line.componentId) === component.id))
    .sort((a, b) => a.name.localeCompare(b.name))
  for (const template of matching) {
    const ids = salaryTemplateClientIds(template.clientId)
    if (!ids.length && /^(?:0)?$/.test(String(template.clientId ?? '').trim())) sharedTemplates.push(template)
    for (const id of ids) {
      const templates = byClient.get(id)
      if (templates) templates.push(template)
      else byClient.set(id, [template])
    }
  }
  const code = component.code.trim().toUpperCase()
  const tdsClientIds = new Set(code ? (setup.tax?.clientSettings ?? []).filter(setting => setting.active
    && setting.taxDeductionComponentCode?.trim().toUpperCase() === code).flatMap(setting => salaryTemplateClientIds(setting.clientId)) : [])
  return {
    sharedTemplates,
    clients: clients.filter(client => !scopedClientId || client.id === scopedClientId)
      .map(client => ({ client, templates: byClient.get(client.id) ?? [], tds: tdsClientIds.has(client.id) }))
      .filter(row => row.templates.length || row.tds)
      .sort((a, b) => a.client.name.localeCompare(b.client.name)),
  }
}

export default function SalaryComponentClientsDrawer({ component, scopedClientId, onClose }: Props) {
  const [usage, setUsage] = useState<Usage>()
  const [error, setError] = useState('')
  const [revision, setRevision] = useState(0)
  useEffect(() => {
    const controller = new AbortController()
    const options = { signal: controller.signal, loader: false, toast: false } as const
    void Promise.all([
      getJsonResult<Pick<Setup, 'salaryStructures' | 'tax'> | null>('/api/setup', null, options),
      getJsonResult<ClientIdentity[]>('/api/clients?lookup=true', [], options),
    ]).then(([setup, clients]) => {
      if (controller.signal.aborted) return
      if (!setup.ok || !Array.isArray(setup.data?.salaryStructures) || !clients.ok || !Array.isArray(clients.data)) {
        setError(setup.error || clients.error || 'Unable to load clients linked to this salary component.')
        return
      }
      setUsage(componentUsage(component, setup.data, clients.data, scopedClientId))
    })
    return () => controller.abort()
  }, [component, scopedClientId, revision])

  return <Drawer open title="Linked clients" className="settings-master-drawer salary-component-clients-drawer"
    onClose={onClose} width="min(540px, 100vw)" footer={<Button onClick={onClose}>Close</Button>}>
    <div className="salary-component-clients-heading">
      <h3>{component.name}</h3>
      <Tag>{component.code}</Tag>
    </div>
    {error ? <Alert type="error" showIcon message={error}
      action={<Button size="small" onClick={() => { setError(''); setRevision(value => value + 1) }}>Retry</Button>} />
      : !usage ? <Spin aria-label="Loading linked clients" />
        : !usage.clients.length && !usage.sharedTemplates.length
          ? <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="No linked clients or shared salary templates found." />
          : <div className="salary-component-clients-list">
            {usage.clients.map(({ client, templates, tds }) => <Card size="small" key={client.id}
              title={<ClientOptionName name={client.name} code={client.code} />} extra={!client.isActive && <Tag>Inactive client</Tag>}>
              <TemplateList templates={templates} />
              {tds && <Tag color="blue">Client TDS setting</Tag>}
            </Card>)}
            {!!usage.sharedTemplates.length && <Card size="small" title="Shared salary templates">
              <TemplateList templates={usage.sharedTemplates} />
            </Card>}
          </div>}
  </Drawer>
}

function TemplateList({ templates }: { templates: Structure[] }) {
  return templates.length ? <ul className="salary-component-template-list">
    {templates.map(template => <li key={template.id}><span>{template.name}</span>{!template.active && <Tag>Inactive template</Tag>}</li>)}
  </ul> : null
}
